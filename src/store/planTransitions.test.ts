import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDashboardStore } from './useDashboardStore';

const store = () => useDashboardStore.getState();
const perk = (id: string) => store().perks.find((p) => p.id === id);

beforeEach(() => {
  vi.setSystemTime('2026-12-22T15:00:00.000Z');
  store().resetAllData();
});
afterEach(() => vi.useRealTimers());

describe('changing the plan', () => {
  it('keeps perks, custom limits and hidden pools, and swaps the grant nobody claimed yet', () => {
    store().togglePerk('perk-yt-premium');
    store().updatePoolOverrides('google-flow', { limit: 1234 });
    store().updatePoolOverrides('notebooklm', { visible: false });
    expect(store().creditTranches.map((t) => t.grantedUsd)).toEqual([10]);

    store().selectTier('ai_ultra_20x', { preserveUsage: true, completeOnboarding: true });
    expect(perk('perk-yt-premium')).toMatchObject({ completed: true, title: 'YouTube Premium Family (6 seats)' });
    expect(store().pools['google-flow'].limit).toBe(1234);
    expect(store().pools['notebooklm'].visible).toBe(false);
    expect(store().pools['jules'].limit).toBe(300);
    expect(store().creditTranches.map((t) => t.grantedUsd)).toEqual([100]);
  });

  it('keeps money that was already claimed', () => {
    store().selectTier('ai_ultra_5x', { completeOnboarding: true });
    store().claimMonthlyCloudCredit();
    store().logCloudSpend(10, 'Batch run');
    store().selectTier('ai_ultra_20x', { preserveUsage: true });
    expect(store().creditTranches).toEqual([expect.objectContaining({ grantedUsd: 40, spentUsd: 10, claimed: true })]);
  });

  it('starts from real defaults when it ends the demo', () => {
    store().loadDemoProfile();
    store().selectTier('ai_pro', { preserveUsage: true, completeOnboarding: true });
    expect(store()).toMatchObject({ isDemoData: false, onboarded: true, usageHistory: [] });
    expect(store().pools['google-one-storage'].used).toBe(0);
    expect(store().creditTranches.map((t) => [t.grantedUsd, t.claimed])).toEqual([[10, false]]);
  });
});

describe('the credit ledger', () => {
  it('adds nothing when the same month is claimed twice', () => {
    store().claimMonthlyCloudCredit();
    const claimed = store().creditTranches;
    expect(claimed.map((t) => t.claimed)).toEqual([true]);

    store().claimMonthlyCloudCredit();
    expect(store().creditTranches).toBe(claimed);
    expect(store().usageLogs).toHaveLength(1);
  });

  it('refuses grants and spending that are not real months or amounts', () => {
    const before = store().creditTranches;
    for (const input of [{ grantMonth: '2026-13', grantedUsd: 50 }, { grantMonth: 'Dec 2026', grantedUsd: 50 }, { grantMonth: '2026-12', grantedUsd: Number.NaN }, { grantMonth: '2026-12', grantedUsd: 0 }]) {
      expect(store().addManualTranche(input), JSON.stringify(input)).toBe(false);
    }
    expect(store().logCloudSpend(Number.NaN, 'typo')).toEqual({ appliedFromCreditsUsd: 0, outOfPocketUsd: 0 });
    expect(store().creditTranches).toBe(before);

    expect(store().addManualTranche({ grantMonth: '2026-10', grantedUsd: 50 })).toBe(true);
    expect(store().creditTranches.at(-1)).toMatchObject({ grantMonth: '2026-10', expiresAt: '2027-10-31T23:59:59.000Z' });
  });
});

describe('taking back a quick log', () => {
  it('restores the pool, the credits and the log', () => {
    store().claimMonthlyCloudCredit();
    const { pools, creditTranches, usageLogs } = store();

    const undoFlow = store().logQuickAction('google-flow', 100, '+100 Veo');
    const undoCloud = store().logQuickAction('cloud-credits', 4, '$4 batch');
    expect(store().creditTranches[0].spentUsd).toBe(4);

    undoCloud?.();
    undoFlow?.();
    expect(store().creditTranches).toEqual(creditTranches);
    expect(store().usageLogs).toEqual(usageLogs);
    expect(store().pools['google-flow']).toEqual(pools['google-flow']);
  });

  it('offers nothing to take back when nothing was logged', () => {
    expect(store().logQuickAction('google-flow', Number.NaN, 'typo')).toBeUndefined();
    expect(store().logQuickAction('google-flow', 0, 'nothing')).toBeUndefined();
    expect(store().logQuickAction('no-such-pool', 5, 'unknown')).toBeUndefined();
    expect(store().usageLogs).toHaveLength(0);
  });
});
