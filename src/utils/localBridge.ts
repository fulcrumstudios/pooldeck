import { extractAgyUsageGroups } from '../shared/agyUsageCore.mjs';
import { getMonthString } from '../data/plans';
import type {
  CouncilSeatId,
  CouncilSessionRecord,
  DashboardState,
  EmergingToolEntry,
  LivingWorkflowBlueprint,
  MetaCoachPatchProposal,
  PoolDepletionFlag,
  PoolState,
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

export interface ProjectSignalsBridgeResponse {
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

/** Calls the local bridge. Null when it is offline, refuses, or takes too long, and for any address that is not this PC. */
export async function bridgeFetch<T>(bridgeUrl: string | undefined, path: string, init?: RequestInit, timeoutMs = 4500): Promise<T | null> {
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

export const postToBridge = <T>(bridgeUrl: string | undefined, path: string, body: unknown, timeoutMs?: number): Promise<T | null> =>
  bridgeFetch<T>(bridgeUrl, path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, timeoutMs);

const postAccepted = async (bridgeUrl: string | undefined, path: string, body: unknown): Promise<boolean> =>
  Boolean((await postToBridge<{ ok?: boolean }>(bridgeUrl, path, body))?.ok);

export async function checkLocalBridgeHealth(bridgeUrl?: string): Promise<{ online: boolean; supportsChat: boolean; features: string[] }> {
  const data = await bridgeFetch<{ ok?: boolean; features?: string[] }>(bridgeUrl, '/health', undefined, 1500);
  const features = Array.isArray(data?.features) ? data.features : [];
  return { online: Boolean(data?.ok), supportsChat: features.includes('agy-chat'), features };
}

/** Asking the `agy` CLI for fresh numbers takes several seconds. */
const LIVE_READ_TIMEOUT_MS = 20_000;

export async function fetchLiveAgyUsageFromBridge(bridgeUrl?: string, force = false): Promise<ParsedAgyUsageSnapshot> {
  if (!resolveLocalBridgeBase(bridgeUrl)) throw new Error('Local bridge URL must point to http://127.0.0.1 or http://localhost.');
  const usage = await bridgeFetch<unknown>(bridgeUrl, `/agy-usage${force ? '?force=1' : ''}`, undefined, LIVE_READ_TIMEOUT_MS);
  if (!usage) throw new Error('The local bridge is offline or could not read `agy usage`.');
  return parseAgyUsageOutput(JSON.stringify(usage), new Date());
}

/** Single-roundtrip batched sync (replaces 4 sequential bridge requests!). Falls back gracefully if bridge is offline. */
export async function syncAllFromLocalBridge(bridgeUrl?: string, force = false): Promise<BatchedBridgeSyncResponse | null> {
  const health = await checkLocalBridgeHealth(bridgeUrl);
  if (!health.online) return null;
  const res = await bridgeFetch<Partial<BatchedBridgeSyncResponse>>(bridgeUrl, `/sync${force ? '?force=1' : ''}`, undefined, LIVE_READ_TIMEOUT_MS);
  if (!res) return null;
  const syncedAt = res.syncedAt ?? new Date().toISOString();
  return {
    syncedAt,
    agyRawJson: res.agyRawJson ?? null,
    multiProvider: res.multiProvider ?? { collectedAt: syncedAt, agyStatus: 'unavailable', codex: null, claude: null },
    telemetry: res.telemetry ?? {},
    configuredCount: res.configuredCount ?? 0,
    projects: Array.isArray(res.projects) ? res.projects : [],
  };
}

export async function fetchMultiProviderUsageFromBridge(bridgeUrl?: string, refreshAgy = true): Promise<MultiProviderBridgeResponse | null> {
  return bridgeFetch<MultiProviderBridgeResponse>(bridgeUrl, `/multi-provider-usage?refreshAgy=${refreshAgy ? '1' : '0'}`, undefined, 14_000);
}

export async function fetchProjectSignalsFromBridge(
  bridgeUrl?: string,
  options?: { force?: boolean }
): Promise<ProjectSignalsBridgeResponse | null> {
  const query = options?.force ? '?force=1' : '';
  const res = await bridgeFetch<Partial<ProjectSignalsBridgeResponse>>(
    bridgeUrl,
    `/project-signals${query}`,
    undefined,
    LIVE_READ_TIMEOUT_MS
  );
  if (!res || !Array.isArray(res.projects)) return null;
  return {
    configuredCount: typeof res.configuredCount === 'number' ? res.configuredCount : res.projects.length,
    projects: res.projects,
  };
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
  return postAccepted(bridgeUrl, '/pool-telemetry/clear-flags', { poolIds });
}

/** True once the user picked a plan. Until then the selected one is only the default, or the demo's. */
const hasChosenPlan = (state: DashboardState): boolean => state.onboarded && !state.isDemoData;

export function chosenPlan(state: DashboardState): Partial<Pick<DashboardState, 'selectedTier' | 'billingDayOfMonth' | 'externalSubscriptions'>> {
  if (!hasChosenPlan(state)) return {};
  const { selectedTier, billingDayOfMonth, externalSubscriptions } = state;
  return { selectedTier, billingDayOfMonth, externalSubscriptions };
}

function describePool(p: PoolState): Record<string, unknown> {
  const about = { name: p.name, shortName: p.shortName, metering: p.metering, officialUrl: p.officialUrl, visible: p.visible, unit: p.unit, limit: p.limit };
  if (!p.quotaObservedAt) return about;
  return {
    ...about,
    primaryRemainingPct: p.primaryRemainingPct,
    weeklyRemainingPct: p.weeklyRemainingPct,
    used: p.used,
    exactPrimaryResetAt: p.exactPrimaryResetAt ?? null,
    exactWeeklyResetAt: p.exactWeeklyResetAt ?? null,
    verifiedSource: p.verifiedSource ?? null,
    // The bridge keeps whichever numbers are newest, so it has to know when these were measured, not when they were sent.
    lastVerifiedAt: p.quotaObservedAt,
    lastUpdatedAt: p.quotaObservedAt,
  };
}

/**
 * What agents on this PC should know: the plan once the user picked one, and the numbers somebody measured. Starting
 * values and demo data stay out, because agents would take them for real. `endedFlags` are depletion flags on the bridge
 * that this browser knows are over.
 */
export function buildBridgePatch(state: DashboardState, endedFlags: string[] = [], now: Date = new Date()): Record<string, unknown> {
  const pools = Object.entries(state.pools).filter(([, p]) => hasChosenPlan(state) || p.quotaObservedAt);
  const ownFlags = Object.entries(state.poolFlags).filter(([, flag]) => flag.source === 'extension');
  const patch = {
    pools: Object.fromEntries(pools.map(([id, p]) => [id, describePool(p)])),
    poolFlags: Object.fromEntries([...endedFlags.map((id) => [id, null]), ...ownFlags]),
  };
  if (!hasChosenPlan(state)) return patch;

  const { activeBalanceUsd, unclaimedUsd, expiringSoonUsd } = computeCreditSummary(state.creditTranches, now);
  const month = getMonthString(now);
  const isWaiting = state.creditTranches.some((t) => t.source === 'monthly_grant' && t.grantMonth === month && !t.claimed);
  return { ...patch, ...chosenPlan(state), tierConfigured: true, creditVault: { activeBalanceUsd, unclaimedUsd, expiringSoonUsd, currentMonthClaimed: !isWaiting } };
}

/** Hands this browser's numbers to the bridge and returns what it has stored now, including what agents logged. */
export async function syncLocalBridgeTelemetry(state: DashboardState, bridgeUrl?: string, endedFlags?: string[]): Promise<LocalBridgeTelemetryState | null> {
  const patch = buildBridgePatch(state, endedFlags);
  const hasNews = Object.values(patch).some((part) => typeof part !== 'object' || Object.keys(part as object).length > 0);
  if (!hasNews) return bridgeFetch<LocalBridgeTelemetryState>(bridgeUrl, '/pool-telemetry');
  return (await postToBridge<{ state?: LocalBridgeTelemetryState }>(bridgeUrl, '/pool-telemetry', patch))?.state ?? null;
}

export const postOutcomeEventToBridge = (event: PromptOutcomeEvent, bridgeUrl?: string): Promise<boolean> =>
  postAccepted(bridgeUrl, '/prompt-outcomes', event);

export const postMetaPatchToBridge = (proposal: MetaCoachPatchProposal, bridgeUrl?: string): Promise<boolean> =>
  postAccepted(bridgeUrl, '/meta-review/apply', { proposal });

export const postMetaRollbackToBridge = (version?: number, bridgeUrl?: string): Promise<boolean> =>
  postAccepted(bridgeUrl, '/meta-review/rollback', { version });

export const runHighEffortCouncilViaBridge = (
  payload: { focusTopic: string; includeWebResearch: boolean; seats: CouncilSeatId[]; contextSummary: string },
  bridgeUrl?: string
): Promise<CouncilSessionRecord | null> => postToBridge<CouncilSessionRecord>(bridgeUrl, '/meta-council/run', payload, 150_000);

export const syncLivingWorkflowsToBridge = (
  payload: { workflows?: LivingWorkflowBlueprint[]; toolRadar: EmergingToolEntry[]; summary: string },
  bridgeUrl?: string
): Promise<boolean> => postAccepted(bridgeUrl, '/workflows/sync', payload);
