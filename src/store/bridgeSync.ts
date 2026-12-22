import { clearBridgePoolFlags, parseAgyUsageOutput, syncAllFromLocalBridge, syncLocalBridgeTelemetry } from '../utils/localBridge';
import { useDashboardStore } from './useDashboardStore';

/** Hands this browser's numbers to the local bridge and takes in what agents logged. False when the bridge is offline. */
export async function pushToBridge(bridgeUrl = useDashboardStore.getState().agySyncConfig.bridgeUrl, endedFlags?: string[]): Promise<boolean> {
  const stored = await syncLocalBridgeTelemetry(useDashboardStore.getState(), bridgeUrl, endedFlags);
  if (stored) useDashboardStore.getState().applyBridgeTelemetryMerge(stored);
  return stored !== null;
}

/** Takes back an agent's report that a pool is used up, here and for the agents. */
export function clearDepletionFlag(poolId: string): void {
  const { setPoolDepletionFlag, agySyncConfig } = useDashboardStore.getState();
  setPoolDepletionFlag(poolId, null);
  void clearBridgePoolFlags([poolId], agySyncConfig.bridgeUrl);
}

export interface BridgeSyncSummary {
  /** Antigravity's numbers in one line, or null when `agy` had none. */
  agySummary: string | null;
  projectCount: number;
}

/** Takes in everything the local bridge knows, then hands it what this browser knows better. Null when it is offline. */
export async function syncWithBridge(bridgeUrl: string, force = false): Promise<BridgeSyncSummary | null> {
  const res = await syncAllFromLocalBridge(bridgeUrl, force);
  if (!res) return null;
  const actions = useDashboardStore.getState();
  let agySummary: string | null = null;
  if (res.agyRawJson) {
    try {
      const usage = parseAgyUsageOutput(res.agyRawJson);
      actions.applyAgyUsageSync(usage, 'agy_cli_live');
      agySummary = usage.rawSummary;
    } catch {
      // Output from `agy` that makes no sense must not cost the user the other providers' numbers.
    }
  }
  actions.applyMultiProviderTelemetry(res.multiProvider);
  actions.applyBridgeTelemetryMerge(res.telemetry);
  actions.setLocalProjectSignals(res.projects);

  const { poolFlags } = useDashboardStore.getState();
  await pushToBridge(bridgeUrl, Object.keys(res.telemetry.poolFlags ?? {}).filter((id) => !poolFlags[id]));
  return { agySummary, projectCount: res.projects.length };
}
