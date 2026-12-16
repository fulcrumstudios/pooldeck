import type { PoolState } from '../types/dashboard';

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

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

export function computeMostRecentDailyUtcAnchor(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
}

function parseFutureDate(iso?: string | null, nowMs?: number): Date | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  if (nowMs !== undefined && ts <= nowMs) return null;
  return new Date(ts);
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
  if (pool.cadence === 'rolling_5h_weekly' || pool.cadence === 'weekly_only') {
    const exactPrimary = parseFutureDate(pool.exactPrimaryResetAt, nowMs);
    const exactWeekly = parseFutureDate(pool.exactWeeklyResetAt, nowMs);
    const hours = pool.rollingWindowHours ?? 5;
    const derivedPrimary = pool.cadence === 'rolling_5h_weekly' && pool.windowStartedAt
      ? new Date(Date.parse(pool.windowStartedAt) + hours * HOUR_MS)
      : null;
    const primaryResetAt = exactPrimary ?? (derivedPrimary && derivedPrimary.getTime() > nowMs ? derivedPrimary : null);
    const derivedWeekly = pool.weeklyAnchorAt ? new Date(Date.parse(pool.weeklyAnchorAt) + WEEK_MS) : null;
    const secondaryResetAt = exactWeekly ?? (derivedWeekly && derivedWeekly.getTime() > nowMs ? derivedWeekly : null);

    if (pool.cadence === 'weekly_only') {
      return { primaryResetAt: secondaryResetAt, secondaryResetAt: null, primaryLabel: 'Weekly reset', secondaryLabel: null, isIdleWindow: !secondaryResetAt };
    }
    return {
      primaryResetAt,
      secondaryResetAt,
      primaryLabel: primaryResetAt ? `${hours}h window` : `${hours}h window idle`,
      secondaryLabel: secondaryResetAt ? 'Weekly' : null,
      isIdleWindow: !primaryResetAt,
    };
  }

  if (pool.cadence === 'monthly_billing') {
    return { primaryResetAt: computeNextBillingReset(billingDayOfMonth, now), secondaryResetAt: null, primaryLabel: 'Monthly reset', secondaryLabel: null, isIdleWindow: false };
  }
  if (pool.cadence === 'daily_utc') {
    if (pool.id === 'jules' && pool.windowStartedAt) {
      const end = new Date(Date.parse(pool.windowStartedAt) + DAY_MS);
      if (end.getTime() > nowMs) return { primaryResetAt: end, secondaryResetAt: null, primaryLabel: 'Rolling 24h', secondaryLabel: null, isIdleWindow: false };
    }
    return { primaryResetAt: computeNextDailyUtcReset(now), secondaryResetAt: null, primaryLabel: 'Daily UTC reset', secondaryLabel: null, isIdleWindow: false };
  }
  if (pool.cadence === 'credit_tranches_12m') {
    return { primaryResetAt: computeNextBillingReset(billingDayOfMonth, now), secondaryResetAt: null, primaryLabel: 'Next grant', secondaryLabel: '12-mo FIFO', isIdleWindow: false };
  }
  return { primaryResetAt: null, secondaryResetAt: null, primaryLabel: 'No reset', secondaryLabel: null, isIdleWindow: true };
}

export interface AutoResetResult {
  changed: boolean;
  pools: Record<string, PoolState>;
  resetEvents: Array<{ poolId: string; poolName: string; reason: string }>;
}

export function evaluatePoolAutoResets(pools: Record<string, PoolState>, billingDayOfMonth: number, now: Date = new Date()): AutoResetResult {
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const recentBillingMs = computeMostRecentBillingAnchor(billingDayOfMonth, now).getTime();
  const recentUtcMs = computeMostRecentDailyUtcAnchor(now).getTime();
  let changed = false;
  const nextPools: Record<string, PoolState> = {};
  const resetEvents: AutoResetResult['resetEvents'] = [];

  for (const [id, pool] of Object.entries(pools)) {
    let next = pool;

    if (pool.cadence === 'rolling_5h_weekly' || pool.cadence === 'weekly_only') {
      const exactWkMs = pool.exactWeeklyResetAt ? Date.parse(pool.exactWeeklyResetAt) : Number.NaN;
      const anchorWkMs = pool.weeklyAnchorAt ? Date.parse(pool.weeklyAnchorAt) + WEEK_MS : Number.NaN;
      const wkExpired = (Number.isFinite(exactWkMs) && nowMs >= exactWkMs) || (!Number.isFinite(exactWkMs) && Number.isFinite(anchorWkMs) && nowMs >= anchorWkMs);
      if (wkExpired && (pool.weeklyRemainingPct < 100 || pool.primaryRemainingPct < 100 || pool.exactWeeklyResetAt)) {
        next = { ...next, primaryRemainingPct: 100, weeklyRemainingPct: 100, windowStartedAt: null, weeklyAnchorAt: nowIso, exactPrimaryResetAt: null, exactWeeklyResetAt: null, lastResetAt: nowIso, lastUpdatedAt: nowIso };
        changed = true;
        resetEvents.push({ poolId: id, poolName: pool.shortName, reason: 'Weekly ceiling reset to 100%' });
      } else if (pool.cadence === 'rolling_5h_weekly') {
        const hrs = pool.rollingWindowHours ?? 5;
        const exact5hMs = pool.exactPrimaryResetAt ? Date.parse(pool.exactPrimaryResetAt) : Number.NaN;
        const start5hMs = pool.windowStartedAt ? Date.parse(pool.windowStartedAt) + hrs * HOUR_MS : Number.NaN;
        const pExpired = (Number.isFinite(exact5hMs) && nowMs >= exact5hMs) || (!Number.isFinite(exact5hMs) && Number.isFinite(start5hMs) && nowMs >= start5hMs);
        if (pExpired) {
          const refilled = Math.min(100, next.weeklyRemainingPct);
          next = { ...next, primaryRemainingPct: refilled, windowStartedAt: null, exactPrimaryResetAt: null, lastResetAt: nowIso, lastUpdatedAt: nowIso };
          changed = true;
          resetEvents.push({ poolId: id, poolName: pool.shortName, reason: `${hrs}h window refilled to ${refilled}%` });
        }
      }
    } else if (pool.cadence === 'monthly_billing') {
      const lastMs = Date.parse(pool.lastResetAt || '') || 0;
      if (lastMs < recentBillingMs && pool.used > 0) {
        next = { ...next, used: 0, lastResetAt: nowIso, lastUpdatedAt: nowIso };
        changed = true;
        resetEvents.push({ poolId: id, poolName: pool.shortName, reason: 'Monthly billing reset' });
      }
    } else if (pool.cadence === 'daily_utc') {
      const winEnd = pool.id === 'jules' && pool.windowStartedAt ? Date.parse(pool.windowStartedAt) + DAY_MS : Number.NaN;
      const expired = Number.isFinite(winEnd) ? nowMs >= winEnd : (Date.parse(pool.lastResetAt || '') || 0) < recentUtcMs;
      if (expired && (pool.used > 0 || pool.windowStartedAt)) {
        next = { ...next, used: 0, secondaryUsed: pool.secondaryUsed !== undefined ? 0 : undefined, windowStartedAt: null, lastResetAt: nowIso, lastUpdatedAt: nowIso };
        changed = true;
        resetEvents.push({ poolId: id, poolName: pool.shortName, reason: 'Daily quota reset' });
      }
    }

    nextPools[id] = next;
  }

  return { changed, pools: changed ? nextPools : pools, resetEvents };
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

export function formatRelativeTime(iso?: string | null, now: Date = new Date()): string {
  if (!iso) return 'Never';
  const diffMin = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000));
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const hr = Math.round(diffMin / 60);
  return hr < 48 ? `${hr}h ago` : `${Math.round(hr / 24)}d ago`;
}
