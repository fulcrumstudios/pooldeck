import type { PoolState } from '../types/dashboard';

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

/** Parses a saved time. Missing or damaged ones become NaN, which every comparison below treats as "unknown". */
const toMs = (iso?: string | null): number => (iso ? Date.parse(iso) : Number.NaN);

const clampDay = (year: number, monthIndex: number, billingDay: number): Date =>
  new Date(year, monthIndex, Math.min(billingDay, new Date(year, monthIndex + 1, 0).getDate()), 0, 0, 0, 0);

export function computeNextBillingReset(billingDay: number, now: Date = new Date()): Date {
  const safeDay = Math.max(1, Math.min(31, Math.round(billingDay || 15)));
  const cur = clampDay(now.getFullYear(), now.getMonth(), safeDay);
  return cur.getTime() > now.getTime() ? cur : clampDay(now.getFullYear(), now.getMonth() + 1, safeDay);
}

export function computeMostRecentBillingAnchor(billingDay: number, now: Date = new Date()): Date {
  const safeDay = Math.max(1, Math.min(31, Math.round(billingDay || 15)));
  const cur = clampDay(now.getFullYear(), now.getMonth(), safeDay);
  return cur.getTime() <= now.getTime() ? cur : clampDay(now.getFullYear(), now.getMonth() - 1, safeDay);
}

export function computeNextDailyUtcReset(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0));
}

export interface PoolResetInfo {
  primaryResetAt: Date | null;
  secondaryResetAt: Date | null;
  primaryLabel: string;
  secondaryLabel: string | null;
  isIdleWindow: boolean;
}

export function getPoolResetInfo(pool: PoolState, billingDayOfMonth: number, now: Date = new Date()): PoolResetInfo {
  const nowMs = now.getTime();
  const firstUpcoming = (...times: number[]): Date | null => {
    const ms = times.find((t) => t > nowMs);
    return ms === undefined ? null : new Date(ms);
  };

  if (pool.cadence === 'rolling_5h_weekly' || pool.cadence === 'weekly_only') {
    const isVerifiedIdleWeekly =
      Boolean(pool.verifiedSource) && !pool.exactWeeklyResetAt && pool.weeklyRemainingPct >= 100;
    const weeklyResetAt = isVerifiedIdleWeekly
      ? null
      : firstUpcoming(toMs(pool.exactWeeklyResetAt), toMs(pool.weeklyAnchorAt) + WEEK_MS);
    if (pool.cadence === 'weekly_only') {
      return { primaryResetAt: weeklyResetAt, secondaryResetAt: null, primaryLabel: 'Weekly reset', secondaryLabel: null, isIdleWindow: !weeklyResetAt };
    }
    const hours = pool.rollingWindowHours ?? 5;
    const primaryResetAt = firstUpcoming(toMs(pool.exactPrimaryResetAt), toMs(pool.windowStartedAt) + hours * HOUR_MS);
    return {
      primaryResetAt,
      secondaryResetAt: weeklyResetAt,
      primaryLabel: primaryResetAt ? `${hours}h window` : `${hours}h window idle`,
      secondaryLabel: weeklyResetAt ? 'Weekly' : null,
      isIdleWindow: !primaryResetAt,
    };
  }

  if (pool.cadence === 'monthly_billing') {
    return { primaryResetAt: computeNextBillingReset(billingDayOfMonth, now), secondaryResetAt: null, primaryLabel: 'Monthly reset', secondaryLabel: null, isIdleWindow: false };
  }
  if (pool.cadence === 'daily_utc') {
    const rollingEnd = pool.id === 'jules' ? firstUpcoming(toMs(pool.windowStartedAt) + DAY_MS) : null;
    return rollingEnd
      ? { primaryResetAt: rollingEnd, secondaryResetAt: null, primaryLabel: 'Rolling 24h', secondaryLabel: null, isIdleWindow: false }
      : { primaryResetAt: computeNextDailyUtcReset(now), secondaryResetAt: null, primaryLabel: 'Daily UTC reset', secondaryLabel: null, isIdleWindow: false };
  }
  if (pool.cadence === 'credit_tranches_12m') {
    return { primaryResetAt: computeNextBillingReset(billingDayOfMonth, now), secondaryResetAt: null, primaryLabel: 'Next grant', secondaryLabel: '12-mo FIFO', isIdleWindow: false };
  }
  return { primaryResetAt: null, secondaryResetAt: null, primaryLabel: 'No reset', secondaryLabel: null, isIdleWindow: true };
}

/** When the pool's numbers were measured. Pools saved before that was recorded fall back to their last update. */
const measuredMs = (pool: PoolState): number => toMs(pool.quotaObservedAt ?? pool.lastUpdatedAt) || 0;

/**
 * End of the quota window the current numbers belong to. A reset time from before they were measured describes an older
 * window, so it is skipped; when no usable one is left, the numbers hold for one full window.
 */
const windowEndMs = (measuredAt: number, windowMs: number, ...resetTimes: number[]): number =>
  resetTimes.find((ms) => ms > measuredAt) ?? measuredAt + windowMs;

/** `reason` is set only when quota actually came back; tidying up an elapsed idle window stays silent. */
interface PoolReset {
  pool: PoolState;
  reason?: string;
}

function resetPercentPool(pool: PoolState, now: Date): PoolReset {
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const measuredAt = measuredMs(pool);

  const weeklyEnd = windowEndMs(measuredAt, WEEK_MS, toMs(pool.exactWeeklyResetAt), toMs(pool.weeklyAnchorAt) + WEEK_MS);
  if (nowMs >= weeklyEnd) {
    const currentWeekStart = weeklyEnd + Math.floor((nowMs - weeklyEnd) / WEEK_MS) * WEEK_MS;
    const wasUsed = pool.primaryRemainingPct < 100 || pool.weeklyRemainingPct < 100;
    return {
      pool: {
        ...pool,
        primaryRemainingPct: 100,
        weeklyRemainingPct: 100,
        windowStartedAt: null,
        exactPrimaryResetAt: null,
        exactWeeklyResetAt: null,
        weeklyAnchorAt: new Date(currentWeekStart).toISOString(),
        lastResetAt: nowIso,
        lastUpdatedAt: nowIso,
        ...(wasUsed && pool.verifiedSource ? { freshnessState: 'reset_expected' as const } : {}),
      },
      reason: wasUsed ? 'Weekly ceiling reset to 100%' : undefined,
    };
  }
  if (pool.cadence !== 'rolling_5h_weekly') return { pool };

  const hours = pool.rollingWindowHours ?? 5;
  const windowEnd = windowEndMs(measuredAt, hours * HOUR_MS, toMs(pool.exactPrimaryResetAt), toMs(pool.windowStartedAt) + hours * HOUR_MS);
  if (nowMs < windowEnd) return { pool };
  const refilled = Math.max(pool.primaryRemainingPct, Math.min(100, pool.weeklyRemainingPct));
  const cameBack = refilled > pool.primaryRemainingPct;
  if (!cameBack && !pool.windowStartedAt && !pool.exactPrimaryResetAt) return { pool };
  return {
    pool: {
      ...pool,
      primaryRemainingPct: refilled,
      windowStartedAt: null,
      exactPrimaryResetAt: null,
      lastResetAt: nowIso,
      lastUpdatedAt: nowIso,
      ...(cameBack && pool.verifiedSource ? { freshnessState: 'reset_expected' as const } : {}),
    },
    reason: cameBack ? `${hours}h window refilled to ${refilled}%` : undefined,
  };
}

function resetCountedPool(pool: PoolState, billingDayOfMonth: number, now: Date): PoolReset {
  const measuredAt = measuredMs(pool);
  const monthly = pool.cadence === 'monthly_billing';
  const rollingEnd = pool.id === 'jules' ? toMs(pool.windowStartedAt) + DAY_MS : Number.NaN;
  const elapsed = monthly
    ? measuredAt < computeMostRecentBillingAnchor(billingDayOfMonth, now).getTime()
    : now.getTime() >= (rollingEnd > measuredAt ? rollingEnd : computeNextDailyUtcReset(new Date(measuredAt)).getTime());

  const wasUsed = pool.used > 0 || (!monthly && (pool.secondaryUsed ?? 0) > 0);
  if (!elapsed || (!wasUsed && !pool.windowStartedAt)) return { pool };
  const nowIso = now.toISOString();
  return {
    pool: {
      ...pool,
      used: 0,
      ...(pool.secondaryUsed === undefined ? {} : { secondaryUsed: 0 }),
      windowStartedAt: null,
      lastResetAt: nowIso,
      lastUpdatedAt: nowIso,
    },
    reason: wasUsed ? (monthly ? 'Monthly billing reset' : 'Daily quota reset') : undefined,
  };
}

export interface AutoResetResult {
  changed: boolean;
  pools: Record<string, PoolState>;
  resetEvents: Array<{ poolId: string; poolName: string; reason: string }>;
}

/** Refills every pool whose quota window has ended since its numbers were measured. */
export function evaluatePoolAutoResets(pools: Record<string, PoolState>, billingDayOfMonth: number, now: Date = new Date()): AutoResetResult {
  const changedPools: Record<string, PoolState> = {};
  const resetEvents: AutoResetResult['resetEvents'] = [];

  for (const [id, pool] of Object.entries(pools)) {
    const isPercent = pool.cadence === 'rolling_5h_weekly' || pool.cadence === 'weekly_only';
    if (!isPercent && pool.cadence !== 'monthly_billing' && pool.cadence !== 'daily_utc') continue;
    const { pool: next, reason } = isPercent ? resetPercentPool(pool, now) : resetCountedPool(pool, billingDayOfMonth, now);
    if (next !== pool) changedPools[id] = next;
    if (reason) resetEvents.push({ poolId: id, poolName: pool.shortName, reason });
  }

  const changed = Object.keys(changedPools).length > 0;
  return { changed, pools: changed ? { ...pools, ...changedPools } : pools, resetEvents };
}

export function formatCountdown(ms: number, compact = false): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'Ready';
  const totalSec = Math.floor(ms / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (d > 0) return compact ? `${d}d ${h}h` : `${d}d ${h}h ${m}m`;
  if (compact) return h > 0 ? `${h}h ${m}m` : `${m}m`;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

export function formatGb(gb: number): string {
  if (!Number.isFinite(gb) || gb < 0) return '0 GB';
  if (gb >= 1024) {
    const tb = gb / 1024;
    return tb >= 10 ? `${tb.toFixed(1)} TB` : `${tb.toFixed(2)} TB`;
  }
  return `${Math.round(gb)} GB`;
}
