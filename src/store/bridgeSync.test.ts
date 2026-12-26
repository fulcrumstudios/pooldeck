import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildBridgePatch, fetchProjectSignalsFromBridge } from '../utils/localBridge';
import { installSessionAwarenessViaBridge } from '../utils/sessionAwarenessBridge';
import { pushToBridge, syncWithBridge } from './bridgeSync';
import { useDashboardStore } from './useDashboardStore';

const NOW = new Date('2026-12-22T15:00:00.000Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const store = () => useDashboardStore.getState();
const patchOf = () => buildBridgePatch(store()) as { pools: Record<string, Record<string, unknown>>; poolFlags: Record<string, unknown>; [key: string]: unknown };

interface Call {
  path: string;
  method: string;
  body?: Record<string, unknown>;
}

/** Answers like the local bridge. A path that is not listed gives a 404. */
function fakeBridge(answers: Record<string, unknown>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      calls.push({ path, method: init?.method ?? 'GET', ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      return new Response(JSON.stringify(answers[path] ?? {}), { status: path in answers ? 200 : 404 });
    })
  );
  return calls;
}

beforeEach(() => {
  vi.setSystemTime(NOW);
  store().resetAllData();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('what agents on this PC are told', () => {
  it('says nothing about a plan nobody chose, or about the demo', () => {
    expect(patchOf()).toEqual({ pools: {}, poolFlags: {} });
    store().loadDemoProfile();
    expect(patchOf()).toEqual({ pools: {}, poolFlags: {} });
  });

  it('sends the chosen plan, but numbers only for pools somebody measured, with the time they were measured', () => {
    store().selectTier('ai_ultra_20x', { completeOnboarding: true, billingDayOfMonth: 20 });
    store().applyBridgeTelemetryMerge({ pools: { 'google-flow': { used: 528, quotaObservedAt: at(-45) } } });

    const patch = patchOf();
    expect(patch).toMatchObject({ tierConfigured: true, selectedTier: 'ai_ultra_20x', billingDayOfMonth: 20 });
    expect(patch.pools['google-flow']).toMatchObject({ used: 528, limit: 25_000, lastVerifiedAt: at(-45), lastUpdatedAt: at(-45) });
    expect(patch.pools['antigravity']).toMatchObject({ name: 'Antigravity (Gemini Models)', visible: true });
    expect(patch.pools['antigravity']).not.toHaveProperty('primaryRemainingPct');
    expect(patch.pools['antigravity']).not.toHaveProperty('lastUpdatedAt');
  });

  it('calls the month claimed only when its own grant is, whatever older months say', () => {
    store().selectTier('ai_ultra_20x', { completeOnboarding: true });
    store().addManualTranche({ grantMonth: '2026-10', grantedUsd: 100, source: 'monthly_grant', claimed: false });
    const december = store().creditTranches.find((t) => t.grantMonth === '2026-12')!;
    expect(patchOf().creditVault).toMatchObject({ currentMonthClaimed: false, unclaimedUsd: 200 });
    store().claimMonthlyCloudCredit(december.id);
    expect(patchOf().creditVault).toMatchObject({ currentMonthClaimed: true, activeBalanceUsd: 100, unclaimedUsd: 100 });
  });

  it('passes on the 402 flag the extension raised, but not flags that came from the bridge', () => {
    store().setPoolDepletionFlag('cloud-credits', { depleted: true, note: 'Prepay $0.00', flaggedAt: at(0), source: 'extension' });
    store().setPoolDepletionFlag('google-flow', { depleted: true, note: '402', flaggedAt: at(0), source: 'mcp_agent' });
    expect(Object.keys(patchOf().poolFlags)).toEqual(['cloud-credits']);
  });

  it('one-click setup leaves the plan out while the demo is showing', async () => {
    const calls = fakeBridge({ '/pool-telemetry': {}, '/session-awareness/install': { ok: true } });
    store().loadDemoProfile();
    await installSessionAwarenessViaBridge(store(), { clients: ['claude'] });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /pool-telemetry', 'POST /session-awareness/install']);
    expect(calls[1].body).toEqual({ clients: ['claude'] });

    store().selectTier('ai_pro', { completeOnboarding: true });
    await installSessionAwarenessViaBridge(store());
    expect(calls.at(-1)?.body).toMatchObject({ selectedTier: 'ai_pro' });
  });
});

describe('syncing with the bridge', () => {
  const sync = (parts: Record<string, unknown>) => ({ '/health': { ok: true, features: [] }, '/sync': { syncedAt: at(0), ...parts }, '/pool-telemetry': { ok: true, state: {} } });

  it('keeps the other numbers when `agy` prints something odd or parts of the answer are missing', async () => {
    fakeBridge(sync({ agyRawJson: '{"oops":1}', telemetry: { pools: { 'google-flow': { used: 528, quotaObservedAt: at(-1) } } } }));
    expect(await syncWithBridge('http://127.0.0.1:47321')).toEqual({ agySummary: null, projectCount: 0 });
    expect(store().pools['google-flow'].used).toBe(528);
  });

  it('hands over what this browser measured, and withdraws a flag that a later payment disproved', async () => {
    const flag = { depleted: true, note: 'Prepay $0.00', flaggedAt: at(-30), source: 'extension' };
    const calls = fakeBridge(sync({ telemetry: { poolFlags: { 'cloud-credits': flag } } }));
    store().applyExtensionTelemetrySync({
      version: '2.2.0',
      sentAt: at(0),
      observations: [{ poolId: 'cloud-credits', capturedAt: at(-5), surfaceHost: 'aistudio.google.com', confidence: 'high', prepayBalanceUsd: 5, summary: '' }],
    });

    await syncWithBridge('http://127.0.0.1:47321');
    expect(store().poolFlags).toEqual({});
    const pushed = calls.at(-1);
    expect(pushed).toMatchObject({ method: 'POST', path: '/pool-telemetry' });
    expect(pushed?.body).toMatchObject({ poolFlags: { 'cloud-credits': null }, pools: { 'cloud-credits': { lastVerifiedAt: at(-5) } } });
  });

  it('is quiet when the bridge is not running', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    expect(await syncWithBridge('http://127.0.0.1:47321')).toBeNull();
    expect(await pushToBridge()).toBe(false);
    expect(await fetchProjectSignalsFromBridge('http://127.0.0.1:47321', { force: true })).toBeNull();
  });

  it('fetches project signals with optional force=1 and ignores malformed or non-loopback responses', async () => {
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requestedUrls.push(String(url));
        return Response.json({ configuredCount: 2, projects: [{ projectId: 'prj_1', name: 'pooldeck', signals: [] }] });
      })
    );

    const forced = await fetchProjectSignalsFromBridge('http://127.0.0.1:47321', { force: true });
    expect(forced).toMatchObject({ configuredCount: 2, projects: [{ projectId: 'prj_1', name: 'pooldeck' }] });
    await fetchProjectSignalsFromBridge('http://127.0.0.1:47321');
    expect(requestedUrls).toEqual(['http://127.0.0.1:47321/project-signals?force=1', 'http://127.0.0.1:47321/project-signals']);

    expect(await fetchProjectSignalsFromBridge('https://evil.example', { force: true })).toBeNull();
    expect(requestedUrls).toHaveLength(2);

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ configuredCount: 1, projects: 'bad' })));
    expect(await fetchProjectSignalsFromBridge('http://127.0.0.1:47321', { force: true })).toBeNull();
  });
});
