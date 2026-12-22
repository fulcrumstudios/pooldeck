import { subscriptionOf } from '../data/plans';
import type { DashboardState, PoolState, PoolVerifiedSource } from '../types/dashboard';

/** Readings this close together count as the same one, because sources round and store times slightly differently. */
const SAME_READING_MS = 1500;

export const clampPct = (v: number): number => Math.max(0, Math.min(100, Math.round(v)));

/** The value to at most two decimals if it is a number in this range, otherwise nothing. */
export const numberIn = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === 'number' && v >= min && v <= max ? Math.round(v * 100) / 100 : undefined;

/** Quota numbers reported by one source. Fields left out keep the pool's current value. */
export type PoolReading = Partial<
  Pick<PoolState, 'primaryRemainingPct' | 'weeklyRemainingPct' | 'used' | 'secondaryUsed' | 'limit' | 'exactPrimaryResetAt' | 'exactWeeklyResetAt' | 'freshnessState'>
>;

const usable = (v: number | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/** A used 5-hour window with no known end is assumed to have started when it was measured. */
function windowStartAfter(pool: PoolState, observedAt: string): string | null {
  if (pool.primaryRemainingPct >= 100) return null;
  const observedMs = Date.parse(observedAt);
  const startedMs = Date.parse(pool.windowStartedAt ?? '');
  if (startedMs + (pool.rollingWindowHours ?? 5) * 3600_000 > observedMs) return pool.windowStartedAt;
  return Date.parse(pool.exactPrimaryResetAt ?? '') > observedMs ? null : observedAt;
}

/** Puts a source's measurement on a pool. `observedAt` is when it was measured, which can be well before now. */
export function applyReading(pool: PoolState, reading: PoolReading, observedAt: string, source: PoolVerifiedSource): PoolState {
  const next: PoolState = {
    ...pool,
    primaryRemainingPct: usable(reading.primaryRemainingPct) ? clampPct(reading.primaryRemainingPct) : pool.primaryRemainingPct,
    weeklyRemainingPct: usable(reading.weeklyRemainingPct) ? clampPct(reading.weeklyRemainingPct) : pool.weeklyRemainingPct,
    used: usable(reading.used) ? Math.max(0, reading.used) : pool.used,
    secondaryUsed: usable(reading.secondaryUsed) ? Math.max(0, reading.secondaryUsed) : pool.secondaryUsed,
    limit: usable(reading.limit) && reading.limit > 0 ? reading.limit : pool.limit,
    exactPrimaryResetAt: reading.exactPrimaryResetAt === undefined ? pool.exactPrimaryResetAt : reading.exactPrimaryResetAt,
    exactWeeklyResetAt: reading.exactWeeklyResetAt === undefined ? pool.exactWeeklyResetAt : reading.exactWeeklyResetAt,
    freshnessState: reading.freshnessState,
    verifiedSource: source,
    lastVerifiedAt: observedAt,
    lastUpdatedAt: observedAt,
    quotaObservedAt: observedAt,
  };
  if (next.cadence === 'rolling_5h_weekly') next.windowStartedAt = windowStartAfter(next, observedAt);
  return next;
}

/** Puts numbers the user entered on a pool: true as of now, and no longer confirmed by any source. */
export function applyManualEdit(pool: PoolState, edit: Partial<PoolState>, now: Date): PoolState {
  const nowIso = now.toISOString();
  const next: PoolState = { ...pool, ...edit, verifiedSource: null, freshnessState: undefined, lastUpdatedAt: nowIso, quotaObservedAt: nowIso };
  if (next.cadence === 'rolling_5h_weekly') next.windowStartedAt = windowStartAfter(next, nowIso);
  return next;
}

/** True when a reading from `observedAt` knows more than the pool already does. */
export function isNewerReading(pool: PoolState, observedAt: string): boolean {
  if (!pool.quotaObservedAt) return true;
  return Date.parse(observedAt) > Date.parse(pool.quotaObservedAt) + SAME_READING_MS;
}

/** What measuring a pool changes, as opposed to what its plan or the user's settings say about it. */
const MEASURED_FIELDS = [
  'primaryRemainingPct', 'weeklyRemainingPct', 'used', 'secondaryUsed', 'storageBreakdownGb',
  'windowStartedAt', 'weeklyAnchorAt', 'exactPrimaryResetAt', 'exactWeeklyResetAt', 'lastResetAt',
  'lastUpdatedAt', 'quotaObservedAt', 'verifiedSource', 'lastVerifiedAt', 'freshnessState',
] as const satisfies ReadonlyArray<keyof PoolState>;

type PlanPools = Pick<DashboardState, 'pools' | 'selectedTier' | 'externalSubscriptions'>;

/** For each of `mine`, takes over the numbers another device measured later. Everything else about the pool stays. */
export function withLaterReadings(mine: PlanPools, theirs: PlanPools): Record<string, PoolState> {
  const samePlan = mine.selectedTier === theirs.selectedTier;
  return Object.fromEntries(
    Object.entries(mine.pools).map(([id, pool]): [string, PoolState] => {
      const other = theirs.pools[id];
      const subscription = subscriptionOf(id);
      const isSwitchedOff = subscription !== undefined && !mine.externalSubscriptions[subscription];
      if (isSwitchedOff || !other?.quotaObservedAt || !isNewerReading(pool, other.quotaObservedAt)) return [id, pool];
      const limit = samePlan && pool.customLimitOverride === undefined ? other.limit : pool.limit;
      return [id, { ...pool, ...Object.fromEntries(MEASURED_FIELDS.map((key) => [key, other[key]])), limit }];
    })
  );
}
