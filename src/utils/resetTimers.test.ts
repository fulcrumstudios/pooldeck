import { describe, expect, it } from 'vitest';
import { buildInitialPoolsForTier } from '../data/plans';
import type { PoolState } from '../types/dashboard';
import {
  computeMostRecentBillingAnchor,
  computeNextBillingReset,
  computeNextDailyUtcReset,
  evaluatePoolAutoResets,
  formatCountdown,
  formatGb,
  getPoolResetInfo,
} from './resetTimers';

describe('resetTimers', () => {
  it('clamps billing day 31 safely on short months including non-leap and leap Feb', () => {
    const febNonLeap = computeNextBillingReset(31, new Date(2026, 1, 10, 12, 0, 0));
    expect(febNonLeap.getFullYear()).toBe(2026);
    expect(febNonLeap.getMonth()).toBe(1);
    expect(febNonLeap.getDate()).toBe(28);

    const febLeap = computeNextBillingReset(31, new Date(2028, 1, 10, 12, 0, 0));
    expect(febLeap.getFullYear()).toBe(2028);
    expect(febLeap.getMonth()).toBe(1);
    expect(febLeap.getDate()).toBe(29);

    const apr = computeNextBillingReset(31, new Date(2026, 3, 5, 8, 0, 0));
    expect(apr.getMonth()).toBe(3);
    expect(apr.getDate()).toBe(30);
  });

  it('advances to next month when current month billing anchor has passed', () => {
    const now = new Date(2026, 11, 18, 9, 0, 0); // Dec 18
    const next = computeNextBillingReset(15, now);
    expect(next.getFullYear()).toBe(2027);
    expect(next.getMonth()).toBe(0); // Jan
    expect(next.getDate()).toBe(15);

    const recent = computeMostRecentBillingAnchor(15, now);
    expect(recent.getFullYear()).toBe(2026);
    expect(recent.getMonth()).toBe(11);
    expect(recent.getDate()).toBe(15);
  });

  it('computes next UTC midnight cleanly', () => {
    const now = new Date('2026-12-09T14:30:00Z');
    const next = computeNextDailyUtcReset(now);
    expect(next.toISOString()).toBe('2026-12-10T00:00:00.000Z');
  });

  it('auto-refills 5h window up to remaining weekly headroom and clears weekly on 7d boundary', () => {
    const start = new Date('2026-12-01T10:00:00Z');
    const pools = buildInitialPoolsForTier('ai_ultra_20x', start);
    pools['gemini-app'] = {
      ...pools['gemini-app'],
      primaryRemainingPct: 10,
      weeklyRemainingPct: 65,
      windowStartedAt: start.toISOString(),
      weeklyAnchorAt: start.toISOString(),
    };

    // After 5h 10m -> 5h window refills to 65% (respecting weekly headroom)
    const after5h = new Date('2026-12-01T15:10:00Z');
    const res1 = evaluatePoolAutoResets(pools, 15, after5h);
    expect(res1.changed).toBe(true);
    expect(res1.pools['gemini-app'].primaryRemainingPct).toBe(65);
    expect(res1.pools['gemini-app'].windowStartedAt).toBeNull();

    // After 7d 1h -> weekly ceiling resets fully to 100%
    const after7d = new Date('2026-12-08T11:00:00Z');
    const res2 = evaluatePoolAutoResets(res1.pools, 15, after7d);
    expect(res2.changed).toBe(true);
    expect(res2.pools['gemini-app'].primaryRemainingPct).toBe(100);
    expect(res2.pools['gemini-app'].weeklyRemainingPct).toBe(100);
  });

  it('auto-resets monthly Flow credits and rolling 24h Jules tasks when boundaries pass', () => {
    const dec10 = new Date(2026, 11, 10, 12, 0, 0);
    const pools = buildInitialPoolsForTier('ai_pro', dec10);
    pools['google-flow'] = {
      ...pools['google-flow'],
      used: 750,
      lastResetAt: dec10.toISOString(),
    };
    pools['jules'] = {
      ...pools['jules'],
      used: 45,
      windowStartedAt: dec10.toISOString(),
    };

    const dec16 = new Date(2026, 11, 16, 12, 0, 0);
    const res = evaluatePoolAutoResets(pools, 15, dec16);
    expect(res.changed).toBe(true);
    expect(res.pools['google-flow'].used).toBe(0);
    expect(res.pools['jules'].used).toBe(0);
    expect(res.pools['jules'].windowStartedAt).toBeNull();
  });

  it('formats countdowns and GB/TB values cleanly', () => {
    expect(formatCountdown(0)).toBe('Ready');
    expect(formatCountdown(3 * 3600_000 + 5 * 60_000 + 9_000)).toBe('03:05:09');
    expect(formatCountdown(2 * 86400_000 + 4 * 3600_000, true)).toBe('2d 4h');
    expect(formatGb(400)).toBe('400 GB');
    expect(formatGb(5120)).toBe('5.00 TB');
    expect(formatGb(30720)).toBe('30.0 TB');
  });
});

describe('refills go by when the numbers were measured', () => {
  const opened = new Date('2026-12-01T10:00:00Z');
  const later = new Date('2026-12-22T15:00:00Z');
  const soon = new Date(later.getTime() + 30_000);
  const measuredNow = { quotaObservedAt: later.toISOString(), lastUpdatedAt: later.toISOString() };

  /** Pools of an app that was opened three weeks ago and used for the first time just now. */
  const afterFirstUse = (id: string, use: Partial<PoolState>) => {
    const pools = buildInitialPoolsForTier('ai_ultra_20x', opened);
    pools[id] = { ...pools[id], ...measuredNow, ...use };
    return pools;
  };
  const settle = (pools: Record<string, PoolState>, now: Date) => evaluatePoolAutoResets(pools, 15, now);

  it('keeps the first usage after an idle day, week or month', () => {
    for (const [id, use] of [
      ['jules', { used: 5, windowStartedAt: later.toISOString() }],
      ['gemini-cli', { used: 40 }],
      ['google-flow', { used: 300 }],
      ['antigravity', { primaryRemainingPct: 80, weeklyRemainingPct: 90, windowStartedAt: later.toISOString() }],
    ] as const) {
      const pools = afterFirstUse(id, use);
      const { resetEvents, pools: next } = settle(pools, soon);
      expect(resetEvents, id).toEqual([]);
      expect(next[id], id).toMatchObject(use);
    }
  });

  it('refills a pool measured at 0% once its reset time has passed', () => {
    const resetAt = new Date(later.getTime() + 3600_000).toISOString();
    const pools = afterFirstUse('claude-code', { primaryRemainingPct: 0, weeklyRemainingPct: 40, exactPrimaryResetAt: resetAt });
    expect(settle(pools, soon).pools['claude-code'].primaryRemainingPct).toBe(0);
    const { pools: next, resetEvents } = settle(pools, new Date(later.getTime() + 2 * 3600_000));
    expect(next['claude-code']).toMatchObject({ primaryRemainingPct: 40, exactPrimaryResetAt: null });
    expect(resetEvents).toHaveLength(1);
  });

  it('survives a pool whose saved times are damaged', () => {
    const pools = afterFirstUse('gemini-app', { primaryRemainingPct: 50, windowStartedAt: 'not a date', weeklyAnchorAt: '', exactPrimaryResetAt: 'x' });
    expect(() => settle(pools, soon)).not.toThrow();
    expect(settle(pools, new Date(later.getTime() + 6 * 3600_000)).pools['gemini-app'].primaryRemainingPct).toBe(100);
  });

  it('treats a verified idle 100% weekly pool as idle with no synthetic 7d countdown and marks verified auto-refills reset_expected', () => {
    const pools = buildInitialPoolsForTier('ai_ultra_20x', later);
    pools['openai-codex'] = {
      ...pools['openai-codex'],
      visible: true,
      primaryRemainingPct: 100,
      weeklyRemainingPct: 100,
      exactPrimaryResetAt: null,
      exactWeeklyResetAt: null,
      windowStartedAt: null,
      verifiedSource: 'extension_live',
    };
    const info = getPoolResetInfo(pools['openai-codex'], 18, later);
    expect(info.primaryResetAt).toBeNull();
    expect(info.secondaryResetAt).toBeNull();

    const resetAt = new Date(later.getTime() + 3600_000).toISOString();
    const depleted = afterFirstUse('antigravity', {
      primaryRemainingPct: 0,
      weeklyRemainingPct: 80,
      exactPrimaryResetAt: resetAt,
      verifiedSource: 'agy_cli_live',
    });
    const refilled = settle(depleted, new Date(later.getTime() + 2 * 3600_000));
    expect(refilled.pools['antigravity']).toMatchObject({
      primaryRemainingPct: 80,
      exactPrimaryResetAt: null,
      freshnessState: 'reset_expected',
    });
  });
});
