import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Notify } from '../components/ui/Toast';
import { PLAN_TIERS } from '../data/plans';
import { useDashboardStore } from '../store/useDashboardStore';
import type { PlanTierId } from '../types/dashboard';
import {
  fetchSessionAwarenessStatusFromBridge,
  installSessionAwarenessViaBridge,
  uninstallSessionAwarenessViaBridge,
  type SessionAwarenessActionResult,
  type SessionAwarenessStatus,
  type SessionClientId,
} from '../utils/sessionAwarenessBridge';

/** `auto` offers setup once the bridge finds AI tools that are not connected, `always` also while the bridge is offline. */
type Offer = 'auto' | 'always' | 'never';

export interface SessionAwareness {
  /** Null while the local bridge is offline. */
  status: SessionAwarenessStatus | null;
  /** True while AI tools are being connected or disconnected. */
  busy: boolean;
  /** Whether the overview should offer to connect the AI tools on this PC. */
  isOffered: boolean;
  setOffer: (offer: Offer) => void;
  refresh: () => Promise<void>;
  install: (clients?: SessionClientId[]) => Promise<void>;
  uninstall: () => Promise<void>;
}

function describeInstall({ ok, results, installedClients, status }: SessionAwarenessActionResult): string {
  if (!ok) return `Partially wired. Issues: ${results.filter((r) => !r.ok).map((r) => `${r.client}: ${r.error}`).join(' · ')}`;
  const clients = installedClients?.join(', ') || 'connected';
  const plan = status.tierConfigured ? PLAN_TIERS[status.selectedTier as PlanTierId]?.shortName : undefined;
  return plan
    ? `Sessions are now aware of your ${plan} tools (${clients})! Start a new session to see it live.`
    : `Sessions are connected (${clients}). Save your plan so they also know your limits.`;
}

/** Whether the AI coding tools on this PC get the plan brief, and the ways to connect or disconnect them. */
export function useSessionAwareness(notify: Notify, openSetup: () => void): SessionAwareness {
  const [status, setStatus] = useState<SessionAwarenessStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [offer, setOffer] = useState<Offer>('auto');

  const refresh = useCallback(async () => {
    setStatus(await fetchSessionAwarenessStatusFromBridge(useDashboardStore.getState().agySyncConfig.bridgeUrl));
  }, []);

  useEffect(() => void refresh(), [refresh]);

  const install = useCallback(
    async (clients?: SessionClientId[]) => {
      setBusy(true);
      const res = await installSessionAwarenessViaBridge(useDashboardStore.getState(), { clients });
      setBusy(false);
      if (!res) {
        openSetup();
        notify('Local bridge offline — copy the 1-line setup command or start `npm run agy-bridge` in Sync & Setup.');
        return;
      }
      setStatus(res.status);
      notify(describeInstall(res));
    },
    [notify, openSetup]
  );

  const uninstall = useCallback(async () => {
    setBusy(true);
    const res = await uninstallSessionAwarenessViaBridge({ bridgeUrl: useDashboardStore.getState().agySyncConfig.bridgeUrl });
    setBusy(false);
    if (!res) {
      notify('Local bridge offline — run `npm run setup-sessions -- --uninstall` to remove.');
      return;
    }
    setStatus(res.status);
    const failed = res.results.filter((r) => !r.ok);
    notify(failed.length > 0 ? `Could not disconnect ${failed.map((r) => `${r.client}: ${r.error}`).join(' · ')}` : 'Removed PoolDeck SessionStart hooks, MCP entries, and skills cleanly.');
  }, [notify]);

  const isOffered = !status?.allDetectedAware && (offer === 'always' || (offer === 'auto' && status !== null && status.detectedCount > 0));
  return useMemo(() => ({ status, busy, isOffered, setOffer, refresh, install, uninstall }), [status, busy, isOffered, refresh, install, uninstall]);
}
