import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDemoUltraState, buildFreshState } from '../data/plans';
import { useDashboardStore } from '../store/useDashboardStore';
import type { DashboardState } from '../types/dashboard';
import { fetchLiveCloudMonitoringUsage, requestGoogleOAuthSession, syncStateWithDriveAppData } from './googleOAuth';

const NOW = new Date('2026-12-22T15:00:00.000Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const store = () => useDashboardStore.getState();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** A Drive folder with at most one file. `refuse` makes requests whose address contains that text fail. */
function fakeDrive(saved?: Partial<DashboardState>, refuse?: string) {
  const drive = { uploads: [] as Array<Partial<DashboardState>> };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (refuse && url.includes(refuse)) return json({ error: { message: 'Insufficient Permission' } }, 403);
      if (url.includes('/upload/')) {
        const body = String(init?.body);
        const start = body.startsWith('{') ? 0 : body.indexOf('{', body.indexOf('"parents"') + 20);
        drive.uploads.push(JSON.parse(body.slice(start, body.lastIndexOf('}') + 1)));
        return json({ id: 'f1' });
      }
      return url.includes('alt=media') ? json(saved) : json({ files: saved ? [{ id: 'f1' }] : [] });
    })
  );
  return drive;
}

async function sync() {
  const result = await syncStateWithDriveAppData('token', store());
  store().applyCloudSyncedState(result.cloudState, result.syncedAt);
  return result.direction;
}

/** What the user's main PC saved: a chosen plan, a claimed credit and a Flow reading from 10 minutes ago. */
function savedByMainPc(): DashboardState {
  const s = { ...buildFreshState('ai_ultra_20x', 20, true, NOW), stateUpdatedAt: at(-30) };
  s.pools['google-flow'] = { ...s.pools['google-flow'], used: 528, quotaObservedAt: at(-10), lastUpdatedAt: at(-10) };
  s.creditTranches = s.creditTranches.map((t) => ({ ...t, claimed: true, spentUsd: 12 }));
  return s;
}

beforeEach(() => {
  vi.setSystemTime(NOW);
  store().resetAllData();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Drive sync', () => {
  it('loads the cloud copy into a new browser instead of overwriting it with defaults', async () => {
    const drive = fakeDrive(savedByMainPc());
    store().updateAdvisorConfig({ savedApiKey: 'AIza-MINE' });

    expect(await sync()).toBe('pulled');
    expect(drive.uploads).toEqual([]);
    expect(store()).toMatchObject({ selectedTier: 'ai_ultra_20x', billingDayOfMonth: 20, onboarded: true });
    expect(store().pools['google-flow'].used).toBe(528);
    expect(store().creditTranches[0]).toMatchObject({ claimed: true, spentUsd: 12 });
    expect(store().advisorConfig.savedApiKey).toBe('AIza-MINE');
  });

  it('still does so when the extension already filled in some numbers, and keeps the later ones', async () => {
    const drive = fakeDrive(savedByMainPc());
    store().applyDriveQuotaSync({ usedGb: 900, limitGb: 5120, driveGb: 900, trashGb: 0, otherGb: 0, email: null });

    expect(await sync()).toBe('pulled');
    expect(store().selectedTier).toBe('ai_ultra_20x');
    expect(store().pools['google-one-storage']).toMatchObject({ used: 900, limit: 30_720 });
    expect(store().pools['google-flow'].used).toBe(528);
    expect(drive.uploads[0]).toMatchObject({ selectedTier: 'ai_ultra_20x', onboarded: true });
  });

  it('never uploads the demo', async () => {
    const drive = fakeDrive();
    store().loadDemoProfile();
    expect(await sync()).toBe('empty');
    expect(drive.uploads).toEqual([]);
    expect(store().isDemoData).toBe(true);
  });

  it('lets the last edit decide the plan, and the last measurement each pool', async () => {
    const drive = fakeDrive(savedByMainPc());
    store().selectTier('ai_ultra_5x', { completeOnboarding: true, billingDayOfMonth: 3 });

    expect(await sync()).toBe('pushed');
    expect(store()).toMatchObject({ selectedTier: 'ai_ultra_5x', billingDayOfMonth: 3 });
    expect(store().pools['google-flow']).toMatchObject({ used: 528, limit: 10_000 });
    expect(drive.uploads[0]).toMatchObject({ selectedTier: 'ai_ultra_5x', pools: { 'google-flow': { used: 528 } } });
  });

  it('writes nothing when the cloud copy cannot be read', async () => {
    store().selectTier('ai_pro', { completeOnboarding: true });
    for (const refuse of ['alt=media', 'spaces=appDataFolder']) {
      const drive = fakeDrive(savedByMainPc(), refuse);
      await expect(sync()).rejects.toThrow(/failed \(403\): Insufficient Permission/);
      expect(drive.uploads).toEqual([]);
    }
  });

  it('reports a refused upload instead of claiming success', async () => {
    store().selectTier('ai_pro', { completeOnboarding: true });
    fakeDrive(undefined, '/upload/');
    await expect(sync()).rejects.toThrow(/Creating your cloud copy failed/);
  });

  it('keeps keys and private project data out of the cloud copy', async () => {
    const drive = fakeDrive();
    store().selectTier('ai_pro', { completeOnboarding: true });
    store().updateAdvisorConfig({ savedApiKey: 'AIza-SECRET', rememberApiKeyLocally: true });
    store().setLocalProjectSignals([{ projectId: 'p1', signals: [] } as never]);
    store().recordPromptOutcome({ id: 'o1', event: 'copied', fingerprint: 'secret-project' } as never);

    expect(await sync()).toBe('pushed');
    expect(JSON.stringify(drive.uploads[0])).not.toMatch(/AIza-SECRET|"p1"|secret-project/);
  });

  it('treats an unreadable cloud file or a synced demo as no copy at all', async () => {
    store().selectTier('ai_pro', { completeOnboarding: true });
    for (const saved of [[] as never, buildDemoUltraState(NOW)]) {
      const drive = fakeDrive(saved);
      expect(await sync()).toBe('pushed');
      expect(drive.uploads[0].selectedTier).toBe('ai_pro');
    }
  });
});

describe('Google sign-in window', () => {
  afterEach(() => {
    delete window.google;
  });

  const signIn = (answer: (cfg: Record<string, (value: unknown) => void>) => void) => {
    window.google = { accounts: { oauth2: { initTokenClient: (cfg) => ({ requestAccessToken: () => answer(cfg as never) }) } } };
    return requestGoogleOAuthSession('client', ['scope']);
  };

  it('ends the wait when the window is closed or blocked', async () => {
    await expect(signIn((cfg) => cfg.error_callback({ type: 'popup_closed' }))).rejects.toThrow(/cancelled/);
    await expect(signIn((cfg) => cfg.error_callback({ type: 'popup_failed_to_open' }))).rejects.toThrow(/Allow pop-ups/);
  });
});

it('counts only the last 24 hours as the last 24 hours', async () => {
  const point = (minutes: number, requests: string) => ({ interval: { endTime: at(minutes) }, value: { int64Value: requests } });
  const series = (service: string, ...points: unknown[]) => ({ resource: { labels: { service } }, points });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      json({
        timeSeries: [
          series('generativelanguage.googleapis.com', point(-60, '7'), point(-23 * 60, '5'), point(-30 * 60, '100')),
          // Nothing for three days, so its newest point is an old one.
          series('aiplatform.googleapis.com', point(-3 * 1440, '40')),
          series('storage.googleapis.com', point(-60, '999')),
        ],
      })
    )
  );
  expect(await fetchLiveCloudMonitoringUsage('token', 'my-project')).toMatchObject({
    geminiApiRequests24h: 12,
    geminiApiRequests7d: 112,
    vertexApiRequests24h: 0,
    vertexApiRequests7d: 40,
  });
});
