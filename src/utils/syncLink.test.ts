import QRCode from 'qrcode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDemoUltraState, buildExpiryIsoForMonth, buildFreshState } from '../data/plans';
import { normalizeDashboardState } from '../store/normalizeState';
import type { DashboardState } from '../types/dashboard';
import { buildCouncilQuotaPreview } from './adaptiveWorkflows';
import { sanitizeStateForCloudSync } from './googleOAuth';
import { buildBridgePatch } from './localBridge';
import {
  DEMO_SNAPSHOT_BLOCKED_MESSAGE,
  applySnapshotToLocalState,
  buildOAuthPhoneSetupUrl,
  buildZeroLoginSnapshotUrl,
  decodeSnapshotFromHashValue,
  mergeSnapshotIntoLocalState,
} from './syncLink';

describe('syncLink & Drive cloud sanitization', () => {
  it('builds an OAuth phone setup URL carrying client ID, project ID, and open_sync flag', () => {
    const url = buildOAuthPhoneSetupUrl(
      'https://pooldeck.fulcrumstudios.dev/#old',
      '12345.apps.googleusercontent.com',
      'my-gcp-project'
    );
    expect(url).toContain('https://pooldeck.fulcrumstudios.dev/#');
    expect(url).toContain('oauth_client_id=12345.apps.googleusercontent.com');
    expect(url).toContain('gcp_project_id=my-gcp-project');
    expect(url).toContain('open_sync=1');
  });

  it('roundtrips a live dashboard state through buildZeroLoginSnapshotUrl without leaking API keys', async () => {
    const now = new Date('2026-12-10T10:00:00Z');
    const observedAt = now.toISOString();
    const state = buildFreshState('ai_ultra_20x', 15, true, now);
    state.pools['antigravity'] = {
      ...state.pools['antigravity'],
      primaryRemainingPct: 78,
      weeklyRemainingPct: 71,
      quotaObservedAt: observedAt,
      lastUpdatedAt: observedAt,
    };
    state.pools['antigravity-partner'] = {
      ...state.pools['antigravity-partner'],
      primaryRemainingPct: 100,
      quotaObservedAt: observedAt,
      lastUpdatedAt: observedAt,
    };
    state.pools['google-flow'] = {
      ...state.pools['google-flow'],
      used: 4200,
      quotaObservedAt: observedAt,
      lastUpdatedAt: observedAt,
    };
    state.advisorConfig.savedApiKey = 'AIza-SUPER-SECRET-KEY';
    state.advisorConfig.rememberApiKeyLocally = true;

    const url = await buildZeroLoginSnapshotUrl(
      'https://pooldeck.fulcrumstudios.dev/',
      state
    );
    expect(url).toContain('#snapshot=');
    expect(url).not.toContain('AIza-SUPER-SECRET-KEY');
    expect(url.length).toBeLessThan(2600);

    const rawHashValue = url.split('#snapshot=')[1];
    const restored = await decodeSnapshotFromHashValue(rawHashValue);

    expect(restored.isDemoData).toBe(false);
    expect(restored.selectedTier).toBe('ai_ultra_20x');
    expect(restored.pools['antigravity'].primaryRemainingPct).toBe(78);
    expect(restored.pools['antigravity'].weeklyRemainingPct).toBe(71);
    expect(restored.pools['antigravity-partner'].primaryRemainingPct).toBe(100);
    expect(restored.pools['google-flow'].used).toBe(4200);
    expect(restored.advisorConfig.savedApiKey).toBe('');
    expect(restored.advisorConfig.rememberApiKeyLocally).toBe(false);
  });

  it('mergeSnapshotIntoLocalState takes live snapshot telemetry while preserving local credentials & config', async () => {
    const now = new Date('2026-12-10T10:00:00Z');
    const observedAt = now.toISOString();
    const remote = buildFreshState('ai_ultra_20x', 15, true, now);
    remote.pools['antigravity'] = {
      ...remote.pools['antigravity'],
      primaryRemainingPct: 12,
      quotaObservedAt: observedAt,
      lastUpdatedAt: observedAt,
    };
    remote.googleLiveSync.oauthClientId = 'remote-client.apps.googleusercontent.com';
    remote.googleLiveSync.gcpProjectId = 'remote-project';
    const url = await buildZeroLoginSnapshotUrl('https://pooldeck.fulcrumstudios.dev/', remote);
    const snapshot = await decodeSnapshotFromHashValue(url.split('#snapshot=')[1]);

    const local = buildDemoUltraState(now);
    local.advisorConfig.savedApiKey = 'AIza-LOCAL-KEY';
    local.advisorConfig.rememberApiKeyLocally = true;
    local.googleLiveSync.oauthClientId = 'local-client.apps.googleusercontent.com';
    local.googleLiveSync.gcpProjectId = '';
    local.agySyncConfig.bridgeUrl = 'http://localhost:5555';
    local.theme = 'light';

    const merged = mergeSnapshotIntoLocalState(local, snapshot);
    expect(merged.pools['antigravity'].primaryRemainingPct).toBe(12);
    expect(merged.selectedTier).toBe(snapshot.selectedTier);
    expect(merged.advisorConfig.savedApiKey).toBe('AIza-LOCAL-KEY');
    expect(merged.advisorConfig.rememberApiKeyLocally).toBe(true);
    expect(merged.googleLiveSync.oauthClientId).toBe('local-client.apps.googleusercontent.com');
    expect(merged.googleLiveSync.gcpProjectId).toBe('remote-project'); // only filled because local was empty
    expect(merged.agySyncConfig.bridgeUrl).toBe('http://localhost:5555');
    expect(merged.theme).toBe('light');
    expect(merged.isDemoData).toBe(false);
  });

  it('strips savedApiKey before uploading state to Google Drive appDataFolder', () => {
    const state = buildDemoUltraState(new Date('2026-12-10T10:00:00Z'));
    state.advisorConfig.savedApiKey = 'AIza-DO-NOT-SYNC';
    state.advisorConfig.rememberApiKeyLocally = true;

    const sanitized = sanitizeStateForCloudSync(state);
    expect(sanitized.advisorConfig.savedApiKey).toBe('');
    expect(sanitized.advisorConfig.rememberApiKeyLocally).toBe(false);
  });
});

describe('phone links in real use', () => {
  const NOW = new Date('2026-12-22T15:00:00.000Z');
  const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();

  beforeEach(() => vi.setSystemTime(NOW));
  afterEach(() => vi.useRealTimers());

  const throughLink = async (state: DashboardState) => {
    const url = await buildZeroLoginSnapshotUrl('https://pooldeck.fulcrumstudios.dev/', state);
    return { url, snapshot: await decodeSnapshotFromHashValue(url.split('#snapshot=')[1]) };
  };

  /** Every pool synced, a year of stacked credits, both other subscriptions and a Google client ID. */
  function busyDashboard(): DashboardState {
    const s = buildFreshState('ai_ultra_20x', 20, true, NOW);
    s.billingCycle = 'annual';
    s.externalSubscriptions = { codexEnabled: true, codexTier: 'pro', claudeEnabled: true, claudeTier: 'max_5x', grokEnabled: true, grokTier: 'ultra' };
    Object.values(s.pools).forEach((p, i) => {
      if (p.metering === 'entitlement' || p.metering === 'cloud_vault') return;
      const measured = at(-3 - i * 11);
      Object.assign(p, { verifiedSource: 'extension_live', lastVerifiedAt: measured, lastUpdatedAt: measured, quotaObservedAt: measured, visible: true });
      if (p.metering === 'dual_percent') Object.assign(p, { primaryRemainingPct: 87 - i, weeklyRemainingPct: 88 - i, exactPrimaryResetAt: at(61 + i), exactWeeklyResetAt: at(4000 + i) });
      else p.used = 137 + i * 211;
    });
    s.creditTranches = Array.from({ length: 12 }, (_, i) => {
      const grantMonth = `2026-${String(i + 1).padStart(2, '0')}`;
      return { id: `t${i}`, grantMonth, grantedUsd: 100, spentUsd: i * 7.31, expiresAt: buildExpiryIsoForMonth(grantMonth), claimed: i !== 11, source: i === 4 ? ('gcp_bonus' as const) : ('monthly_grant' as const) };
    });
    s.perks = s.perks.map((p, i) => ({ ...p, completed: i % 2 === 0 }));
    s.googleLiveSync.oauthClientId = '123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com';
    return s;
  }

  it('carries a full dashboard in a QR code a phone can still read', async () => {
    const state = busyDashboard();
    const { url, snapshot } = await throughLink(state);
    const { modules } = QRCode.create(url, { errorCorrectionLevel: 'L' });
    expect(modules.size).toBeLessThanOrEqual(101); // about 3 screen pixels per square in the dialog

    expect(snapshot).toMatchObject({ selectedTier: 'ai_ultra_20x', billingDayOfMonth: 20, billingCycle: 'annual', externalSubscriptions: state.externalSubscriptions });
    expect(snapshot.pools['openai-codex']).toMatchObject({ visible: true, primaryRemainingPct: state.pools['openai-codex'].primaryRemainingPct });
    expect(snapshot.pools['antigravity']).toMatchObject({ quotaObservedAt: at(-3), exactPrimaryResetAt: at(61), exactWeeklyResetAt: at(4000), verifiedSource: 'extension_live' });
    const money = ({ creditTranches = [] }: Partial<DashboardState>) => creditTranches.map((t) => [t.grantMonth, t.grantedUsd, t.spentUsd, t.claimed, t.source, t.expiresAt]);
    expect(money(snapshot)).toEqual(money(state));
    expect(new Set(snapshot.creditTranches?.map((t) => t.id)).size).toBe(12);
    expect(snapshot.perks?.map((p) => p.completed)).toEqual(state.perks.map((p) => p.completed));
  });

  it('keeps what the phone measured later, and never puts starting values over real numbers', async () => {
    const pc = busyDashboard();
    pc.pools['jules'] = buildFreshState('ai_ultra_20x').pools['jules'];
    const { snapshot } = await throughLink(pc);

    const phone = buildFreshState('ai_pro', 15, true, NOW);
    phone.pools['google-flow'] = { ...phone.pools['google-flow'], used: 900, quotaObservedAt: at(-1) };
    phone.pools['jules'] = { ...phone.pools['jules'], used: 7, quotaObservedAt: at(-600) };
    phone.pools['antigravity'] = { ...phone.pools['antigravity'], primaryRemainingPct: 5, quotaObservedAt: at(-600) };

    const merged = mergeSnapshotIntoLocalState(phone, snapshot);
    expect(merged.pools['google-flow']).toMatchObject({ used: 900, limit: 25_000 });
    expect(merged.pools['jules'].used).toBe(7);
    expect(merged.pools['antigravity'].primaryRemainingPct).toBe(87);
    expect(merged.selectedTier).toBe('ai_ultra_20x');
  });

  it('still reads links from a PC that runs the previous version', async () => {
    const v3 = {
      v: 3, t: 'ai_ultra_20x', d: 7, c: 'm', f: 0, m: 1,
      p: { 'google-flow': { u: 4200, l: 25_000, p: 100, w: 100, v: 1 }, 'claude-code': { u: 0, l: 100, p: 40, w: 60, v: 1, vs: 'extension_live' }, 'openai-codex': { u: 0, l: 100, p: 100, w: 100, v: 0 } },
      ct: [{ i: 'x', m: '2026-12', g: 100, s: 5, e: buildExpiryIsoForMonth('2026-12'), c: 1 }],
      g: { o: '', p: '' },
    };
    const snapshot = await decodeSnapshotFromHashValue(btoa(JSON.stringify(v3)));
    expect(snapshot).toMatchObject({ selectedTier: 'ai_ultra_20x', billingDayOfMonth: 7, externalSubscriptions: { claudeEnabled: true, codexEnabled: false } });
    expect(snapshot.pools['google-flow'].used).toBe(4200);
    expect(snapshot.pools['claude-code']).toMatchObject({ visible: true, weeklyRemainingPct: 60 });
    expect(snapshot.creditTranches).toEqual([expect.objectContaining({ grantedUsd: 100, spentUsd: 5, claimed: true })]);

    // It never carried perks, so the phone keeps its own.
    const phone = buildFreshState('ai_pro', 15, true, NOW);
    phone.perks[1].completed = true;
    expect(mergeSnapshotIntoLocalState(phone, snapshot).perks[1].completed).toBe(true);
  });

  it('explains a damaged link instead of importing half of it', async () => {
    const { url } = await throughLink(busyDashboard());
    const value = url.split('#snapshot=')[1];
    for (const damaged of [value.slice(0, -40), 'z.AAAA', 'p.e30', '%%%', '', `z.${'A'.repeat(30_000)}`]) {
      await expect(decodeSnapshotFromHashValue(damaged), damaged.slice(0, 20)).rejects.toThrow(/damaged or incomplete/);
    }
  });

  it('brings impossible values from an edited link back into range', async () => {
    const edited = { v: 4, n: Math.floor(NOW.getTime() / 60_000), t: ['ai_mega', 77, 0, 0], p: { antigravity: { p: 900, w: -5 }, __proto__: { p: 1 }, nonsense: { p: 1 } }, c: [], k: ['nope'] };
    const snapshot = await decodeSnapshotFromHashValue(`p.${btoa(JSON.stringify(edited))}`);
    expect(snapshot).toMatchObject({ selectedTier: 'ai_pro', billingDayOfMonth: 31 });
    expect(snapshot.pools['antigravity']).toMatchObject({ primaryRemainingPct: 100, weeklyRemainingPct: 0 });
    expect(Object.keys(snapshot.pools)).not.toContain('nonsense');
  });

  it('keeps hidden external providers and hidden Google pools hidden across snapshot roundtrip and normalization', async () => {
    const pc = buildFreshState('ai_ultra_20x', 20, true, NOW);
    pc.externalSubscriptions = { codexEnabled: true, codexTier: 'pro', claudeEnabled: true, claudeTier: 'max_5x', grokEnabled: false, grokTier: 'plus' };
    pc.pools['openai-codex'].visible = false;
    pc.pools['claude-code'] = {
      ...pc.pools['claude-code'],
      visible: false,
      primaryRemainingPct: 60,
      weeklyRemainingPct: 70,
      quotaObservedAt: at(-5),
    };
    pc.pools['antigravity-partner'].visible = false;
    pc.pools['google-flow'].visible = false;

    const { snapshot } = await throughLink(pc);
    expect(snapshot.externalSubscriptions).toEqual(pc.externalSubscriptions);
    expect(snapshot.pools['openai-codex'].visible).toBe(false);
    expect(snapshot.pools['claude-code']).toMatchObject({ visible: false, primaryRemainingPct: 60, weeklyRemainingPct: 70 });
    expect(snapshot.pools['antigravity-partner'].visible).toBe(false);
    expect(snapshot.pools['google-flow'].visible).toBe(false);
    expect(snapshot.pools['antigravity'].visible).toBe(true);

    const local = buildFreshState('ai_ultra_20x', 20, true, NOW);
    local.externalSubscriptions = { codexEnabled: true, codexTier: 'pro', claudeEnabled: true, claudeTier: 'max_5x', grokEnabled: false, grokTier: 'plus' };
    local.pools['openai-codex'] = { ...local.pools['openai-codex'], visible: true, primaryRemainingPct: 82, quotaObservedAt: at(-1) };
    local.pools['claude-code'] = { ...local.pools['claude-code'], visible: true };

    const merged = mergeSnapshotIntoLocalState(local, snapshot);
    const normalized = normalizeDashboardState(merged);
    for (const state of [merged, normalized]) {
      expect(state.pools['openai-codex'].visible).toBe(false);
      expect(state.pools['claude-code'].visible).toBe(false);
      expect(state.pools['antigravity-partner'].visible).toBe(false);
      expect(state.pools['google-flow'].visible).toBe(false);
      expect(state.pools['antigravity'].visible).toBe(true);
    }

    const preview = buildCouncilQuotaPreview(normalized, NOW);
    expect(preview.find((s) => s.seatId === 'codex_astra')).toMatchObject({ eligible: false, defaultSelected: false, ineligibleReason: 'Pool hidden' });
    expect(preview.find((s) => s.seatId === 'claude_opus')).toMatchObject({ eligible: false, defaultSelected: false });
    expect(preview.find((s) => s.seatId === 'gemini_neon')).toMatchObject({ eligible: true, defaultSelected: true });
  });

  it('keeps enabled visible external providers visible and stays within the QR budget with hidden pools', async () => {
    const enabledVisible = buildFreshState('ai_ultra_20x', 20, true, NOW);
    enabledVisible.externalSubscriptions = { codexEnabled: true, codexTier: 'pro', claudeEnabled: true, claudeTier: 'pro', grokEnabled: true, grokTier: 'ultra' };
    enabledVisible.pools['openai-codex'].visible = true;
    enabledVisible.pools['claude-code'].visible = true;
    enabledVisible.pools['xai-grok'].visible = true;

    const { snapshot: visibleSnapshot } = await throughLink(enabledVisible);
    expect(visibleSnapshot.pools['openai-codex'].visible).toBe(true);
    expect(visibleSnapshot.pools['claude-code'].visible).toBe(true);
    expect(visibleSnapshot.pools['xai-grok'].visible).toBe(true);
    expect(visibleSnapshot.externalSubscriptions).toMatchObject({ grokEnabled: true, grokTier: 'ultra' });
    const visiblePreview = buildCouncilQuotaPreview(normalizeDashboardState(visibleSnapshot), NOW);
    expect(visiblePreview.find((s) => s.seatId === 'codex_astra')).toMatchObject({ eligible: true, defaultSelected: true });

    const googleOnly = buildFreshState('ai_ultra_20x', 15, true, NOW);
    const { url: googleUrl, snapshot: googleSnapshot } = await throughLink(googleOnly);
    expect(googleSnapshot.pools['openai-codex'].visible).toBe(false);
    expect(googleSnapshot.pools['claude-code'].visible).toBe(false);
    // Unchanged Google-only dashboards omit all disabled external provider pools (0 extra bytes).
    const packedPart = googleUrl.split('#snapshot=')[1];
    expect(packedPart.startsWith('z.') || packedPart.startsWith('p.')).toBe(true);
    const rawBytes = Uint8Array.from(
      atob(packedPart.slice(2).replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (packedPart.slice(2).length % 4)) % 4)),
      (c) => c.charCodeAt(0)
    );
    const decodedJson = packedPart.startsWith('z.')
      ? await new Response(new Response(rawBytes).body!.pipeThrough(new DecompressionStream('deflate-raw'))).text()
      : new TextDecoder().decode(rawBytes);
    expect(JSON.parse(decodedJson).p).toEqual({});

    const busyHidden = busyDashboard();
    busyHidden.pools['openai-codex'].visible = false;
    busyHidden.pools['claude-code'].visible = false;
    busyHidden.pools['google-flow'].visible = false;
    const { url: busyHiddenUrl, snapshot: busyHiddenSnapshot } = await throughLink(busyHidden);
    const { modules } = QRCode.create(busyHiddenUrl, { errorCorrectionLevel: 'L' });
    expect(modules.size).toBeLessThanOrEqual(101);
    expect(busyHiddenSnapshot.pools['openai-codex'].visible).toBe(false);
    expect(busyHiddenSnapshot.pools['claude-code'].visible).toBe(false);
    expect(busyHiddenSnapshot.pools['google-flow'].visible).toBe(false);
  });

  it('preserves isDemoData in demo snapshots without fabricating quotaObservedAt or leaking to bridge (W2-PD-06)', async () => {
    const unpackRawPayload = async (url: string) => {
      const packedPart = url.split('#snapshot=')[1];
      const rawBytes = Uint8Array.from(
        atob(packedPart.slice(2).replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (packedPart.slice(2).length % 4)) % 4)),
        (c) => c.charCodeAt(0)
      );
      const decodedJson = packedPart.startsWith('z.')
        ? await new Response(new Response(rawBytes).body!.pipeThrough(new DecompressionStream('deflate-raw'))).text()
        : new TextDecoder().decode(rawBytes);
      return JSON.parse(decodedJson) as Record<string, unknown>;
    };

    // Real dashboards omit `d` completely (0 extra bytes for QR budget).
    const realUrl = (await throughLink(busyDashboard())).url;
    expect(await unpackRawPayload(realUrl)).not.toHaveProperty('d');

    const demo = buildDemoUltraState(NOW);
    const { url: demoUrl, snapshot: demoSnapshot } = await throughLink(demo);
    expect((await unpackRawPayload(demoUrl)).d).toBe(1);
    expect(demoSnapshot.isDemoData).toBe(true);
    expect(demoSnapshot.selectedTier).toBe('ai_ultra_20x');
    expect(demoSnapshot.pools['google-flow'].used).toBe(2400);
    for (const pool of Object.values(demoSnapshot.pools)) {
      expect(pool.quotaObservedAt).toBeUndefined();
      expect(pool.verifiedSource).toBeNull();
    }

    // Even a tampered demo link carrying m/f timestamps must never mint verified or observed readings.
    const tampered = {
      v: 4,
      n: Math.floor(NOW.getTime() / 60_000),
      t: ['ai_ultra_20x', 15, 0, 0],
      p: { 'google-flow': { u: 1200, m: -1, f: 'extension_live' } },
      c: [],
      k: [],
      d: 1,
    };
    const tamperedSnap = await decodeSnapshotFromHashValue(`p.${btoa(JSON.stringify(tampered))}`);
    expect(tamperedSnap.isDemoData).toBe(true);
    expect(tamperedSnap.pools['google-flow'].quotaObservedAt).toBeUndefined();
    expect(tamperedSnap.pools['google-flow'].verifiedSource).toBeNull();

    // Importing a demo snapshot onto a fresh browser keeps demo classification and pushes nothing to the local bridge.
    const fresh = buildFreshState('ai_pro', 15, false, NOW);
    const outcome = applySnapshotToLocalState(fresh, demoSnapshot);
    expect(outcome).toMatchObject({ applied: true, isDemo: true });
    expect(outcome.state.isDemoData).toBe(true);
    expect(outcome.state.pools['google-flow'].used).toBe(2400);
    expect(outcome.state.pools['google-flow'].quotaObservedAt).toBeUndefined();
    const renormalized = normalizeDashboardState(outcome.state);
    expect(renormalized.isDemoData).toBe(true);
    expect(renormalized.pools['google-flow'].quotaObservedAt).toBeUndefined();
    const bridgePatch = buildBridgePatch(renormalized, [], NOW);
    expect(bridgePatch).toEqual({ pools: {}, poolFlags: {} });
    expect(bridgePatch).not.toHaveProperty('tierConfigured');
    expect(bridgePatch).not.toHaveProperty('selectedTier');
  });

  it('refuses to overwrite real user telemetry when importing a demo snapshot (W2-PD-06)', async () => {
    const demo = buildDemoUltraState(NOW);
    const { snapshot: demoSnapshot } = await throughLink(demo);

    // Returning user with older real readings on AI Pro.
    const realUser = buildFreshState('ai_pro', 10, true, NOW);
    const olderObserved = at(-1440);
    realUser.pools['google-flow'] = {
      ...realUser.pools['google-flow'],
      used: 250,
      quotaObservedAt: olderObserved,
      lastUpdatedAt: olderObserved,
      verifiedSource: 'extension_live',
    };
    realUser.pools['antigravity'] = {
      ...realUser.pools['antigravity'],
      primaryRemainingPct: 88,
      quotaObservedAt: olderObserved,
      lastUpdatedAt: olderObserved,
    };

    const outcome = applySnapshotToLocalState(realUser, demoSnapshot);
    expect(outcome).toEqual({
      applied: false,
      reason: 'demo_blocked_by_own_data',
      state: realUser,
      message: DEMO_SNAPSHOT_BLOCKED_MESSAGE,
    });

    const merged = mergeSnapshotIntoLocalState(realUser, demoSnapshot);
    expect(merged).toBe(realUser);
    expect(merged.isDemoData).toBe(false);
    expect(merged.selectedTier).toBe('ai_pro');
    expect(merged.pools['google-flow']).toMatchObject({ used: 250, quotaObservedAt: olderObserved });
    expect(merged.pools['antigravity']).toMatchObject({ primaryRemainingPct: 88, quotaObservedAt: olderObserved });
    expect(buildBridgePatch(merged, [], NOW)).toMatchObject({ tierConfigured: true, selectedTier: 'ai_pro' });

    // Even before onboarding completes, real observed pool readings must not be clobbered by a demo snapshot.
    const unOnboardedWithTelemetry = buildFreshState('ai_pro', 15, false, NOW);
    unOnboardedWithTelemetry.pools['google-flow'] = {
      ...unOnboardedWithTelemetry.pools['google-flow'],
      used: 400,
      quotaObservedAt: at(-60),
      lastUpdatedAt: at(-60),
    };
    const blockedUnonboarded = applySnapshotToLocalState(unOnboardedWithTelemetry, demoSnapshot);
    expect(blockedUnonboarded.applied).toBe(false);
    expect(blockedUnonboarded.state).toBe(unOnboardedWithTelemetry);
  });
});
