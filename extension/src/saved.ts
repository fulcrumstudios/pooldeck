import type { ExtensionPoolId, ExtensionPoolObservation } from './parsers';

export const OBS_KEY = 'pooldeck_ext_observations';
export const SUM_KEY = 'pooldeck_web_summary';
export const RESCAN_NONCE_KEY = 'pooldeck_ext_rescan_nonce';
export const SAVE_OBS_MSG = 'POOLDECK_EXT_SAVE_OBSERVATION';

const ALLOWED_POOL_IDS = new Set<string>(['google-flow', 'gemini-app', 'jules', 'notebooklm', 'cloud-credits', 'claude-code', 'openai-codex', 'xai-grok'] satisfies ExtensionPoolId[]);

/** The latest reading of each pool, taken from the pages of its provider. */
export type Observations = Record<string, ExtensionPoolObservation | undefined>;

/** What the PoolDeck tab last reported. */
export interface WebSummary {
  updatedAt?: string;
  tierName?: string;
  agyGemini5h?: number | null;
  agyGeminiWk?: number | null;
  agyCadence?: 'rolling_5h_weekly' | 'weekly_only';
  agyObservedAt?: string | null;
  agyPrimaryResetAt?: string | null;
  agyWeeklyResetAt?: string | null;
  agyPartnerWk?: number | null;
  flowRemaining?: number | null;
  flowLimit?: number | null;
  cloudBalanceUsd?: number | null;
  balanceScore?: number | null;
  coolestPoolName?: string | null;
  unverifiedGapCount?: number;
}

export function readSaved(done: (observations: Observations, summary: WebSummary) => void): void {
  chrome.storage.local.get([OBS_KEY, SUM_KEY], (items) => done((items[OBS_KEY] ?? {}) as Observations, (items[SUM_KEY] ?? {}) as WebSummary));
}

export function isValidObservation(raw: unknown): raw is ExtensionPoolObservation {
  if (!raw || typeof raw !== 'object') return false;
  const o = raw as Record<string, unknown>;
  return typeof o.poolId === 'string' && ALLOWED_POOL_IDS.has(o.poolId) && typeof o.capturedAt === 'string' && Number.isFinite(Date.parse(o.capturedAt));
}

const WINDOW_MS = 5 * 3600_000;
const WEEK_MS = 7 * 24 * 3600_000;
const toMs = (iso?: string | null): number => Date.parse(iso ?? '');

/** Merges one observation into the stored map without letting an older reading replace a newer one. */
export function mergeObservation(observations: Observations, incoming: ExtensionPoolObservation): { observations: Observations; changed: boolean } {
  const prevMs = toMs(observations[incoming.poolId]?.capturedAt);
  const nextMs = toMs(incoming.capturedAt);
  if (Number.isFinite(prevMs) && (!Number.isFinite(nextMs) || nextMs < prevMs)) {
    return { observations, changed: false };
  }
  return { observations: { ...observations, [incoming.poolId]: incoming }, changed: true };
}

function validResetAfter(readMs: number, resetAt: string | null | undefined): number | null {
  const resetMs = toMs(resetAt);
  return Number.isFinite(resetMs) && (!Number.isFinite(readMs) || resetMs > readMs) ? resetMs : null;
}

function windowEndMs(readAt: string | null | undefined, resetAt: string | null | undefined, windowMs = WINDOW_MS): number {
  const readMs = toMs(readAt);
  return validResetAfter(readMs, resetAt) ?? readMs + windowMs;
}

/** A 5-hour percentage as of now. Once its window has ended the quota is back, up to what is left of the week. */
function withRefill(pct: number | null | undefined, weeklyPct: number | null | undefined, readAt: string | null | undefined, resetAt: string | null | undefined, now: number): number | null {
  if (typeof pct !== 'number') return null;
  const windowEnd = windowEndMs(readAt, resetAt);
  return now < windowEnd ? pct : Math.max(pct, Math.min(100, weeklyPct ?? 100));
}

/** Future timestamp when a 5-hour window will raise `pct`, or null if no future refill changes it. */
function nextRefillAt(pct: number | null | undefined, weeklyPct: number | null | undefined, readAt: string | null | undefined, resetAt: string | null | undefined, now: number): number | null {
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct >= Math.min(100, weeklyPct ?? 100)) return null;
  const windowEnd = windowEndMs(readAt, resetAt);
  return Number.isFinite(windowEnd) && windowEnd > now ? windowEnd : null;
}

function agyWeeklyEndMs(summary: WebSummary): number | null {
  const readAt = summary.agyObservedAt ?? summary.updatedAt;
  const readMs = toMs(readAt);
  if (summary.agyCadence === 'weekly_only') {
    const end = windowEndMs(readAt, summary.agyWeeklyResetAt, WEEK_MS);
    return Number.isFinite(end) ? end : null;
  }
  return validResetAfter(readMs, summary.agyWeeklyResetAt);
}

/** Antigravity percentage as of now, honoring exact primary/weekly reset times and `weekly_only` tiers. */
function agyCurrentPct(summary: WebSummary, now: number): number | null {
  const pct = summary.agyGemini5h;
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return null;
  const weeklyEnd = agyWeeklyEndMs(summary);
  if (weeklyEnd !== null && now >= weeklyEnd) return 100;
  if (summary.agyCadence === 'weekly_only') return pct;
  return withRefill(pct, summary.agyGeminiWk, summary.agyObservedAt ?? summary.updatedAt, summary.agyPrimaryResetAt ?? null, now);
}

/** Earliest future timestamp when Antigravity's quota refills and raises the displayed percentage. */
function nextAgyRefillAt(summary: WebSummary, now: number): number | null {
  const current = agyCurrentPct(summary, now);
  if (current === null || current >= 100) return null;
  const times: number[] = [];
  const weeklyEnd = agyWeeklyEndMs(summary);
  if (weeklyEnd !== null && weeklyEnd > now) times.push(weeklyEnd);
  if (summary.agyCadence !== 'weekly_only') {
    const primary = nextRefillAt(summary.agyGemini5h, summary.agyGeminiWk, summary.agyObservedAt ?? summary.updatedAt, summary.agyPrimaryResetAt ?? null, now);
    if (primary !== null) times.push(primary);
  }
  return times.length > 0 ? Math.min(...times) : null;
}

export interface CurrentNumbers {
  agyPct: number | null;
  geminiAppPct: number | null;
  flowCredits: number | null;
  cloudUsd: number | null;
}

/** What the saved numbers mean right now. Where both sources know a number, the later one counts. */
export function currentNumbers(observations: Observations, summary: WebSummary, now: number = Date.now()): CurrentNumbers {
  const { 'gemini-app': gemini, 'google-flow': flow, 'cloud-credits': cloud } = observations;
  const latest = (onPage: number | undefined, readAt: string | undefined, inApp: number | null | undefined): number | null => {
    const appIsLater = typeof inApp === 'number' && toMs(summary.updatedAt) > toMs(readAt);
    return (appIsLater ? inApp : onPage ?? inApp) ?? null;
  };
  return {
    agyPct: agyCurrentPct(summary, now),
    geminiAppPct: withRefill(gemini?.primaryRemainingPct, gemini?.weeklyRemainingPct, gemini?.capturedAt, gemini?.exactPrimaryResetAt, now),
    flowCredits: latest(flow?.remaining, flow?.capturedAt, summary.flowRemaining),
    cloudUsd: latest(cloud?.activePromoUsd, cloud?.capturedAt, summary.cloudBalanceUsd),
  };
}

/** Earliest future timestamp when a saved quota window refills and can change the badge, or null if none. */
export function nextBadgeRefreshAt(observations: Observations, summary: WebSummary, now: number = Date.now()): number | null {
  const gemini = observations['gemini-app'];
  const times = [
    nextAgyRefillAt(summary, now),
    nextRefillAt(gemini?.primaryRemainingPct, gemini?.weeklyRemainingPct, gemini?.capturedAt, gemini?.exactPrimaryResetAt, now),
  ].filter((t): t is number => t !== null);
  return times.length > 0 ? Math.min(...times) : null;
}
