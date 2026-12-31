/**
 * Pure plan, quota-window, and depletion-flag rules shared by the MCP router, bridge, session brief, and route guard.
 *
 * `live-state.json` only changes when something writes to it, so a pool logged at 0% yesterday still says 0% today.
 * `ageTelemetryState` corrects for that once, where the file is loaded; nothing downstream needs to know about time.
 * The reset rules mirror `src/utils/resetTimers.ts`.
 */
const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
const FIVE_HOURS_MS = 5 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

/** At or below this, a pool counts as hot and a depletion flag on it is still believable. */
const HOT_POOL_PCT = 20;

const ROLLING_POOL_IDS = new Set(['antigravity', 'antigravity-partner', 'openai-codex', 'claude-code', 'xai-grok', 'gemini-app']);
const MONTHLY_POOL_IDS = new Set(['google-flow', 'google-colab']);
const DAILY_POOL_IDS = new Set(['jules', 'notebooklm', 'gemini-cli']);

/** Tier capability specs matching src/data/plans.ts so Node readers never over-report limits (parity is unit-tested). */
export const TIER_CAPABILITY_SPECS = {
  free: {
    id: 'free',
    name: 'Google Account (Free)',
    shortName: 'Free',
    flowMonthlyCredits: 0,
    cloudMonthlyCreditUsd: 0,
    julesDailyTasks: 15,
    notebookLmAudioDailyApprox: 3,
    notebookLmMaxSources: 50,
    notebookLmCinematicVideo: false,
    geminiCliDailyRequests: 1000,
    storageGb: 15,
    colabDefaultCu: 0,
    contextWindowLabel: '32K',
    antigravityCadence: 'weekly_only',
    projectMariner: false,
    projectGenie: false,
  },
  ai_plus: {
    id: 'ai_plus',
    name: 'Google AI Plus',
    shortName: 'AI Plus',
    flowMonthlyCredits: 200,
    cloudMonthlyCreditUsd: 0,
    julesDailyTasks: 15,
    notebookLmAudioDailyApprox: 6,
    notebookLmMaxSources: 100,
    notebookLmCinematicVideo: false,
    geminiCliDailyRequests: 1000,
    storageGb: 400,
    colabDefaultCu: 0,
    contextWindowLabel: '128K',
    antigravityCadence: 'weekly_only',
    projectMariner: false,
    projectGenie: false,
  },
  ai_pro: {
    id: 'ai_pro',
    name: 'Google AI Pro',
    shortName: 'AI Pro',
    flowMonthlyCredits: 1000,
    cloudMonthlyCreditUsd: 10,
    julesDailyTasks: 100,
    notebookLmAudioDailyApprox: 20,
    notebookLmMaxSources: 300,
    notebookLmCinematicVideo: false,
    geminiCliDailyRequests: 1500,
    storageGb: 5120,
    colabDefaultCu: 100,
    contextWindowLabel: '1M',
    antigravityCadence: 'rolling_5h_weekly',
    projectMariner: false,
    projectGenie: false,
  },
  ai_ultra_5x: {
    id: 'ai_ultra_5x',
    name: 'Google AI Ultra (5x)',
    shortName: 'Ultra 5x',
    flowMonthlyCredits: 10000,
    cloudMonthlyCreditUsd: 40,
    julesDailyTasks: 300,
    notebookLmAudioDailyApprox: 100,
    notebookLmMaxSources: 500,
    notebookLmCinematicVideo: true,
    geminiCliDailyRequests: 2000,
    storageGb: 20480,
    colabDefaultCu: 500,
    contextWindowLabel: '1M',
    antigravityCadence: 'rolling_5h_weekly',
    projectMariner: true,
    projectGenie: true,
  },
  ai_ultra_20x: {
    id: 'ai_ultra_20x',
    name: 'Google AI Ultra (20x)',
    shortName: 'Ultra 20x',
    flowMonthlyCredits: 25000,
    cloudMonthlyCreditUsd: 100,
    julesDailyTasks: 300,
    notebookLmAudioDailyApprox: 200,
    notebookLmMaxSources: 600,
    notebookLmCinematicVideo: true,
    geminiCliDailyRequests: 2000,
    storageGb: 30720,
    colabDefaultCu: 2000,
    contextWindowLabel: '1M',
    antigravityCadence: 'rolling_5h_weekly',
    projectMariner: true,
    projectGenie: true,
  },
};

export const VALID_TIER_IDS = Object.keys(TIER_CAPABILITY_SPECS);

export const getTierCapabilitySpec = (tierId) =>
  typeof tierId === 'string' && Object.hasOwn(TIER_CAPABILITY_SPECS, tierId) ? TIER_CAPABILITY_SPECS[tierId] : null;

export function isStateTierConfigured(state) {
  if (!state || typeof state !== 'object') return false;
  if (typeof state.tierConfigured === 'boolean') return state.tierConfigured;
  // Backward compatibility: live-state.json written before `tierConfigured` existed
  const hasPools = Boolean(state.pools && Object.keys(state.pools).length > 0);
  return Boolean((state.updatedAt || hasPools) && getTierCapabilitySpec(state.selectedTier));
}

/** Billing day 29-31 falls on the last day of shorter months. */
const billingDate = (year, monthIndex, billingDay) => {
  const day = Math.max(1, Math.min(31, Math.round(Number(billingDay) || 15)));
  return new Date(year, monthIndex, Math.min(day, new Date(year, monthIndex + 1, 0).getDate()));
};

export function daysUntilBillingDay(billingDay, now = new Date()) {
  let next = billingDate(now.getFullYear(), now.getMonth(), billingDay);
  if (next.getTime() <= now.getTime()) next = billingDate(now.getFullYear(), now.getMonth() + 1, billingDay);
  return Math.max(0, Math.ceil((next.getTime() - now.getTime()) / DAY_MS));
}

function mostRecentBillingMs(billingDay, now) {
  const current = billingDate(now.getFullYear(), now.getMonth(), billingDay).getTime();
  return current <= now.getTime() ? current : billingDate(now.getFullYear(), now.getMonth() - 1, billingDay).getTime();
}

const toMs = (iso) => (typeof iso === 'string' ? Date.parse(iso) : Number.NaN);

/** When the stored quota numbers were measured. Older files lack the stamp; `lastUpdatedAt` is never earlier than it. */
const quotaSampleMs = (pool) => toMs(pool.quotaObservedAt ?? pool.lastUpdatedAt);

function windowElapsed(resetIso, sampleMs, windowMs, nowMs) {
  const exactMs = toMs(resetIso);
  // An exact reset only speaks for readings taken before it.
  if (Number.isFinite(exactMs) && !(exactMs <= sampleMs)) return nowMs >= exactMs;
  return nowMs >= sampleMs + windowMs; // false when the sample time is unknown (NaN)
}

function rollPercentPool(poolId, pool, state, nowMs) {
  const hasPrimary = typeof pool.primaryRemainingPct === 'number';
  if (!hasPrimary && typeof pool.weeklyRemainingPct !== 'number') return pool;
  const sampleMs = quotaSampleMs(pool);
  if (windowElapsed(pool.exactWeeklyResetAt, sampleMs, WEEK_MS, nowMs)) {
    return { ...pool, primaryRemainingPct: 100, weeklyRemainingPct: 100, exactPrimaryResetAt: null, exactWeeklyResetAt: null };
  }
  const weeklyOnly =
    poolId === 'xai-grok' ||
    (poolId.startsWith('antigravity') && getTierCapabilitySpec(state.selectedTier)?.antigravityCadence === 'weekly_only');
  if (hasPrimary && !weeklyOnly && windowElapsed(pool.exactPrimaryResetAt, sampleMs, FIVE_HOURS_MS, nowMs)) {
    const refilled = Math.max(pool.primaryRemainingPct, Math.min(100, pool.weeklyRemainingPct ?? 100));
    return { ...pool, primaryRemainingPct: refilled, exactPrimaryResetAt: null };
  }
  return pool;
}

function rollCountedPool(poolId, pool, state, now) {
  const loggedMs = quotaSampleMs(pool);
  if (!(pool.used > 0) || !Number.isFinite(loggedMs)) return pool;
  let elapsed = false;
  if (MONTHLY_POOL_IDS.has(poolId)) elapsed = loggedMs < mostRecentBillingMs(state.billingDayOfMonth, now);
  else if (poolId === 'jules') elapsed = now.getTime() >= loggedMs + DAY_MS;
  else if (DAILY_POOL_IDS.has(poolId)) elapsed = loggedMs < Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return elapsed ? { ...pool, used: 0 } : pool;
}

/**
 * A depletion flag lapses once its quota window has rolled over: the billing day for Flow/Colab and 24h for daily pools.
 * 5h/weekly pools need evidence, because a flag does not say which window ran out: after 5h, a healthy reading or real
 * usage from after the flag; otherwise 7 days. Billing states such as a 402 prepay gate only end with an explicit clear.
 */
export function isFlagActive(poolId, flag, pool, state, now = new Date()) {
  if (!flag?.depleted) return false;
  const flaggedMs = toMs(flag.flaggedAt);
  if (!Number.isFinite(flaggedMs)) return true;
  const nowMs = now.getTime();
  if (MONTHLY_POOL_IDS.has(poolId)) return flaggedMs >= mostRecentBillingMs(state.billingDayOfMonth, now);
  if (DAILY_POOL_IDS.has(poolId)) return nowMs < flaggedMs + DAY_MS;
  if (!ROLLING_POOL_IDS.has(poolId)) return true;
  if (nowMs >= flaggedMs + WEEK_MS) return false;
  if (!pool || nowMs < flaggedMs + FIVE_HOURS_MS) return true;

  const headroom = Math.min(pool.primaryRemainingPct ?? 100, pool.weeklyRemainingPct ?? 100);
  const measuredHealthy = toMs(pool.quotaObservedAt) > flaggedMs && headroom > HOT_POOL_PCT;
  const usedSince = pool.observedApiActivityUsd5h > 0 && toMs(pool.lastVerifiedAt) >= flaggedMs + FIVE_HOURS_MS;
  return !(measuredHealthy || usedSince);
}

/** Returns `state` as it stands now: elapsed quota windows are refilled and lapsed depletion flags are dropped. */
export function ageTelemetryState(state, now = new Date()) {
  const pools = {};
  for (const [id, pool] of Object.entries(state.pools ?? {})) {
    if (!pool || typeof pool !== 'object') continue;
    pools[id] = ROLLING_POOL_IDS.has(id) ? rollPercentPool(id, pool, state, now.getTime()) : rollCountedPool(id, pool, state, now);
  }
  const poolFlags = Object.fromEntries(
    Object.entries(state.poolFlags ?? {}).filter(([id, flag]) => isFlagActive(id, flag, pools[id], state, now))
  );
  return { ...state, pools, poolFlags };
}

/** Monthly Google Flow credits in an aged `state` (limit 0 for unknown plans and tiers without Flow). */
export function getFlowCredits(state) {
  const pool = state?.pools?.['google-flow'];
  const tierLimit = isStateTierConfigured(state) ? getTierCapabilitySpec(state.selectedTier)?.flowMonthlyCredits ?? 0 : 0;
  const limit = pool?.limit > 0 ? pool.limit : tierLimit;
  return {
    limit,
    remaining: Math.max(0, Math.round(limit - (pool?.used > 0 ? pool.used : 0))),
    flagged: Boolean(state?.poolFlags?.['google-flow']?.depleted),
  };
}
