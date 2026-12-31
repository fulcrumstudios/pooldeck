import { useCallback, useMemo, useState } from 'react';
import type { Notify } from '../components/ui/Toast';
import { subscriptionOf } from '../data/plans';
import { pushToBridge, syncWithBridge } from '../store/bridgeSync';
import { syncCloudUsage, syncGoogleNumbers, syncStorage } from '../store/googleSync';
import { useDashboardStore } from '../store/useDashboardStore';
import type { PoolState } from '../types/dashboard';
import { requestExtensionSyncNow } from '../utils/extensionBridge';
import { GOOGLE_SCOPES, coversScopes, getActiveGoogleSession } from '../utils/googleSession';
import { fetchLiveAgyUsageFromBridge, fetchMultiProviderUsageFromBridge, fetchProjectSignalsFromBridge } from '../utils/localBridge';
import { formatCountdown, getPoolResetInfo } from '../utils/resetTimers';

export type PoolRefreshTarget = 'all' | 'projects' | (string & {});

export interface PoolRefresh {
  /** The pool being refreshed, `projects`, or `all`. */
  target: PoolRefreshTarget | null;
  refreshAll: () => Promise<void>;
  refreshPool: (poolId: string) => Promise<void>;
  refreshProjects: () => Promise<void>;
}

const bridgeUrl = () => useDashboardStore.getState().agySyncConfig.bridgeUrl;

async function refreshAntigravity(): Promise<string> {
  try {
    const usage = await fetchLiveAgyUsageFromBridge(bridgeUrl(), true);
    useDashboardStore.getState().applyAgyUsageSync(usage, 'agy_cli_live');
    void pushToBridge(bridgeUrl());
    return `Synced Antigravity: ${usage.rawSummary}`;
  } catch {
    const refilled = useDashboardStore.getState().runAutoResets();
    return refilled > 0 ? `Refilled ${refilled} expired timer(s).` : 'Start `npm run agy-bridge` in Sync & Setup for live Antigravity sync.';
  }
}

/** Codex and Claude Code. Their numbers come from the local bridge and/or Companion Chrome Extension. */
async function refreshSubscription(pool: PoolState): Promise<string> {
  requestExtensionSyncNow();
  const refilled = useDashboardStore.getState().runAutoResets();
  const usage = await fetchMultiProviderUsageFromBridge(bridgeUrl(), false, true);
  if (!usage) {
    return refilled > 0
      ? `Refilled ${refilled} expired timer(s).`
      : `Start \`npm run agy-bridge\` in Sync & Setup for live ${pool.shortName} sync.`;
  }
  const applied = useDashboardStore.getState().applyMultiProviderTelemetry(usage);
  if (usage.state) useDashboardStore.getState().applyBridgeTelemetryMerge(usage.state);
  const latest = useDashboardStore.getState().pools[pool.id];
  if (pool.id === 'openai-codex' && usage.codex?.available && latest) {
    if (applied === 0 && latest.verifiedSource !== 'codex_local_live') {
      return `Kept newer ${pool.shortName} reading (${latest.primaryRemainingPct}% 5h · ${latest.weeklyRemainingPct}% wk) — local ~/.codex log is older until your next Codex turn.`;
    }
    return `Synced ${pool.shortName}: ${latest.primaryRemainingPct}% 5h · ${latest.weeklyRemainingPct}% wk.`;
  }
  return `Synced ${pool.shortName} with this PC.`;
}

/** For pools without a live source. The browser extension may still have read them lately. */
function checkTimer(pool: PoolState): string {
  requestExtensionSyncNow();
  const { billingDayOfMonth, runAutoResets } = useDashboardStore.getState();
  const refilled = runAutoResets();
  if (refilled > 0) return `Refilled ${refilled} expired timer(s).`;
  const now = new Date();
  const { primaryResetAt } = getPoolResetInfo(pool, billingDayOfMonth, now);
  return primaryResetAt ? `${pool.shortName}: next refill in ${formatCountdown(primaryResetAt.getTime() - now.getTime(), true)}.` : `Checked ${pool.shortName} timer.`;
}

async function refreshEverything(): Promise<string> {
  const refilled = useDashboardStore.getState().runAutoResets();
  const [bridge, google] = await Promise.all([syncWithBridge(bridgeUrl(), true), syncGoogleNumbers()]);
  requestExtensionSyncNow();
  const synced = [
    ...(refilled > 0 ? [`${refilled} refilled`] : []),
    ...(bridge ? [bridge.agySummary ? `AGY (${bridge.agySummary})` : 'local bridge'] : []),
    ...(bridge && bridge.projectCount > 0 ? [`${bridge.projectCount} repo(s)`] : []),
    ...google.synced,
  ];
  const result = synced.length > 0 ? `Synced: ${synced.join(' · ')}` : 'Timers checked — start `npm run agy-bridge` or sign in with Google for live sync.';
  return [result, ...google.problems].join(' ');
}

/** Scans allowlisted local git repos only — leaves provider telemetry, Google APIs, and the extension untouched. */
async function refreshLocalProjects(): Promise<string> {
  const res = await fetchProjectSignalsFromBridge(bridgeUrl(), { force: true });
  if (!res) return 'Start `npm run agy-bridge` in Sync & Setup to sync local repos.';
  useDashboardStore.getState().setLocalProjectSignals(res.projects);
  if (res.projects.length > 0) return `Synced ${res.projects.length} local repo(s).`;
  return res.configuredCount === 0
    ? 'Local bridge is online — add allowlisted repos in ~/.pooldeck/projects-config.json to scan local projects.'
    : `Scanned ${res.configuredCount} allowlisted folder(s), but found no readable git repos.`;
}

/** Brings one pool or all of them up to date from whatever is connected: the local bridge, Google, and the extension. */
export function usePoolRefresh(notify: Notify, openSetup: () => void): PoolRefresh {
  const [target, setTarget] = useState<PoolRefreshTarget | null>(null);

  const run = useCallback(
    async (next: PoolRefreshTarget, work: () => Promise<string> | string) => {
      setTarget(next);
      try {
        notify(await work());
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Refresh failed.');
      } finally {
        setTarget(null);
      }
    },
    [notify]
  );

  const refreshPool = useCallback(
    async (poolId: string) => {
      const { pools, googleLiveSync } = useDashboardStore.getState();
      const pool = pools[poolId];
      if (!pool) return;
      if (poolId === 'antigravity' || poolId === 'antigravity-partner') return run(poolId, refreshAntigravity);
      if (subscriptionOf(poolId)) return run(poolId, () => refreshSubscription(pool));
      if (poolId !== 'google-one-storage' && poolId !== 'cloud-credits') return run(poolId, () => checkTimer(pool));

      const isStorage = poolId === 'google-one-storage';
      const session = getActiveGoogleSession();
      const projectId = googleLiveSync.gcpProjectId.trim();
      if (!coversScopes(session, [isStorage ? GOOGLE_SCOPES.driveReadonly : GOOGLE_SCOPES.monitoringReadonly])) {
        openSetup();
        notify(`Use "Connect Live Drive & Monitoring" to live-refresh ${pool.shortName}.`);
      } else if (!isStorage && !projectId) {
        openSetup();
        notify('Add a GCP Project ID in Sync & Setup to pull live Cloud Monitoring.');
      } else {
        await run(poolId, async () => `Synced ${pool.shortName}: ${await (isStorage ? syncStorage(session) : syncCloudUsage(session, projectId))}`);
      }
    },
    [run, notify, openSetup]
  );

  const refreshAll = useCallback(() => run('all', refreshEverything), [run]);
  const refreshProjects = useCallback(() => run('projects', refreshLocalProjects), [run]);

  return useMemo(() => ({ target, refreshAll, refreshPool, refreshProjects }), [target, refreshAll, refreshPool, refreshProjects]);
}
