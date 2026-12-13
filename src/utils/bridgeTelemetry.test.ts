import { beforeEach, describe, expect, it } from 'vitest';
import { useDashboardStore } from '../store/useDashboardStore';
import type { PoolDepletionFlag } from '../types/dashboard';
import { isFlagClearedLocally, mergePoolFlagsForBridgePush, type LocalBridgeTelemetryState } from './bridgeTelemetry';

const flag = (flaggedAt: string, note = '402 depleted'): PoolDepletionFlag => ({
  depleted: true,
  note,
  flaggedAt,
  source: 'mcp_agent',
});

function remoteState(poolFlags: Record<string, PoolDepletionFlag>): LocalBridgeTelemetryState {
  return { schemaVersion: 2, updatedAt: null, selectedTier: 'ai_pro', billingDayOfMonth: 15, pools: {}, poolFlags };
}

describe('pool flag clearing across web UI and local bridge', () => {
  beforeEach(() => useDashboardStore.getState().resetAllData());

  it('isFlagClearedLocally only suppresses flags raised before the local clear', () => {
    expect(isFlagClearedLocally(flag('2026-12-11T10:00:00Z'), '2026-12-11T11:00:00Z')).toBe(true);
    expect(isFlagClearedLocally(flag('2026-12-11T12:00:00Z'), '2026-12-11T11:00:00Z')).toBe(false);
    expect(isFlagClearedLocally(flag('2026-12-11T12:00:00Z'), undefined)).toBe(false);
  });

  it('pushes null for locally-cleared flags but keeps newer agent flags', () => {
    const merged = mergePoolFlagsForBridgePush(
      { jules: flag('2026-12-11T09:00:00Z', 'local') },
      {
        'cloud-credits': flag('2026-12-11T10:00:00Z'),
        'google-flow': flag('2026-12-11T12:00:00Z'),
        jules: flag('2026-12-11T10:00:00Z', 'remote newer'),
      },
      { 'cloud-credits': '2026-12-11T11:00:00Z', 'google-flow': '2026-12-11T11:00:00Z' }
    );
    expect(merged['cloud-credits']).toBeNull();
    expect(merged['google-flow']?.flaggedAt).toBe('2026-12-11T12:00:00Z');
    expect(merged.jules?.note).toBe('remote newer');
  });

  it('a UI clear survives the next bridge pull, while a newer agent flag still lands', () => {
    const store = useDashboardStore.getState();
    store.setPoolDepletionFlag('cloud-credits', flag('2026-12-11T10:00:00Z'));
    store.setPoolDepletionFlag('cloud-credits', null);

    const state = useDashboardStore.getState();
    expect(state.poolFlags?.['cloud-credits']).toBeUndefined();
    expect(state.clearedPoolFlags?.['cloud-credits']).toBeTruthy();

    // Stale remote copy of the flag the user just cleared: must NOT come back
    state.applyBridgeTelemetryMerge(remoteState({ 'cloud-credits': flag('2026-12-11T10:00:00Z') }));
    expect(useDashboardStore.getState().poolFlags?.['cloud-credits']).toBeUndefined();

    // A genuinely new agent flag raised after the clear is still honored
    const future = new Date(Date.now() + 60_000).toISOString();
    useDashboardStore.getState().applyBridgeTelemetryMerge(remoteState({ 'cloud-credits': flag(future) }));
    expect(useDashboardStore.getState().poolFlags?.['cloud-credits']?.flaggedAt).toBe(future);
  });

  it('re-flagging a pool removes its tombstone', () => {
    const store = useDashboardStore.getState();
    store.setPoolDepletionFlag('jules', null);
    expect(useDashboardStore.getState().clearedPoolFlags?.jules).toBeTruthy();
    useDashboardStore.getState().setPoolDepletionFlag('jules', flag(new Date().toISOString()));
    expect(useDashboardStore.getState().clearedPoolFlags?.jules).toBeUndefined();
  });
});
