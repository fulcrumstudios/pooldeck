import type { ExtensionPoolId, ExtensionPoolObservation } from '../../extension/src/parsers';
import { PLAN_TIERS } from '../data/plans';
import type { DashboardState } from '../types/dashboard';
import { computeCreditSummary } from './creditLedger';
import { detectUnverifiedDashboardGaps } from './dashboardGaps';
import { analyzePoolBalance } from './loadBalancer';
import { numberIn } from './poolReadings';

export type { ExtensionPoolObservation as ExtensionObservation } from '../../extension/src/parsers';

const ALLOWED_EXT_POOLS = new Set<string>(['google-flow', 'gemini-app', 'jules', 'notebooklm', 'cloud-credits', 'claude-code', 'openai-codex', 'xai-grok'] satisfies ExtensionPoolId[]);
const MAX_CLOCK_SKEW_MS = 5 * 60_000;

export interface ValidatedExtensionTelemetry {
  version: string;
  sentAt: string;
  observations: ExtensionPoolObservation[];
}

const isoTime = (v: unknown): string | undefined => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : undefined);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

/** Keeps only known fields with plausible values. A capture from the future would block every later one, so it is dropped. */
function readObservation(raw: unknown, now: Date): ExtensionPoolObservation | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const capturedAt = isoTime(o.capturedAt);
  if (!ALLOWED_EXT_POOLS.has(String(o.poolId)) || !capturedAt || Date.parse(capturedAt) > now.getTime() + MAX_CLOCK_SKEW_MS) return null;

  const measured = {
    primaryRemainingPct: numberIn(o.primaryRemainingPct, 0, 100),
    weeklyRemainingPct: numberIn(o.weeklyRemainingPct, 0, 100),
    remaining: numberIn(o.remaining, 0, 250_000),
    used: numberIn(o.used, 0, 250_000),
    activePromoUsd: numberIn(o.activePromoUsd, 0, 10_000),
    prepayBalanceUsd: numberIn(o.prepayBalanceUsd, -500, 10_000),
  };
  if (Object.values(measured).every((v) => v === undefined)) return null;
  return {
    poolId: o.poolId as ExtensionPoolId,
    capturedAt,
    surfaceHost: text(o.surfaceHost, 64),
    confidence: o.confidence === 'high' ? 'high' : 'medium',
    ...measured,
    limit: numberIn(o.limit, 1, 250_000),
    secondaryUsed: numberIn(o.secondaryUsed, 0, 60),
    exactPrimaryResetAt: isoTime(o.exactPrimaryResetAt),
    exactWeeklyResetAt: isoTime(o.exactWeeklyResetAt),
    apiBillingMode: o.apiBillingMode === 'prepay_ai_studio' || o.apiBillingMode === 'postpay_gcp' ? o.apiBillingMode : undefined,
    summary: text(o.summary, 140),
  };
}

export function validateExtensionTelemetryMessage(raw: unknown, now: Date = new Date()): ValidatedExtensionTelemetry | null {
  if (!raw || typeof raw !== 'object') return null;
  const msg = raw as Record<string, unknown>;
  if (msg.type !== 'POOLDECK_EXT_TELEMETRY_V1' || !msg.observations || typeof msg.observations !== 'object') return null;
  const observations = Object.values(msg.observations).map((o) => readObservation(o, now));
  return {
    version: text(msg.version, 16) || '2.2.0',
    sentAt: isoTime(msg.sentAt) ?? now.toISOString(),
    observations: observations.filter((o): o is ExtensionPoolObservation => o !== null),
  };
}

export const isExtensionHello = (raw: unknown): boolean =>
  Boolean(raw) && typeof raw === 'object' && (raw as Record<string, unknown>).type === 'POOLDECK_EXT_HELLO_V1';

export function requestExtensionSyncNow(): void {
  window.postMessage({ type: 'POOLDECK_REQUEST_EXT_SYNC' }, window.location.origin);
}

const HOUR_MS = 3600_000;
const WEEK_MS = 7 * 24 * HOUR_MS;

function firstResetAfter(measuredAt: number, ...candidates: number[]): string | null {
  const ms = candidates.find((t) => Number.isFinite(t) && (!Number.isFinite(measuredAt) || t > measuredAt));
  return ms === undefined ? null : new Date(ms).toISOString();
}

/** Sends the numbers the extension's popup and badge show. Nothing in here identifies the user. */
export function broadcastSummaryToExtension(state: DashboardState, now: Date = new Date()): void {
  const vault = computeCreditSummary(state.creditTranches, now);
  const balance = analyzePoolBalance(state, now);
  const agy = state.pools['antigravity'];
  const agyCadence = agy?.cadence === 'weekly_only' ? 'weekly_only' : agy?.cadence === 'rolling_5h_weekly' ? 'rolling_5h_weekly' : undefined;
  const agyObservedAt = agy ? isoTime(agy.quotaObservedAt ?? agy.lastUpdatedAt) ?? null : null;
  const agyMeasuredMs = agyObservedAt ? Date.parse(agyObservedAt) : Number.NaN;
  const agyHours = agy?.rollingWindowHours ?? 5;
  const agyPrimaryResetAt =
    agy && agyCadence === 'rolling_5h_weekly'
      ? firstResetAfter(agyMeasuredMs, Date.parse(agy.exactPrimaryResetAt ?? ''), Date.parse(agy.windowStartedAt ?? '') + agyHours * HOUR_MS)
      : null;
  const agyWeeklyResetAt = agy
    ? firstResetAfter(agyMeasuredMs, Date.parse(agy.exactWeeklyResetAt ?? ''), Date.parse(agy.weeklyAnchorAt ?? '') + WEEK_MS)
    : null;
  const flow = state.pools['google-flow'];
  window.postMessage(
    {
      type: 'POOLDECK_WEB_SUMMARY_V1',
      summary: {
        updatedAt: now.toISOString(),
        tierName: PLAN_TIERS[state.selectedTier].shortName,
        agyGemini5h: agy?.primaryRemainingPct ?? null,
        agyGeminiWk: agy?.weeklyRemainingPct ?? null,
        agyCadence,
        agyObservedAt,
        agyPrimaryResetAt,
        agyWeeklyResetAt,
        agyPartnerWk: state.pools['antigravity-partner']?.weeklyRemainingPct ?? null,
        flowRemaining: flow ? Math.max(0, flow.limit - flow.used) : null,
        flowLimit: flow?.limit ?? null,
        cloudBalanceUsd: vault.activeBalanceUsd,
        balanceScore: balance.balanceScore,
        coolestPoolName: balance.coldPools[0]?.poolName ?? null,
        unverifiedGapCount: detectUnverifiedDashboardGaps(state, now).gaps.length,
      },
    },
    window.location.origin
  );
}
