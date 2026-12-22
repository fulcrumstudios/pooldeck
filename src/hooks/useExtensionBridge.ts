import { useEffect } from 'react';
import type { Notify } from '../components/ui/Toast';
import { useDashboardStore } from '../store/useDashboardStore';
import { broadcastSummaryToExtension, isExtensionHello, requestExtensionSyncNow, validateExtensionTelemetryMessage } from '../utils/extensionBridge';

/** Dragging a slider changes the numbers many times a second. The extension only needs the result. */
const SUMMARY_DELAY_MS = 1500;

/** Takes in what the browser extension reads on Google's pages, and keeps the numbers in its popup up to date. */
export function useExtensionBridge(notify: Notify): void {
  useEffect(() => {
    let connected = false;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const sendSummary = () => {
      clearTimeout(pending);
      pending = undefined;
      broadcastSummaryToExtension(useDashboardStore.getState());
    };

    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      if (isExtensionHello(ev.data)) {
        connected = true;
        sendSummary();
        return;
      }
      const telemetry = validateExtensionTelemetryMessage(ev.data);
      if (!telemetry) return;
      connected = true;
      const updated = useDashboardStore.getState().applyExtensionTelemetrySync(telemetry);
      if (updated > 0) notify(`Extension synced ${updated} live pool(s).`);
    };
    window.addEventListener('message', onMessage);

    const unsubscribe = useDashboardStore.subscribe((next, before) => {
      const changed = (['pools', 'poolFlags', 'creditTranches', 'selectedTier'] as const).some((key) => next[key] !== before[key]);
      if (connected && changed) pending ??= setTimeout(sendSummary, SUMMARY_DELAY_MS);
    });

    requestExtensionSyncNow();
    sendSummary();
    return () => {
      window.removeEventListener('message', onMessage);
      unsubscribe();
      clearTimeout(pending);
    };
  }, [notify]);
}
