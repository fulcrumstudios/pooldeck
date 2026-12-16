import { extractAgyUsageGroups } from '../shared/agyUsageCore.mjs';
import type {
  CouncilSeatId,
  CouncilSessionRecord,
  DashboardState,
  EmergingToolEntry,
  LivingWorkflowBlueprint,
  MetaCoachPatchProposal,
  PoolDepletionFlag,
  ProjectSignalBundle,
  PromptOutcomeEvent,
} from '../types/dashboard';
import { computeCreditSummary } from './creditLedger';

export const DEFAULT_AGY_BRIDGE_URL = 'http://127.0.0.1:47321';

export interface ParsedAgyGroup {
  poolId: 'antigravity' | 'antigravity-partner';
  groupName: string;
  fiveHourRemainingPct: number;
  weeklyRemainingPct: number;
  fiveHourResetAt: string | null;
  weeklyResetAt: string | null;
}

export interface ParsedAgyUsageSnapshot {
  syncedAt: string;
  groups: ParsedAgyGroup[];
  rawSummary: string;
}

export interface LocalBridgeTelemetryState {
  schemaVersion?: number;
  updatedAt?: string | null;
  pools?: Record<string, Record<string, unknown>>;
  poolFlags?: Record<string, PoolDepletionFlag>;
  agentLogs?: Array<{ id: string; timestamp: string; poolId: string; label: string; delta: number; source?: string }>;
}

export interface MultiProviderBridgeResponse {
  collectedAt: string;
  agyStatus: string;
  agyRawJson?: string | null;
  codex: {
    available: boolean;
    primaryRemainingPct?: number;
    weeklyRemainingPct?: number;
    exactPrimaryResetAt?: string | null;
    exactWeeklyResetAt?: string | null;
    observedAt?: string;
    freshnessState?: 'live' | 'stale' | 'reset_expected';
    subscriptionLabel?: string;
    planType?: 'plus' | 'pro';
  } | null;
  claude: {
    available: boolean;
    observedApiActivityUsd5h?: number;
    observedApiActivityUsd7d?: number;
    recentSessions24h?: number;
    lastActivityAt?: string | null;
    estimatedPrimaryResetAt?: string | null;
    estimatedWeeklyResetAt?: string | null;
  } | null;
  state?: LocalBridgeTelemetryState;
}

export interface BatchedBridgeSyncResponse {
  syncedAt: string;
  agyRawJson: string | null;
  multiProvider: MultiProviderBridgeResponse;
  telemetry: LocalBridgeTelemetryState;
  configuredCount: number;
  projects: ProjectSignalBundle[];
}

export function isAllowedLocalBridgeUrl(rawUrl?: string | null): boolean {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
  } catch {
    return false;
  }
}

export function resolveLocalBridgeBase(rawUrl?: string | null): string | null {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return DEFAULT_AGY_BRIDGE_URL;
  if (!isAllowedLocalBridgeUrl(trimmed)) return null;
  return trimmed.replace(/\/+$/, '');
}

export function parseAgyUsageOutput(rawJson: string, now: Date = new Date()): ParsedAgyUsageSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson.trim());
  } catch {
    throw new Error('Input is not valid JSON. Run `agy usage --json` and paste the complete JSON output.');
  }
  const groups = extractAgyUsageGroups(parsed);
  if (groups === null) throw new Error('JSON does not contain `command.data.groups`. Make sure you ran `agy usage --json`.');
  if (groups.length === 0) throw new Error('No recognized Antigravity model groups found.');
  const rawSummary = groups.map((g) => `${g.poolId === 'antigravity' ? 'Gemini' : 'Claude/GPT'} ${g.fiveHourRemainingPct}% 5h · ${g.weeklyRemainingPct}% wk`).join(' | ');
  return { syncedAt: now.toISOString(), groups: groups as ParsedAgyGroup[], rawSummary };
}

async function bridgeFetch<T>(bridgeUrl: string | undefined, path: string, init?: RequestInit, timeoutMs = 4500): Promise<T | null> {
  const base = resolveLocalBridgeBase(bridgeUrl);
  if (!base) return null;
  const ctrl = new AbortController();
  const timer = globalThis.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(`${base}${path}`, { ...init, signal: ctrl.signal });
    if (!resp.ok) return null;
    return (await resp.json()) as T;
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export async function checkLocalBridgeHealth(bridgeUrl?: string): Promise<{ online: boolean; supportsChat: boolean; features: string[] }> {
  const data = await bridgeFetch<{ ok?: boolean; features?: string[] }>(bridgeUrl, '/health', undefined, 1500);
  const features = Array.isArray(data?.features) ? data.features : [];
  return { online: Boolean(data?.ok), supportsChat: features.includes('agy-chat'), features };
}

export async function fetchLiveAgyUsageFromBridge(bridgeUrl?: string, force = false): Promise<ParsedAgyUsageSnapshot> {
  const base = resolveLocalBridgeBase(bridgeUrl);
  if (!base) throw new Error('Local bridge URL must point to http://127.0.0.1 or http://localhost.');
  const resp = await fetch(`${base}/agy-usage${force ? '?force=1' : ''}`);
  const text = await resp.text();
  if (!resp.ok) throw new Error(`Local bridge error (${resp.status}): ${text.slice(0, 160)}`);
  return parseAgyUsageOutput(text, new Date());
}

/** Single-roundtrip batched sync (replaces 4 sequential bridge requests!). Falls back gracefully if bridge is offline. */
export async function syncAllFromLocalBridge(bridgeUrl?: string, force = false): Promise<BatchedBridgeSyncResponse | null> {
  const health = await checkLocalBridgeHealth(bridgeUrl);
  if (!health.online) return null;
  return bridgeFetch<BatchedBridgeSyncResponse>(bridgeUrl, `/sync${force ? '?force=1' : ''}`, undefined, 14_000);
}

export async function fetchMultiProviderUsageFromBridge(bridgeUrl?: string, refreshAgy = true): Promise<MultiProviderBridgeResponse | null> {
  return bridgeFetch<MultiProviderBridgeResponse>(bridgeUrl, `/multi-provider-usage?refreshAgy=${refreshAgy ? '1' : '0'}`, undefined, 14_000);
}

export async function fetchLocalProjectSignalsFromBridge(bridgeUrl?: string): Promise<{ configuredCount: number; projects: ProjectSignalBundle[] } | null> {
  return bridgeFetch(bridgeUrl, '/project-signals', undefined, 10_000);
}

const locallyClearedFlags = new Map<string, number>();

export function markFlagClearedLocally(poolId: string): void {
  locallyClearedFlags.set(poolId, Date.now());
}

export function isFlagClearedLocally(poolId: string, flaggedAtIso?: string): boolean {
  const clearedAt = locallyClearedFlags.get(poolId);
  if (!clearedAt) return false;
  const flaggedAt = flaggedAtIso ? Date.parse(flaggedAtIso) : 0;
  return !Number.isFinite(flaggedAt) || flaggedAt <= clearedAt;
}

export async function clearBridgePoolFlags(poolIds: string[], bridgeUrl?: string): Promise<boolean> {
  for (const id of poolIds) markFlagClearedLocally(id);
  const res = await bridgeFetch<{ ok?: boolean }>(bridgeUrl, '/pool-telemetry/clear-flags', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ poolIds }),
  });
  return Boolean(res?.ok);
}

export async function syncLocalBridgeTelemetry(state: DashboardState, bridgeUrl?: string): Promise<LocalBridgeTelemetryState | null> {
  const vault = computeCreditSummary(state.creditTranches, new Date());
  const pools: Record<string, Record<string, unknown>> = {};
  for (const [id, p] of Object.entries(state.pools)) {
    pools[id] = {
      name: p.name, shortName: p.shortName, metering: p.metering, officialUrl: p.officialUrl, visible: p.visible, unit: p.unit,
      primaryRemainingPct: p.primaryRemainingPct, weeklyRemainingPct: p.weeklyRemainingPct,
      used: p.used, limit: p.limit, exactPrimaryResetAt: p.exactPrimaryResetAt ?? null, exactWeeklyResetAt: p.exactWeeklyResetAt ?? null,
      verifiedSource: p.verifiedSource ?? null, lastVerifiedAt: p.lastVerifiedAt ?? null, lastUpdatedAt: p.lastUpdatedAt,
    };
  }
  const res = await bridgeFetch<{ state?: LocalBridgeTelemetryState }>(bridgeUrl, '/pool-telemetry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tierConfigured: Boolean(state.onboarded),
      selectedTier: state.selectedTier,
      billingDayOfMonth: state.billingDayOfMonth,
      externalSubscriptions: state.externalSubscriptions,
      creditVault: { activeBalanceUsd: vault.activeBalanceUsd, unclaimedUsd: vault.unclaimedUsd, expiringSoonUsd: vault.expiringSoonUsd, currentMonthClaimed: vault.unclaimedUsd === 0 },
      pools,
    }),
  });
  return res?.state ?? null;
}

export async function postOutcomeEventToBridge(event: PromptOutcomeEvent, bridgeUrl?: string): Promise<boolean> {
  const res = await bridgeFetch<{ ok?: boolean }>(bridgeUrl, '/prompt-outcomes', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(event),
  });
  return Boolean(res?.ok);
}

export async function postMetaPatchToBridge(proposal: MetaCoachPatchProposal, bridgeUrl?: string): Promise<boolean> {
  const res = await bridgeFetch<{ ok?: boolean }>(bridgeUrl, '/meta-review/apply', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ proposal }),
  });
  return Boolean(res?.ok);
}

export async function postMetaRollbackToBridge(version?: number, bridgeUrl?: string): Promise<boolean> {
  const res = await bridgeFetch<{ ok?: boolean }>(bridgeUrl, '/meta-review/rollback', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version }),
  });
  return Boolean(res?.ok);
}

export async function runHighEffortCouncilViaBridge(
  payload: { focusTopic: string; includeWebResearch: boolean; seats: CouncilSeatId[]; contextSummary: string },
  bridgeUrl?: string
): Promise<CouncilSessionRecord | null> {
  return bridgeFetch<CouncilSessionRecord>(bridgeUrl, '/meta-council/run', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }, 150_000);
}

export async function syncLivingWorkflowsToBridge(
  payload: { workflows: LivingWorkflowBlueprint[]; toolRadar: EmergingToolEntry[]; summary: string },
  bridgeUrl?: string
): Promise<boolean> {
  const res = await bridgeFetch<{ ok?: boolean }>(bridgeUrl, '/workflows/sync', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  return Boolean(res?.ok);
}
