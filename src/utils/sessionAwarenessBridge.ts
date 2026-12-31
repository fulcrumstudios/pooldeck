import type { DashboardState } from '../types/dashboard';
import { DEFAULT_AGY_BRIDGE_URL, bridgeFetch, chosenPlan, postToBridge, syncLocalBridgeTelemetry } from './localBridge';

export type SessionClientId = 'antigravity' | 'claude' | 'cursor' | 'gemini-cli' | 'codex' | 'grok';

export interface SessionClientStatus {
  id: SessionClientId;
  name: string;
  mechanisms: string[];
  detail: string;
  detected: boolean;
  mcpConfigured: boolean;
  hookConfigured: boolean;
  routeGuardConfigured?: boolean;
  skillsInstalled: boolean;
  aware: boolean;
}

export interface SessionAwarenessStatus {
  ok: boolean;
  allDetectedAware: boolean;
  detectedCount: number;
  awareCount: number;
  tierConfigured: boolean;
  selectedTier: string | null;
  briefPreview: string;
  briefTokensEstimate: number;
  detectedTools: {
    hasColabMcp: boolean;
    hasGeminiApiPlugin: boolean;
  };
  runtimeReady: boolean;
  clients: SessionClientStatus[];
}

export interface SessionAwarenessActionResult {
  ok: boolean;
  installedClients?: string[];
  removedClients?: string[];
  results: Array<{
    ok: boolean;
    client: string;
    actions?: string[];
    error?: string;
  }>;
  status: SessionAwarenessStatus;
}

/** Current Session Awareness status and live brief preview, or null when the bridge is offline. */
export const fetchSessionAwarenessStatusFromBridge = (bridgeUrl: string = DEFAULT_AGY_BRIDGE_URL): Promise<SessionAwarenessStatus | null> =>
  bridgeFetch<SessionAwarenessStatus>(bridgeUrl, '/session-awareness/status', undefined, 2000);

/**
 * 1-click install via the local bridge. Sends the plan and pool numbers first, so the very next session brief has them,
 * then wires the chosen (or all detected) AI clients.
 */
export async function installSessionAwarenessViaBridge(
  state: DashboardState,
  options: { clients?: SessionClientId[]; bridgeUrl?: string } = {}
): Promise<SessionAwarenessActionResult | null> {
  const bridgeUrl = options.bridgeUrl ?? state.agySyncConfig?.bridgeUrl;
  await syncLocalBridgeTelemetry(state, bridgeUrl);
  return postToBridge<SessionAwarenessActionResult>(bridgeUrl, '/session-awareness/install', { clients: options.clients, ...chosenPlan(state) }, 8000);
}

/** Removes only PoolDeck's own MCP, SessionStart hook, and skill entries. */
export const uninstallSessionAwarenessViaBridge = (
  options: { clients?: SessionClientId[]; bridgeUrl?: string } = {}
): Promise<SessionAwarenessActionResult | null> =>
  postToBridge<SessionAwarenessActionResult>(options.bridgeUrl, '/session-awareness/uninstall', { clients: options.clients }, 6000);
