import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtensionObservation } from '../utils/extensionBridge';
import { computeCreditSummary } from '../utils/creditLedger';
import { markFlagClearedLocally, type MultiProviderBridgeResponse } from '../utils/localBridge';
import { useDashboardStore } from './useDashboardStore';

const NOW = new Date('2026-12-22T15:00:00.000Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const store = () => useDashboardStore.getState();
const pool = (id: string) => store().pools[id];

const capture = (observation: Pick<ExtensionObservation, 'poolId'> & Partial<ExtensionObservation>) =>
  store().applyExtensionTelemetrySync({
    version: '2.2.0',
    sentAt: at(0),
    observations: [{ capturedAt: new Date().toISOString(), surfaceHost: 'test', confidence: 'high', summary: '', ...observation }],
  });

beforeEach(() => {
  vi.setSystemTime(NOW);
  store().resetAllData();
  store().selectTier('ai_ultra_20x', { completeOnboarding: true });
});
afterEach(() => vi.useRealTimers());

describe('extension captures', () => {
  it('counts each capture once and never lets an old one undo later edits or show a hidden pool', () => {
    const old = { poolId: 'google-flow', remaining: 20_000, capturedAt: at(-60) } as const;
    expect(capture(old)).toBe(1);
    expect(pool('google-flow').used).toBe(5000);
    // The extension sends everything it has again on every page load.
    expect(capture(old)).toBe(0);

    store().updatePoolNumeric('google-flow', 7000);
    expect(capture(old)).toBe(0);
    expect(pool('google-flow').used).toBe(7000);

    store().updatePoolOverrides('google-flow', { visible: false });
    vi.setSystemTime(at(5));
    expect(capture({ poolId: 'google-flow', remaining: 17_000 })).toBe(1);
    expect(pool('google-flow')).toMatchObject({ used: 8000, visible: false });
  });

  it('puts the AI Studio billing page into the ledger, and raises and clears the 402 prepay flag', () => {
    const page = { poolId: 'cloud-credits', activePromoUsd: 99.46, limit: 100, apiBillingMode: 'prepay_ai_studio' } as const;
    capture({ ...page, prepayBalanceUsd: 0 });

    expect(store().creditTranches).toEqual([expect.objectContaining({ grantMonth: '2026-12', grantedUsd: 100, spentUsd: 0.54, claimed: true })]);
    expect(store().perks.find((p) => p.id === 'perk-claim-cloud')?.completed).toBe(true);
    expect(store()).toMatchObject({ apiBillingMode: 'prepay', prepayBalanceUsd: 0 });
    expect(store().poolFlags['cloud-credits']).toMatchObject({ depleted: true, source: 'extension' });

    vi.setSystemTime(at(10));
    capture({ ...page, prepayBalanceUsd: 5 });
    expect(store().poolFlags['cloud-credits']).toBeUndefined();
  });

  it('adds nothing for a balance that earlier grants already explain', () => {
    store().addManualTranche({ grantMonth: '2026-11', grantedUsd: 100, source: 'monthly_grant' });
    const december = () => store().creditTranches.find((t) => t.grantMonth === '2026-12');
    const balance = () => computeCreditSummary(store().creditTranches, new Date()).activeBalanceUsd;

    vi.setSystemTime(at(10));
    capture({ poolId: 'cloud-credits', activePromoUsd: 90 });
    expect(balance()).toBe(90);
    expect(december()?.claimed).toBe(false);

    vi.setSystemTime(at(20));
    capture({ poolId: 'cloud-credits', activePromoUsd: 190 });
    expect(balance()).toBe(190);
    expect(december()?.claimed).toBe(true);
  });
});

describe('leaving demo mode', () => {
  beforeEach(() => store().loadDemoProfile());

  it('drops every made-up number with the first real one', () => {
    store().logQuickAction('google-colab', 50, 'L4 GPU');
    expect(pool('google-colab').used).toBe(170);

    capture({ poolId: 'google-flow', remaining: 24_000 });
    expect(store()).toMatchObject({ isDemoData: false, onboarded: false, familySharingEnabled: false, usageLogs: [], usageHistory: [] });
    expect(pool('google-flow').used).toBe(1000);
    expect(pool('antigravity')).toMatchObject({ primaryRemainingPct: 100, weeklyRemainingPct: 100 });
    expect(pool('google-colab').used).toBe(0);
    expect(pool('google-one-storage').used).toBe(0);
    expect(store().creditTranches.map((t) => [t.grantMonth, t.claimed])).toEqual([['2026-12', false]]);
    expect(store().perks.some((p) => p.completed)).toBe(false);
  });

  it('keeps numbers that were entered on top of the demo', () => {
    store().updatePoolPercent('gemini-app', 44, 55);
    capture({ poolId: 'google-flow', remaining: 24_000 });
    expect(pool('gemini-app')).toMatchObject({ primaryRemainingPct: 44, weeklyRemainingPct: 55 });
  });
});

describe('Codex and Claude', () => {
  const report = (parts: Partial<MultiProviderBridgeResponse>) =>
    store().applyMultiProviderTelemetry({ collectedAt: new Date().toISOString(), agyStatus: 'ok', codex: null, claude: null, ...parts });
  const codexAt = (minutes: number, primaryRemainingPct: number) => ({ codex: { available: true, primaryRemainingPct, weeklyRemainingPct: 49, observedAt: at(minutes) } });

  it('shows a subscription when it is first found, then respects the user switching it off', () => {
    expect(report(codexAt(-5, 80))).toBe(1);
    expect(store().externalSubscriptions.codexEnabled).toBe(true);
    expect(pool('openai-codex')).toMatchObject({ visible: true, primaryRemainingPct: 80 });

    store().setExternalSubscriptions({ codexEnabled: false });
    expect(report(codexAt(1, 70))).toBe(0);
    expect(store().externalSubscriptions.codexEnabled).toBe(false);
    expect(pool('openai-codex').visible).toBe(false);
  });

  it("prefers Codex's own log over hand edits, but not over a later reading of the usage page", () => {
    report(codexAt(-30, 80));
    store().updatePoolPercent('openai-codex', 10, 10);
    report(codexAt(-30, 80));
    expect(pool('openai-codex').primaryRemainingPct).toBe(80);

    capture({ poolId: 'openai-codex', primaryRemainingPct: 60, weeklyRemainingPct: 40 });
    expect(report(codexAt(-30, 80))).toBe(0);
    expect(pool('openai-codex').primaryRemainingPct).toBe(60);
  });

  it('never lets local Claude activity replace a measured percentage', () => {
    capture({ poolId: 'claude-code', primaryRemainingPct: 62, weeklyRemainingPct: 78 });
    report({ claude: { available: true, observedApiActivityUsd5h: 3.2, recentSessions24h: 4, lastActivityAt: at(0) } });
    expect(pool('claude-code')).toMatchObject({ primaryRemainingPct: 62, weeklyRemainingPct: 78, verifiedSource: 'extension_live', observedApiActivityUsd5h: 3.2 });
  });
});

describe('numbers from the local bridge', () => {
  it('takes newer ones including used credits, and ignores older and never measured ones', () => {
    const applied = store().applyBridgeTelemetryMerge({
      pools: {
        'google-flow': { used: 528, limit: 25_000, quotaObservedAt: at(-10), lastUpdatedAt: at(0) },
        antigravity: { primaryRemainingPct: 100, weeklyRemainingPct: 100, lastUpdatedAt: at(0) },
      },
    });
    expect(applied).toBe(1);
    expect(pool('google-flow')).toMatchObject({ used: 528, quotaObservedAt: at(-10), verifiedSource: 'mcp_bridge' });
    expect(pool('antigravity').quotaObservedAt).toBeUndefined();

    expect(store().applyBridgeTelemetryMerge({ pools: { 'google-flow': { used: 100, quotaObservedAt: at(-60) } } })).toBe(0);
    expect(pool('google-flow').used).toBe(528);
  });

  it('keeps a cleared depletion flag away until it is raised again', () => {
    const flag = (minutes: number) => ({ poolFlags: { 'google-flow': { depleted: true, note: '402', flaggedAt: at(minutes), source: 'mcp_agent' } } });
    store().applyBridgeTelemetryMerge(flag(-10));
    expect(store().poolFlags['google-flow']?.note).toBe('402');

    markFlagClearedLocally('google-flow');
    store().setPoolDepletionFlag('google-flow', null);
    store().applyBridgeTelemetryMerge(flag(-10));
    expect(store().poolFlags).toEqual({});

    store().applyBridgeTelemetryMerge(flag(1));
    expect(store().poolFlags['google-flow']?.depleted).toBe(true);
  });
});
