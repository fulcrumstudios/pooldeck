import type {
  CouncilSeatId,
  CouncilSessionRecord,
  EmergingToolEntry,
  LivingWorkflowBlueprint,
  MetaCoachPatchProposal,
  ProjectSignalBundle,
  PromptOutcomeEvent,
} from '../types/dashboard';
import { resolveLocalBridgeBase } from './agyUsageParser';

export interface MultiProviderBridgeResponse {
  collectedAt: string;
  agyStatus: string;
  codex?: {
    available: boolean;
    planType?: 'plus' | 'pro';
    subscriptionLabel?: string;
    primaryRemainingPct?: number;
    weeklyRemainingPct?: number;
    exactPrimaryResetAt?: string | null;
    exactWeeklyResetAt?: string | null;
    observedAt?: string;
    freshnessState?: 'live' | 'reset_expected' | 'stale' | 'manual';
  };
  claude?: {
    available: boolean;
    observedApiActivityUsd5h?: number;
    observedApiActivityUsd7d?: number;
    recentSessions24h?: number;
    recentSessions7d?: number;
    modelsObserved?: string[];
    lastActivityAt?: string | null;
  };
  poolsPatch?: Record<string, Record<string, unknown>>;
}

/**
 * Fetches `path` from the local loopback bridge. Returns `null` (without any network request)
 * when the stored bridge URL is not an allowed 127.0.0.1 / localhost URL.
 */
async function fetchBridgeJson<T>(
  bridgeUrl: string | undefined,
  path: string,
  init?: RequestInit,
  timeoutMs = 4500
): Promise<T | null> {
  const base = resolveLocalBridgeBase(bridgeUrl);
  if (!base) return null;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${base}${path}`, { ...init, signal: controller.signal });
    if (!resp.ok) return null;
    return (await resp.json()) as T;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

const JSON_GET: RequestInit = { headers: { Accept: 'application/json' } };

function jsonPost(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

async function postBridgeOk(
  bridgeUrl: string | undefined,
  path: string,
  body: unknown,
  timeoutMs: number
): Promise<boolean> {
  const res = await fetchBridgeJson<{ ok?: boolean }>(bridgeUrl, path, jsonPost(body), timeoutMs);
  return Boolean(res?.ok);
}

export async function fetchMultiProviderUsageFromBridge(
  bridgeUrl?: string,
  refreshAgy = true
): Promise<MultiProviderBridgeResponse | null> {
  return fetchBridgeJson<MultiProviderBridgeResponse>(
    bridgeUrl,
    `/multi-provider-usage?refreshAgy=${refreshAgy ? '1' : '0'}`,
    JSON_GET,
    refreshAgy ? 12_000 : 3_000
  );
}

export async function fetchLocalProjectSignalsFromBridge(
  bridgeUrl?: string
): Promise<{ configuredCount: number; projects: ProjectSignalBundle[] } | null> {
  return fetchBridgeJson<{ configuredCount: number; projects: ProjectSignalBundle[] }>(
    bridgeUrl,
    '/project-signals',
    JSON_GET,
    8_000
  );
}

export async function postOutcomeEventToBridge(
  event: PromptOutcomeEvent,
  bridgeUrl?: string
): Promise<boolean> {
  return postBridgeOk(bridgeUrl, '/prompt-outcomes', event, 2_500);
}

export async function postMetaPatchToBridge(
  proposal: MetaCoachPatchProposal,
  bridgeUrl?: string
): Promise<boolean> {
  return postBridgeOk(bridgeUrl, '/meta-review/apply', { proposal }, 3_000);
}

export async function postMetaRollbackToBridge(
  version: number | undefined,
  bridgeUrl?: string
): Promise<boolean> {
  return postBridgeOk(bridgeUrl, '/meta-review/rollback', { version }, 3_000);
}

export interface BridgeCouncilAvailability {
  checkedAt: string;
  seats: Record<
    CouncilSeatId,
    { available: boolean; modelName: string; route: string }
  >;
}

export async function fetchCouncilAvailabilityFromBridge(
  bridgeUrl?: string
): Promise<BridgeCouncilAvailability | null> {
  return fetchBridgeJson<BridgeCouncilAvailability>(bridgeUrl, '/meta-council/status', JSON_GET, 4_000);
}

export async function runHighEffortCouncilViaBridge(
  payload: {
    focusTopic: string;
    includeWebResearch: boolean;
    seats: CouncilSeatId[];
    contextSummary: string;
  },
  bridgeUrl?: string
): Promise<CouncilSessionRecord | null> {
  return fetchBridgeJson<CouncilSessionRecord>(bridgeUrl, '/meta-council/run', jsonPost(payload), 130_000);
}

export async function syncLivingWorkflowsToBridge(
  payload: {
    workflows: LivingWorkflowBlueprint[];
    toolRadar: EmergingToolEntry[];
    summary?: string;
  },
  bridgeUrl?: string
): Promise<boolean> {
  return postBridgeOk(bridgeUrl, '/workflows/sync', payload, 3_500);
}
