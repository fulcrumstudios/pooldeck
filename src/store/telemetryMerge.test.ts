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

describe('free reset and refresh hardening', () => {
  it('resetPoolNow clears timers, verifiedSource, and poolFlags, and resists stale pre-reset Codex rollouts', () => {
    store().setExternalSubscriptions({ codexEnabled: true });
    const oldObserved = at(-60);
    store().applyMultiProviderTelemetry({
      collectedAt: at(-55),
      agyStatus: 'cached',
      codex: {
        available: true,
        planType: 'plus',
        primaryRemainingPct: 15,
        weeklyRemainingPct: 40,
        exactPrimaryResetAt: at(180),
        exactWeeklyResetAt: at(24 * 60),
        observedAt: oldObserved,
        freshnessState: 'live',
      },
      claude: null,
    });
    store().setPoolDepletionFlag('openai-codex', {
      depleted: true,
      note: '429 limit reached',
      flaggedAt: at(-58),
      source: 'mcp_agent',
    });

    store().resetPoolNow('openai-codex');
    expect(pool('openai-codex')).toMatchObject({
      primaryRemainingPct: 100,
      weeklyRemainingPct: 100,
      exactPrimaryResetAt: null,
      exactWeeklyResetAt: null,
      windowStartedAt: null,
      verifiedSource: null,
    });
    expect(store().poolFlags['openai-codex']).toBeUndefined();

    // Polling stale rollout log from before the manual reset must NOT revert it
    const applied = store().applyMultiProviderTelemetry({
      collectedAt: at(0),
      agyStatus: 'cached',
      codex: {
        available: true,
        planType: 'plus',
        primaryRemainingPct: 15,
        weeklyRemainingPct: 40,
        exactPrimaryResetAt: at(180),
        exactWeeklyResetAt: at(24 * 60),
        observedAt: oldObserved,
        freshnessState: 'live',
      },
      claude: null,
    });
    expect(applied).toBe(0);
    expect(pool('openai-codex')).toMatchObject({ primaryRemainingPct: 100, weeklyRemainingPct: 100, exactPrimaryResetAt: null });

    // A genuinely newer Codex rollout after the reset takes over again
    const laterApplied = store().applyMultiProviderTelemetry({
      collectedAt: at(10),
      agyStatus: 'cached',
      codex: {
        available: true,
        planType: 'plus',
        primaryRemainingPct: 88,
        weeklyRemainingPct: 95,
        exactPrimaryResetAt: at(310),
        observedAt: at(10),
        freshnessState: 'live',
      },
      claude: null,
    });
    expect(laterApplied).toBe(1);
    expect(pool('openai-codex')).toMatchObject({ primaryRemainingPct: 88, weeklyRemainingPct: 95, verifiedSource: 'codex_local_live' });
  });

  it('applyAgyUsageSync rejects zero-value sentinel timestamps, drops expired timers on refill, and clears depletion flags', async () => {
    const { parseAgyUsageOutput } = await import('../utils/localBridge');
    store().updatePoolPercent('antigravity', 0, 20);
    store().setPoolDepletionFlag('antigravity', {
      depleted: true,
      note: 'Hit 5h cap',
      flaggedAt: at(-30),
      source: 'mcp_agent',
    });

    const parsed = parseAgyUsageOutput(
      JSON.stringify({
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini Models',
                buckets: [
                  { id: 'gemini-weekly', window: 'weekly', used_fraction: 0, reset_time: '0001-01-01T00:00:00Z' },
                  { id: 'gemini-5h', window: '5h', remainingPercent: 100, resetTime: '1970-01-01T00:00:00Z' },
                ],
              },
            ],
          },
        },
      }),
      NOW
    );
    expect(parsed.groups[0]).toMatchObject({
      fiveHourRemainingPct: 100,
      weeklyRemainingPct: 100,
      fiveHourResetAt: null,
      weeklyResetAt: null,
    });

    store().applyAgyUsageSync(
      {
        syncedAt: at(0),
        rawSummary: 'Gemini 100% 5h · 100% wk',
        groups: [
          {
            poolId: 'antigravity',
            groupName: 'Gemini Models',
            fiveHourRemainingPct: 100,
            weeklyRemainingPct: 100,
            fiveHourResetAt: at(-60),
            weeklyResetAt: at(24 * 60),
          },
        ],
      },
      'agy_cli_live'
    );
    expect(pool('antigravity')).toMatchObject({
      primaryRemainingPct: 100,
      weeklyRemainingPct: 100,
      exactPrimaryResetAt: null,
      exactWeeklyResetAt: at(24 * 60),
      windowStartedAt: null,
      lastResetAt: at(0),
    });
    expect(store().poolFlags['antigravity']).toBeUndefined();
  });

  it('clears stale timers and depletion flags on extension free-reset capture and runAutoResets', () => {
    store().applyExtensionTelemetrySync({
      version: '2.2.0',
      sentAt: at(-30),
      observations: [
        {
          poolId: 'claude-code',
          capturedAt: at(-30),
          surfaceHost: 'claude.ai',
          confidence: 'high',
          primaryRemainingPct: 0,
          weeklyRemainingPct: 40,
          exactPrimaryResetAt: at(120),
          summary: 'Claude 0% 5h',
        },
      ],
    });
    store().setPoolDepletionFlag('claude-code', { depleted: true, note: 'limit', flaggedAt: at(-25), source: 'mcp_agent' });

    expect(capture({ poolId: 'claude-code', primaryRemainingPct: 100, weeklyRemainingPct: 100, capturedAt: at(0) })).toBe(1);
    expect(pool('claude-code')).toMatchObject({
      primaryRemainingPct: 100,
      weeklyRemainingPct: 100,
      exactPrimaryResetAt: null,
      windowStartedAt: null,
    });
    expect(store().poolFlags['claude-code']).toBeUndefined();

    // Auto-reset clears depletion flags too
    store().updatePoolPercent('antigravity', 0, 80);
    store().syncPoolRemainingTimer('antigravity', 1, 0);
    store().setPoolDepletionFlag('antigravity', { depleted: true, note: '429', flaggedAt: at(0), source: 'mcp_agent' });
    expect(store().runAutoResets(new Date(NOW.getTime() + 90 * 60_000))).toBe(1);
    expect(pool('antigravity').primaryRemainingPct).toBe(80);
    expect(store().poolFlags['antigravity']).toBeUndefined();
  });
});
