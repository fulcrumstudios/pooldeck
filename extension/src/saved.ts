import type { ExtensionPoolObservation } from './parsers';

export const OBS_KEY = 'pooldeck_ext_observations';
export const SUM_KEY = 'pooldeck_web_summary';

/** The latest reading of each pool, taken from the pages of its provider. */
export type Observations = Record<string, ExtensionPoolObservation | undefined>;

/** What the PoolDeck tab last reported. */
export interface WebSummary {
  updatedAt?: string;
  tierName?: string;
  agyGemini5h?: number | null;
  agyGeminiWk?: number | null;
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

const WINDOW_MS = 5 * 3600_000;
const toMs = (iso?: string | null): number => Date.parse(iso ?? '');

function windowEndMs(readAt: string | undefined, resetAt: string | null | undefined): number {
  const readMs = toMs(readAt);
  const resetMs = toMs(resetAt);
  return resetMs > readMs ? resetMs : readMs + WINDOW_MS;
}

/** A 5-hour percentage as of now. Once its window has ended the quota is back, up to what is left of the week. */
function withRefill(pct: number | null | undefined, weeklyPct: number | null | undefined, readAt: string | undefined, resetAt: string | null | undefined, now: number): number | null {
  if (typeof pct !== 'number') return null;
  const windowEnd = windowEndMs(readAt, resetAt);
  return now < windowEnd ? pct : Math.max(pct, weeklyPct ?? 100);
}

/** Future timestamp when a 5-hour window will raise `pct`, or null if no future refill changes it. */
function nextRefillAt(pct: number | null | undefined, weeklyPct: number | null | undefined, readAt: string | undefined, resetAt: string | null | undefined, now: number): number | null {
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct >= (weeklyPct ?? 100)) return null;
  const windowEnd = windowEndMs(readAt, resetAt);
  return Number.isFinite(windowEnd) && windowEnd > now ? windowEnd : null;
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
    agyPct: withRefill(summary.agyGemini5h, summary.agyGeminiWk, summary.updatedAt, null, now),
    geminiAppPct: withRefill(gemini?.primaryRemainingPct, gemini?.weeklyRemainingPct, gemini?.capturedAt, gemini?.exactPrimaryResetAt, now),
    flowCredits: latest(flow?.remaining, flow?.capturedAt, summary.flowRemaining),
    cloudUsd: latest(cloud?.activePromoUsd, cloud?.capturedAt, summary.cloudBalanceUsd),
  };
}

/** Earliest future timestamp when a saved 5-hour quota window refills and can change the badge, or null if none. */
export function nextBadgeRefreshAt(observations: Observations, summary: WebSummary, now: number = Date.now()): number | null {
  const gemini = observations['gemini-app'];
  const times = [
    nextRefillAt(summary.agyGemini5h, summary.agyGeminiWk, summary.updatedAt, null, now),
    nextRefillAt(gemini?.primaryRemainingPct, gemini?.weeklyRemainingPct, gemini?.capturedAt, gemini?.exactPrimaryResetAt, now),
  ].filter((t): t is number => t !== null);
  return times.length > 0 ? Math.min(...times) : null;
}
