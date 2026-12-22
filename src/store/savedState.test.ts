import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardState } from '../types/dashboard';
import { normalizeDashboardState } from './normalizeState';
import { SAVE_FAILED_EVENT, followOtherTabs, undoPoint, useDashboardStore } from './useDashboardStore';

const STORAGE_KEY = 'pooldeck-google-ai-v1';
const store = () => useDashboardStore.getState();
const importRaw = (raw: unknown) => store().importBackupState(raw as Partial<DashboardState>);

beforeEach(() => store().resetAllData());
afterEach(() => vi.restoreAllMocks());

describe('data saved by older versions', () => {
  it('finds pools and perks again that have been renamed or retired since', () => {
    const state = normalizeDashboardState({
      schemaVersion: 7,
      selectedTier: 'ai_pro',
      pools: {
        'labs-frontier': { metering: 'entitlement', visible: false },
        'topup-credits': { used: 10, limit: 500, visible: true },
        'gemini-app': { metering: 'dual_percent', cadence: 'rolling_24h', primaryRemainingPct: 40, weeklyRemainingPct: 70, lastUpdatedAt: '2026-12-20T10:00:00.000Z' },
      },
      perks: [{ id: 'perk-workspace', completed: true }],
    });
    expect(state.pools['labs-workspace'].visible).toBe(false);
    expect(state.pools['topup-credits']).toMatchObject({ used: 10, limit: 500 });
    expect(state.poolOrder).toContain('topup-credits');
    expect(state.perks.find((p) => p.id === 'perk-workspace-ai')?.completed).toBe(true);
    // What a pool is comes from the current plan, otherwise its timer would never run out.
    expect(state.pools['gemini-app']).toMatchObject({ cadence: 'rolling_5h_weekly', primaryRemainingPct: 40, quotaObservedAt: '2026-12-20T10:00:00.000Z' });
  });

  it('survives damaged entries', () => {
    const state = normalizeDashboardState({
      selectedTier: 'constructor',
      billingDayOfMonth: 99,
      pools: { antigravity: null, 'google-flow': { used: 'lots', limit: Number.NaN } },
      creditTranches: [null, 'x', { grantMonth: '2026-12' }, { grantMonth: 'never' }],
      usageLogs: 'none',
      poolFlags: [],
      livingWorkflows: [{ id: 'broken' }],
      projectDecisionNotes: { p1: 'x' },
    });
    expect(state).toMatchObject({ selectedTier: 'ai_pro', billingDayOfMonth: 31, usageLogs: [], poolFlags: {}, projectDecisionNotes: {} });
    expect(state.pools['google-flow']).toMatchObject({ used: 0, limit: 1000 });
    expect(state.creditTranches).toEqual([expect.objectContaining({ grantMonth: '2026-12', grantedUsd: 0, claimed: false })]);
    expect(state.livingWorkflows.every((w) => w.steps.length > 0)).toBe(true);
  });
});

describe('restoring a backup', () => {
  it("cannot replace the app's own functions", () => {
    importRaw({ schemaVersion: 9, pools: {}, selectTier: 'oops', runAutoResets: null });
    expect(typeof store().selectTier).toBe('function');
    expect(() => store().runAutoResets()).not.toThrow();
  });

  it('keeps the API key saved in this browser and counts as the latest edit', () => {
    store().updateAdvisorConfig({ savedApiKey: 'AIza-MINE', rememberApiKeyLocally: true });
    importRaw({ schemaVersion: 9, pools: {}, stateUpdatedAt: '2026-01-01T00:00:00.000Z', advisorConfig: { savedApiKey: '', rememberApiKeyLocally: false } });
    expect(store().advisorConfig).toMatchObject({ savedApiKey: 'AIza-MINE', rememberApiKeyLocally: true });
    expect(Date.now() - Date.parse(store().stateUpdatedAt)).toBeLessThan(5000);
  });
});

describe('saving in the browser', () => {
  it('keeps working when storage is full, and says so once', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onFailed = vi.fn();
    window.addEventListener(SAVE_FAILED_EVENT, onFailed);
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    try {
      store().logQuickAction('google-flow', 100, '+100');
      store().logQuickAction('google-flow', 100, '+100');
      expect(store().pools['google-flow'].used).toBe(200);
      expect(onFailed).toHaveBeenCalledTimes(1);

      setItem.mockRestore();
      store().logQuickAction('google-flow', 100, '+100');
      expect(localStorage.getItem(STORAGE_KEY)).toContain('"used":300');
    } finally {
      window.removeEventListener(SAVE_FAILED_EVENT, onFailed);
    }
  });

  it("takes over another tab's changes instead of overwriting them", async () => {
    const stop = followOtherTabs();
    try {
      store().updatePoolNumeric('google-flow', 100);
      const fromOtherTab = localStorage.getItem(STORAGE_KEY)!.replace('"used":100', '"used":640');
      localStorage.setItem(STORAGE_KEY, fromOtherTab);
      window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY, newValue: fromOtherTab }));
      await vi.waitFor(() => expect(store().pools['google-flow'].used).toBe(640));
    } finally {
      stop();
    }
  });
});

it('undoPoint puts back only what it was asked to remember', () => {
  store().claimMonthlyCloudCredit();
  const { creditTranches } = store();
  const undo = undoPoint('creditTranches');
  store().deleteTranche(creditTranches[0].id);
  store().updatePoolNumeric('google-flow', 50);

  undo();
  expect(store().creditTranches).toEqual(creditTranches);
  expect(store().pools['google-flow'].used).toBe(50);
});
