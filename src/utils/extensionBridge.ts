import { PLAN_TIERS } from '../data/plans';
import type { DashboardState } from '../types/dashboard';
import { computeCreditSummary } from './creditLedger';

const ALLOWED_EXT_POOLS = new Set(['google-flow', 'gemini-app', 'jules', 'notebooklm', 'cloud-credits', 'claude-code', 'openai-codex']);

export interface ExtensionObservation {
  poolId: string;
  capturedAt: string;
  surfaceHost: string;
  confidence: 'high' | 'medium' | 'low';
  primaryRemainingPct?: number;
  weeklyRemainingPct?: number;
  exactPrimaryResetAt?: string | null;
  exactWeeklyResetAt?: string | null;
  remaining?: number;
  used?: number;
  limit?: number;
  activePromoUsd?: number;
  prepayBalanceUsd?: number | null;
  apiBillingMode?: 'prepay_ai_studio' | 'postpay_gcp';
  summary: string;
}

export interface ValidatedExtensionTelemetry {
  version: string;
  sentAt: string;
  observations: ExtensionObservation[];
}

export function validateExtensionTelemetryMessage(raw: unknown): ValidatedExtensionTelemetry | null {
  if (!raw || typeof raw !== 'object') return null;
  const msg = raw as Record<string, unknown>;
  if (msg.type !== 'POOLDECK_EXT_TELEMETRY_V1') return null;
  const rawObs = msg.observations;
  const entries = Array.isArray(rawObs)
    ? rawObs
    : rawObs && typeof rawObs === 'object'
      ? Object.values(rawObs as Record<string, unknown>)
      : null;
  if (!entries) return null;

  const observations = entries.filter(
    (o): o is ExtensionObservation =>
      Boolean(o && typeof o === 'object' && ALLOWED_EXT_POOLS.has(String((o as ExtensionObservation).poolId)))
  );
  return { version: String(msg.version ?? '2.2.0'), sentAt: String(msg.sentAt ?? new Date().toISOString()), observations };
}

export function requestExtensionSyncNow(): void {
  window.postMessage({ type: 'POOLDECK_REQUEST_EXT_SYNC' }, window.location.origin);
}

export function broadcastSummaryToExtension(state: DashboardState, now: Date = new Date()): void {
  const vault = computeCreditSummary(state.creditTranches, now);
  window.postMessage(
    {
      type: 'POOLDECK_WEB_SUMMARY_V1',
      summary: {
        updatedAt: now.toISOString(),
        tierName: PLAN_TIERS[state.selectedTier].shortName,
        agyGemini5h: state.pools['antigravity']?.primaryRemainingPct ?? null,
        agyGeminiWk: state.pools['antigravity']?.weeklyRemainingPct ?? null,
        agyPartnerWk: state.pools['antigravity-partner']?.weeklyRemainingPct ?? null,
        flowRemaining: state.pools['google-flow'] ? Math.max(0, state.pools['google-flow'].limit - state.pools['google-flow'].used) : null,
        flowLimit: state.pools['google-flow']?.limit ?? null,
        cloudBalanceUsd: vault.activeBalanceUsd,
      },
    },
    window.location.origin
  );
}
