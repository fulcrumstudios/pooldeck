import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  Cloud,
  Coins,
  Compass,
  DollarSign,
  Gift,
  LayoutGrid,
  Moon,
  Plus,
  RefreshCw,
  RotateCcw,
  Sliders,
  Smartphone,
  Sparkles,
  Sun,
  Wand2,
  X,
} from 'lucide-react';
import { CycleRadar } from './components/CycleRadar';
import { FeatureFinder } from './components/FeatureFinder';
import { LoadBalanceSummaryBanner } from './components/LoadBalanceSummaryBanner';
import { OnboardingModal } from './components/OnboardingModal';
import { PoolCard } from './components/PoolCard';
import { QuickLogModal } from './components/QuickLogModal';
import { ACCENT_STYLES } from './components/ui/AccentStyles';
import type { FeatureRoutingEntry } from './data/featureMap';
import { PLAN_TIERS, SPECS_LAST_VERIFIED, isTierAtLeast } from './data/plans';
import { useNow } from './hooks/useNow';
import { useDashboardStore } from './store/useDashboardStore';
import type { ActiveTab, DashboardState, PoolCategory } from './types/dashboard';
import {
  computePlanApiValueSummary,
  formatUsdCompact,
  formatUsdWhole,
} from './utils/apiValueEstimator';
import { calculatePlanRoi, computeCreditSummary } from './utils/creditLedger';
import { buildPoolDeckIcsCalendar, downloadIcsFile } from './utils/calendarExport';
import {
  fetchLiveAgyUsageFromBridge,
  probeAndFetchLiveAgyUsage,
} from './utils/agyUsageParser';
import { clearBridgePoolFlags, syncLocalBridgeTelemetry } from './utils/bridgeTelemetry';
import {
  broadcastSummaryToExtension,
  requestExtensionSyncNow,
  validateExtensionTelemetryMessage,
} from './utils/extensionBridge';
import {
  fetchLocalProjectSignalsFromBridge,
  fetchMultiProviderUsageFromBridge,
  postMetaPatchToBridge,
  postMetaRollbackToBridge,
  postOutcomeEventToBridge,
  syncLivingWorkflowsToBridge,
} from './utils/multiProviderBridge';
import { generateNextMoveCards } from './utils/nextMovesEngine';

const NextMovesView = lazy(() =>
  import('./components/NextMovesView').then((m) => ({ default: m.NextMovesView }))
);
const AiAdvisorView = lazy(() =>
  import('./components/AiAdvisorView').then((m) => ({ default: m.AiAdvisorView }))
);
const CreditsAndRoiView = lazy(() =>
  import('./components/CreditsAndRoiView').then((m) => ({ default: m.CreditsAndRoiView }))
);
const PerksAndFamilyView = lazy(() =>
  import('./components/PerksAndFamilyView').then((m) => ({ default: m.PerksAndFamilyView }))
);
const GoogleHubView = lazy(() =>
  import('./components/GoogleHubView').then((m) => ({ default: m.GoogleHubView }))
);
const IntegrationsView = lazy(() =>
  import('./components/IntegrationsView').then((m) => ({ default: m.IntegrationsView }))
);
const PhoneSyncModal = lazy(() =>
  import('./components/PhoneSyncModal').then((m) => ({ default: m.PhoneSyncModal }))
);
const GeminiSelfAuditModal = lazy(() =>
  import('./components/GeminiSelfAuditModal').then((m) => ({ default: m.GeminiSelfAuditModal }))
);
import { detectUnverifiedDashboardGaps } from './utils/geminiSelfAudit';
import {
  fetchDriveStorageQuotaWithToken,
  fetchLiveCloudMonitoringUsage,
  getActiveGoogleSession,
  GOOGLE_SCOPES,
  onGoogleSessionChange,
  syncStateWithDriveAppData,
} from './utils/googleOAuth';
import {
  formatCountdown,
  formatGb,
  getPoolResetInfo,
} from './utils/resetTimers';
import { decodeSnapshotFromHashValue, mergeSnapshotIntoLocalState } from './utils/syncLink';

/** Auto-reset evaluation cadence (independent of any render clock). */
const AUTO_RESET_CHECK_MS = 15_000;

const NAV_ITEMS: Array<{ id: ActiveTab; label: string; icon: typeof LayoutGrid }> = [
  { id: 'overview', label: 'Pool Deck', icon: LayoutGrid },
  { id: 'next_moves', label: 'Next Moves', icon: Wand2 },
  { id: 'advisor', label: 'AI Optimizer', icon: Sparkles },
  { id: 'credits', label: 'Credits & ROI', icon: Coins },
  { id: 'perks', label: 'Perks & Family', icon: Gift },
  { id: 'hub', label: 'Google Hub', icon: Compass },
  { id: 'integrations', label: 'Integrations & Data', icon: Sliders },
];

const CATEGORY_FILTERS: Array<{ id: 'all' | PoolCategory; label: string }> = [
  { id: 'all', label: 'All Pools' },
  { id: 'compute', label: 'Compute' },
  { id: 'developer', label: 'Developer' },
  { id: 'creative', label: 'Creative' },
  { id: 'storage', label: 'Storage' },
  { id: 'labs', label: 'Labs & Workspace' },
];

export default function App() {
  // Shallow-compare top-level fields so no-op store writes don't re-render the whole tree
  const store = useDashboardStore(useShallow((s) => s));
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [categoryFilter, setCategoryFilter] = useState<'all' | PoolCategory>('all');
  const [poolSearch, setPoolSearch] = useState('');
  const [selectedFeature, setSelectedFeature] = useState<FeatureRoutingEntry | null>(null);
  const [filterDeckToFeature, setFilterDeckToFeature] = useState(false);
  const [balanceBannerDismissed, setBalanceBannerDismissed] = useState(false);
  const [highlightedPoolId, setHighlightedPoolId] = useState<string | null>(null);
  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [quickLogOpen, setQuickLogOpen] = useState(false);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [geminiAuditOpen, setGeminiAuditOpen] = useState(false);
  const [extensionConnected, setExtensionConnected] = useState(false);
  const [, setAuthSessionTick] = useState(0);
  const [refreshingPoolId, setRefreshingPoolId] = useState<string | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [syncingMultiProvider, setSyncingMultiProvider] = useState(false);
  const [toast, setToast] = useState<{ message: string; undo?: () => void } | null>(null);
  const [pendingSnapshot, setPendingSnapshot] = useState<DashboardState | null>(null);
  // Minute-resolution clock for derived summaries; per-second countdowns tick inside their own leaf components
  const now = useNow(60_000);

  const showToast = (message: string, undo?: () => void) => {
    setToast({ message, undo });
  };

  const handleRefreshPool = async (poolId: string) => {
    const currentNow = new Date();
    const pool = store.pools[poolId];
    if (!pool) return;

    // Live Antigravity pools pull exact fractions & ISO reset times from the official `agy usage --json` local bridge when running
    if (poolId === 'antigravity' || poolId === 'antigravity-partner') {
      setRefreshingPoolId(poolId);
      try {
        const agySnap = await fetchLiveAgyUsageFromBridge(store.agySyncConfig?.bridgeUrl);
        store.applyAgyUsageSync(agySnap, 'agy_cli_live');
        showToast(`Live synced Antigravity: ${agySnap.rawSummary}`);
      } catch {
        const refilled = store.runAutoResets(currentNow);
        showToast(
          refilled > 0
            ? `Refilled ${refilled} expired timer(s). Start \`npm run agy-bridge\` in Integrations & Data for live Antigravity sync.`
            : 'Antigravity has no browser API — start `npm run agy-bridge`, paste `agy usage --json`, or upload a phone screenshot in Integrations & Data.'
        );
      } finally {
        setRefreshingPoolId(null);
      }
      return;
    }

    // Live API-backed pools pull directly from Google when an active in-memory OAuth session exists
    if (poolId === 'google-one-storage' || poolId === 'cloud-credits') {
      const session = getActiveGoogleSession();
      if (!session) {
        setActiveTab('integrations');
        showToast(
          `Sign in with Google to live-refresh ${pool.shortName} (takes 1 click once connected).`
        );
        return;
      }
      setRefreshingPoolId(poolId);
      try {
        if (poolId === 'google-one-storage') {
          const quota = await fetchDriveStorageQuotaWithToken(session.accessToken);
          store.applyDriveQuotaSync(quota);
          showToast(`Refreshed live Google Drive storage: ${formatGb(quota.usedGb)} used.`);
        } else {
          const projId = store.googleLiveSync?.gcpProjectId?.trim();
          if (!projId) {
            setActiveTab('integrations');
            showToast('Select a GCP Project ID to live-refresh Gemini API telemetry.');
          } else {
            const snap = await fetchLiveCloudMonitoringUsage(session.accessToken, projId);
            store.applyCloudMonitoringSnapshot(snap);
            showToast(
              `Refreshed live Cloud Monitoring: ${snap.geminiApiRequests24h} Gemini API reqs (24h).`
            );
          }
        }
      } catch (err) {
        showToast(
          err instanceof Error ? `Refresh failed: ${err.message}` : 'Live Google refresh failed.'
        );
      } finally {
        setRefreshingPoolId(null);
      }
      return;
    }

    // Honest timer check for manual consumer pools (never wipes credits & never pretends Google API synced!)
    const refilledCount = store.runAutoResets(currentNow);
    if (refilledCount > 0) {
      showToast(`Refreshed — ${refilledCount} pool(s) crossed their reset window and refilled.`);
      return;
    }
    const resetInfo = getPoolResetInfo(pool, store.billingDayOfMonth, currentNow);
    const msLeft = resetInfo.primaryResetAt
      ? resetInfo.primaryResetAt.getTime() - currentNow.getTime()
      : null;
    showToast(
      msLeft !== null && msLeft > 0
        ? `Checked ${pool.shortName} timer (next auto-refill in ${formatCountdown(msLeft, true)}). Manual consumer pool — Google has no public API.`
        : `Checked ${pool.shortName} timer. Manual consumer pool — Google has no public API.`
    );
  };

  const handleRefreshAll = async () => {
    const currentNow = new Date();
    setRefreshingAll(true);
    try {
      const refilled = store.runAutoResets(currentNow);
      const session = getActiveGoogleSession();
      const parts: string[] = [];
      if (refilled > 0) parts.push(`${refilled} timer(s) refilled`);

      // 2-phase bridge probe: instant <700ms skip if offline, generous 12s timeout when running
      try {
        const agySnap = await probeAndFetchLiveAgyUsage(store.agySyncConfig?.bridgeUrl);
        if (agySnap) {
          store.applyAgyUsageSync(agySnap, 'agy_cli_live');
          parts.push(`Antigravity (${agySnap.rawSummary})`);
          const [multiRes, projRes] = await Promise.all([
            fetchMultiProviderUsageFromBridge(store.agySyncConfig?.bridgeUrl, false),
            fetchLocalProjectSignalsFromBridge(store.agySyncConfig?.bridgeUrl),
          ]);
          if (multiRes) {
            const extUpdated = store.applyMultiProviderTelemetry(multiRes);
            if (extUpdated > 0) parts.push(`Codex/Claude (${extUpdated})`);
          }
          if (projRes && projRes.projects.length > 0) {
            store.setLocalProjectSignals(projRes.projects);
            parts.push(`${projRes.projects.length} local repos`);
          }
        }
        const hubMerged = await syncLocalBridgeTelemetry(
          useDashboardStore.getState(),
          store.agySyncConfig?.bridgeUrl
        );
        if (hubMerged) {
          const mcpUpdates = store.applyBridgeTelemetryMerge(hubMerged);
          if (mcpUpdates > 0) parts.push(`Local MCP Hub (${mcpUpdates} update${mcpUpdates === 1 ? '' : 's'})`);
        }
      } catch {
        // Local agy-bridge is optional — skip cleanly if unavailable
      }

      if (session) {
        try {
          const quota = await fetchDriveStorageQuotaWithToken(session.accessToken);
          store.applyDriveQuotaSync(quota);
          parts.push(`Drive (${formatGb(quota.usedGb)})`);
        } catch {
          // Ignore if Drive scope wasn't granted
        }
        const projId = store.googleLiveSync?.gcpProjectId?.trim();
        if (projId) {
          try {
            const snap = await fetchLiveCloudMonitoringUsage(session.accessToken, projId);
            store.applyCloudMonitoringSnapshot(snap);
            parts.push(`Gemini API (${snap.geminiApiRequests24h}/24h)`);
          } catch {
            // Ignore if Monitoring scope wasn't granted
          }
        }
        if (session.scopes.includes(GOOGLE_SCOPES.driveAppData)) {
          try {
            const latestState = useDashboardStore.getState();
            const cloudRes = await syncStateWithDriveAppData(
              session.accessToken,
              latestState,
              'smart'
            );
            if (cloudRes.direction === 'pulled' && cloudRes.cloudState) {
              store.applyCloudSyncedState(cloudRes.cloudState, cloudRes.syncedAt);
              parts.push('Pulled Drive Cloud');
            } else if (cloudRes.direction === 'pushed') {
              store.setCloudSyncTimestamp(cloudRes.syncedAt);
              parts.push('Saved to Drive Cloud');
            }
          } catch {
            // Non-fatal if AppData sync fails
          }
        }
      }

      showToast(
        parts.length > 0
          ? `Live synced: ${parts.join(' · ')}`
          : 'Checked auto-reset timers. No live sync active — start `npm run agy-bridge` for Antigravity or connect Google OAuth in Integrations & Data.'
      );
    } finally {
      setRefreshingAll(false);
    }
  };

  // Listen for Companion Chrome Extension (MV3) live telemetry messages on same-window origin
  useEffect(() => {
    const handleExtMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'POOLDECK_EXT_HELLO_V1') {
        setExtensionConnected(true);
        const curState = useDashboardStore.getState();
        const gapCount = detectUnverifiedDashboardGaps(curState, new Date()).gaps.length;
        broadcastSummaryToExtension(curState, gapCount, new Date());
        return;
      }

      if (data.type === 'POOLDECK_EXT_TELEMETRY_V1') {
        setExtensionConnected(true);
        const validated = validateExtensionTelemetryMessage(data);
        if (validated && validated.observations.length > 0) {
          const applied = useDashboardStore.getState().applyExtensionTelemetrySync(validated);
          if (applied > 0) {
            showToast(
              `Chrome Extension synced ${applied} pool${applied === 1 ? '' : 's'} (${validated.observations
                .map((o) => o.poolId)
                .join(', ')}).`
            );
          }
        }
      }
    };

    window.addEventListener('message', handleExtMessage);
    requestExtensionSyncNow();
    return () => window.removeEventListener('message', handleExtMessage);
  }, []);

  // Broadcast sanitized summary back to extension toolbar mini-HUD whenever key state updates
  useEffect(() => {
    if (!extensionConnected) return;
    const gapCount = detectUnverifiedDashboardGaps(store, now).gaps.length;
    broadcastSummaryToExtension(store, gapCount, now);
  }, [extensionConnected, store.stateUpdatedAt, store.selectedTier]);

  // Sync dark/light class on root HTML
  useEffect(() => {
    document.documentElement.classList.toggle('dark', store.theme === 'dark');
  }, [store.theme]);

  // Support zero-friction public demo deep-link (`?demo=1` or `#demo`, optional `&tab=credits|advisor`)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const searchParams = new URLSearchParams(window.location.search);
    const rawHash = window.location.hash.replace(/^#/, '');
    const wantsDemo = searchParams.get('demo') === '1' || rawHash === 'demo';
    const requestedTab = searchParams.get('tab') as ActiveTab | null;

    if (wantsDemo) {
      const cur = useDashboardStore.getState();
      // Never overwrite a returning user's real personal data — only auto-load demo on fresh visit or existing demo
      if (!cur.onboarded || cur.isDemoData) {
        cur.loadDemoProfile({ apiValueMode: true });
      } else {
        cur.setValueDisplayMode('api_value');
      }
      if (
        requestedTab &&
        ['overview', 'next_moves', 'advisor', 'credits', 'perks', 'hub', 'integrations'].includes(requestedTab)
      ) {
        setActiveTab(requestedTab);
      }
      if (searchParams.has('demo') || searchParams.has('tab')) {
        searchParams.delete('demo');
        searchParams.delete('tab');
        const nextSearch = searchParams.toString();
        const nextUrl =
          window.location.pathname + (nextSearch ? `?${nextSearch}` : '') +
          (rawHash === 'demo' ? '' : window.location.hash);
        window.history.replaceState(null, '', nextUrl);
      }
      return;
    }

    if (!rawHash) return;
    const params = new URLSearchParams(rawHash);

    const snapshotRaw = params.get('snapshot')?.trim();
    if (snapshotRaw) {
      // Clear the hash immediately so a reload never re-triggers the import prompt
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      // Never overwrite local state on page load — stage it and require explicit confirmation
      void decodeSnapshotFromHashValue(snapshotRaw)
        .then(setPendingSnapshot)
        .catch(() => {
          setToast({ message: 'Could not decode PoolDeck QR snapshot link.' });
        });
      return;
    }

    const clientId = params.get('oauth_client_id')?.trim();
    const projectId = params.get('gcp_project_id')?.trim();
    const openSync = params.get('open_sync') === '1';
    const openGeminiAudit = params.get('open_gemini_audit') === '1';
    if (openGeminiAudit) {
      setGeminiAuditOpen(true);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      return;
    }
    if (clientId || projectId || openSync) {
      if (clientId || projectId) {
        useDashboardStore.getState().updateGoogleLiveSyncConfig({
          ...(clientId ? { oauthClientId: clientId } : {}),
          ...(projectId ? { gcpProjectId: projectId } : {}),
        });
      }
      if (openSync) {
        setSyncModalOpen(true);
        setToast({
          message: 'Phone setup ready — tap Sign in with Google to pull your PC dashboard.',
        });
      } else {
        setActiveTab('integrations');
        setToast({ message: 'Pre-filled your Google OAuth Client ID & GCP Project ID locally.' });
      }
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }, []);

  // Opt-in 5-minute background Auto-Sync (polls local agy-bridge + pushes to Drive AppData when signed in)
  useEffect(() => {
    if (!store.autoSyncEnabled) return;
    const runSilentAutoSync = async () => {
      const latest = useDashboardStore.getState();
      try {
        const agySnap = await probeAndFetchLiveAgyUsage(latest.agySyncConfig?.bridgeUrl);
        if (agySnap) {
          latest.applyAgyUsageSync(agySnap, 'agy_cli_live');
        }
      } catch {
        // Ignore when bridge offline
      }
      const activeSession = getActiveGoogleSession();
      if (activeSession && activeSession.scopes.includes(GOOGLE_SCOPES.driveAppData)) {
        try {
          const fresh = useDashboardStore.getState();
          const res = await syncStateWithDriveAppData(activeSession.accessToken, fresh, 'smart');
          if (res.direction === 'pulled' && res.cloudState) {
            fresh.applyCloudSyncedState(res.cloudState, res.syncedAt);
          } else if (res.direction === 'pushed') {
            fresh.setCloudSyncTimestamp(res.syncedAt);
          }
        } catch {
          // Non-fatal
        }
      }
    };
    const timer = window.setInterval(() => {
      void runSilentAutoSync();
    }, 5 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [store.autoSyncEnabled]);

  // Auto-dismiss toast
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Auto-reset evaluation (no per-second App re-render — countdown leaves own their 1s clocks)
  useEffect(() => {
    const initialCount = useDashboardStore.getState().runAutoResets(new Date());
    if (initialCount > 0) {
      setToast({ message: `${initialCount} usage pool(s) automatically refilled.` });
    }

    const interval = window.setInterval(() => {
      const currentStore = useDashboardStore.getState();
      const count = currentStore.runAutoResets(new Date());
      if (count === 0) return;
      setToast({ message: `${count} usage pool(s) automatically refilled.` });
      if (
        currentStore.refillAlertsEnabled &&
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted'
      ) {
        const latestLogs = useDashboardStore.getState().usageLogs.slice(0, count);
        const names = latestLogs.map((l) => l.poolName).join(', ');
        try {
          new Notification('PoolDeck: Usage Pool Refilled', {
            body: names
              ? `${names} returned to 100% capacity.`
              : `${count} usage pool(s) automatically refilled.`,
          });
        } catch {
          // Ignore browser environments without Notification constructor support
        }
      }
    }, AUTO_RESET_CHECK_MS);

    return () => window.clearInterval(interval);
  }, []);

  // Prompt re-auth when the in-memory Google token expires (instead of failing silently later)
  useEffect(
    () =>
      onGoogleSessionChange((change) => {
        setAuthSessionTick((n) => n + 1);
        if (change === 'expired') {
          setToast({ message: 'Google sign-in expired — open Sign In / Phone to reconnect live sync.' });
        }
      }),
    []
  );

  // Global keyboard shortcut: Q opens Quick Log
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isEditing) return;

      if (e.key.toLowerCase() === 'q' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (store.onboarded && !planModalOpen) {
          e.preventDefault();
          setQuickLogOpen((v) => !v);
        }
      } else if (e.key === 'Escape') {
        setQuickLogOpen(false);
        setSyncModalOpen(false);
        if (store.onboarded) setPlanModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [store.onboarded, planModalOpen]);

  const orderedPools = useMemo(
    () =>
      store.poolOrder
        .map((id) => store.pools[id])
        .filter((p): p is NonNullable<typeof p> => Boolean(p)),
    [store.poolOrder, store.pools]
  );

  const visiblePools = useMemo(
    () =>
      orderedPools.filter((p) => {
        if (!p.visible) return false;
        if (filterDeckToFeature && selectedFeature) {
          const matchesSelected = selectedFeature.routes.some((r) => r.poolId === p.id);
          if (!matchesSelected) return false;
        }
        if (categoryFilter !== 'all' && p.category !== categoryFilter) return false;
        if (!poolSearch.trim() || selectedFeature) return true;
        const q = poolSearch.toLowerCase();
        return (
          p.name.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          p.tierHighlight.toLowerCase().includes(q) ||
          (p.includedModels ?? []).some((m) => m.toLowerCase().includes(q))
        );
      }),
    [orderedPools, filterDeckToFeature, selectedFeature, categoryFilter, poolSearch]
  );

  const tierSpec = PLAN_TIERS[store.selectedTier];
  const tierAccent = ACCENT_STYLES[tierSpec.badgeColor];
  const vault = computeCreditSummary(store.creditTranches, now);
  const roi = calculatePlanRoi(store, now);
  const valueDisplayMode = store.valueDisplayMode ?? 'usage';
  const apiValueSummary = useMemo(
    () => computePlanApiValueSummary(store, now),
    [store, now]
  );
  const apiBreakdownByPoolId = useMemo(
    () => new Map(apiValueSummary.poolBreakdowns.map((b) => [b.poolId, b])),
    [apiValueSummary.poolBreakdowns]
  );
  const nextMovesPreview = useMemo(() => generateNextMoveCards(store, now), [store, now]);

  const handleSyncMultiProviderAndProjects = async () => {
    setSyncingMultiProvider(true);
    try {
      const [multiRes, projRes] = await Promise.all([
        fetchMultiProviderUsageFromBridge(store.agySyncConfig?.bridgeUrl, true),
        fetchLocalProjectSignalsFromBridge(store.agySyncConfig?.bridgeUrl),
      ]);
      const notes: string[] = [];
      if (multiRes) {
        const count = store.applyMultiProviderTelemetry(multiRes);
        if (count > 0) notes.push(`synced ${count} external provider pool${count === 1 ? '' : 's'}`);
      }
      if (projRes && projRes.projects.length > 0) {
        store.setLocalProjectSignals(projRes.projects);
        notes.push(`scanned ${projRes.projects.length} local repo${projRes.projects.length === 1 ? '' : 's'}`);
      }
      if (notes.length > 0) {
        showToast(`Local Bridge: ${notes.join(' · ')}.`);
      } else {
        showToast(
          'Local bridge offline or no repos configured — start `npm run agy-bridge` locally or sync GitHub repos in AI Optimizer.'
        );
      }
    } finally {
      setSyncingMultiProvider(false);
    }
  };

  const confirmSnapshotImport = () => {
    if (!pendingSnapshot) return;
    const current = useDashboardStore.getState();
    current.importBackupState(mergeSnapshotIntoLocalState(current, pendingSnapshot));
    setPendingSnapshot(null);
    setActiveTab('overview');
    showToast('Imported PoolDeck snapshot — your local API keys, OAuth & bridge settings were kept.');
  };

  const pendingPerksCount = store.perks.filter(
    (p) => isTierAtLeast(store.selectedTier, p.minTier) && !p.completed
  ).length;

  const focusPool = (poolId: string) => {
    setActiveTab('overview');
    setCategoryFilter('all');
    setHighlightedPoolId(poolId);
    window.setTimeout(() => {
      document
        .getElementById(`pool-card-${poolId}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
    window.setTimeout(() => setHighlightedPoolId(null), 2200);
  };

  return (
    <div className="min-h-screen ambient-hero flex flex-col">
      {/* Clean, Minimal Top Header (2 clean rows on phones, 1 row on tablet/desktop — zero overlap) */}
      <header className="sticky top-0 z-30 border-b border-hairline bg-[var(--bg-canvas)]/90 backdrop-blur-md">
        <div className="mx-auto max-w-[1440px] px-3 sm:px-6 py-2 sm:py-0 sm:h-14 flex flex-wrap sm:flex-nowrap items-center justify-between gap-x-2 gap-y-2 sm:gap-3">
          {/* Group 1: Brand */}
          <div className="order-1 flex items-center gap-2 shrink-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 via-emerald-400 to-amber-400 p-[2px] shadow-sm">
              <div className="flex h-full w-full items-center justify-center rounded-[9px] bg-slate-950 text-white font-mono-tabular text-[11px] font-extrabold">
                PD
              </div>
            </div>
            <h1 className="text-sm sm:text-base font-extrabold tracking-tight text-ink whitespace-nowrap shrink-0">
              PoolDeck
            </h1>
          </div>

          {/* Group 2: Tier Pill + API $ Value Toggle (clean 2nd strip on mobile, inline next to brand on sm+) */}
          <div className="order-3 sm:order-2 w-full sm:w-auto sm:mr-auto flex items-center gap-1.5 sm:gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setPlanModalOpen(true)}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap shrink-0 transition hover:opacity-85 cursor-pointer ${tierAccent.badge}`}
              title="Click to switch Google AI tier"
            >
              {tierSpec.shortName}
            </button>
            <button
              type="button"
              onClick={() => {
                const nextMode = valueDisplayMode === 'api_value' ? 'usage' : 'api_value';
                store.setValueDisplayMode(nextMode);
                showToast(
                  nextMode === 'api_value'
                    ? `API $ Value Mode ON — up to ${formatUsdWhole(apiValueSummary.totalIncludedMonthlyCeilingUsd)}/mo included (${apiValueSummary.totalCeilingMultiplier.toFixed(0)}x plan price).`
                    : 'Switched back to standard usage % & credits view.'
                );
              }}
              aria-pressed={valueDisplayMode === 'api_value'}
              aria-label="Toggle API list-price dollar value mode"
              title={`Show what your ${tierSpec.shortName} usage is worth at API list prices (SemiAnalysis benchmark: up to ${formatUsdWhole(apiValueSummary.totalIncludedMonthlyCeilingUsd)}/mo)`}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap shrink-0 transition cursor-pointer ${
                valueDisplayMode === 'api_value'
                  ? 'border-amber-500/50 bg-amber-500/18 text-amber-700 dark:text-amber-300 shadow-sm shadow-amber-500/15'
                  : 'border-hairline surface-card text-ink-secondary hover:text-ink hover:border-amber-500/40'
              }`}
            >
              <DollarSign className="h-3 w-3 text-amber-500 shrink-0" />
              <span className="sm:hidden lg:inline">
                {valueDisplayMode === 'api_value'
                  ? `API Value: ${formatUsdCompact(apiValueSummary.totalIncludedMonthlyCeilingUsd)}/mo`
                  : 'API $ Value'}
              </span>
              <span className="hidden sm:inline lg:hidden">
                {valueDisplayMode === 'api_value'
                  ? `${formatUsdCompact(apiValueSummary.totalIncludedMonthlyCeilingUsd)}/mo`
                  : 'API $'}
              </span>
            </button>
          </div>

          {/* Group 3: Right Controls (Sync/Sign-In, Refresh, Quick Log, Theme) */}
          <div className="order-2 sm:order-3 flex items-center gap-1.5 sm:gap-2 shrink-0">
            {(() => {
              const liveSession = getActiveGoogleSession();
              return (
                <button
                  type="button"
                  onClick={() => setSyncModalOpen(true)}
                  title="Sign in with Google for PC ↔ Phone cloud sync or open a Zero-Login Phone QR code"
                  aria-label="Sync PC and Phone"
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-2 sm:px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                    liveSession
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
                      : 'border-hairline surface-card text-ink-secondary hover:text-ink hover:border-strong'
                  }`}
                >
                  {liveSession ? (
                    <>
                      <Cloud className="h-3.5 w-3.5 text-emerald-500" />
                      <span className="hidden lg:inline">Synced</span>
                    </>
                  ) : (
                    <>
                      <Smartphone className="h-3.5 w-3.5 text-blue-500" />
                      <span className="hidden lg:inline">Sign In / Phone</span>
                    </>
                  )}
                </button>
              );
            })()}

            <button
              type="button"
              onClick={() => void handleRefreshAll()}
              disabled={refreshingAll}
              title="Refresh all pool timers, Antigravity CLI bridge, and connected Google APIs"
              aria-label="Refresh all pools"
              className="inline-flex items-center gap-1.5 rounded-xl border border-hairline surface-card px-2 sm:px-2.5 py-1.5 text-xs font-semibold text-ink-secondary hover:text-ink hover:border-strong disabled:opacity-50 transition cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshingAll ? 'animate-spin text-blue-500' : ''}`} />
              <span className="hidden lg:inline">Refresh</span>
            </button>

            <button
              type="button"
              onClick={() => setQuickLogOpen(true)}
              aria-label="Quick Log usage"
              className="inline-flex items-center gap-1 sm:gap-1.5 rounded-xl bg-blue-600 px-2.5 sm:px-3 py-1.5 text-xs font-bold text-white whitespace-nowrap shadow-sm shadow-blue-600/25 hover:bg-blue-500 transition cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="sm:hidden">Log</span>
              <span className="hidden sm:inline">Quick Log</span>
              <kbd className="hidden sm:inline rounded bg-blue-700/70 px-1 py-0.2 font-mono-tabular text-[10px]">
                Q
              </kbd>
            </button>

            <button
              type="button"
              onClick={store.toggleTheme}
              aria-label={`Switch to ${store.theme === 'dark' ? 'light' : 'dark'} mode`}
              className="flex h-8 w-8 items-center justify-center rounded-xl surface-card text-ink-secondary hover:text-ink transition cursor-pointer"
            >
              {store.theme === 'dark' ? (
                <Sun className="h-4 w-4 text-amber-400" />
              ) : (
                <Moon className="h-4 w-4 text-slate-700" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Layout */}
      <div className="mx-auto w-full max-w-[1440px] flex-1 px-4 sm:px-6 py-5 flex flex-col lg:flex-row gap-6">
        {/* Sidebar Navigation (Desktop) / Horizontal Scroll Rail (Mobile) */}
        <aside className="lg:w-56 shrink-0">
          <nav
            aria-label="Primary navigation"
            className="flex lg:flex-col gap-1.5 overflow-x-auto pb-1 lg:pb-0 lg:sticky lg:top-22"
          >
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              const badge =
                item.id === 'next_moves' && nextMovesPreview.topCards.length > 0
                  ? String(nextMovesPreview.topCards.length)
                  : item.id === 'credits' && vault.unclaimedUsd > 0
                    ? `$${vault.unclaimedUsd.toFixed(0)}`
                    : item.id === 'perks' && pendingPerksCount > 0
                      ? String(pendingPerksCount)
                      : null;

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex items-center justify-between gap-2.5 rounded-xl px-3.5 py-2.5 text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                    active
                      ? 'bg-blue-600 text-white shadow-md shadow-blue-600/20'
                      : 'surface-card text-ink-secondary hover:text-ink hover:border-strong'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="h-4 w-4 shrink-0" />
                    {item.label}
                  </span>
                  {badge && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 font-mono-tabular text-[10px] font-bold ${
                        active
                          ? 'bg-white/20 text-white'
                          : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}

            {/* Compact ROI & API Value summary card in Desktop Sidebar */}
            <div className="hidden lg:block mt-4 surface-card rounded-2xl p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-1 text-[11px]">
                <span className="font-semibold text-ink-muted">
                  {valueDisplayMode === 'api_value' ? 'API Value Pace' : 'Monthly Value'}
                </span>
                <span
                  className={`font-mono-tabular font-bold ${
                    valueDisplayMode === 'api_value' ? 'text-amber-500' : 'text-emerald-500'
                  }`}
                >
                  {valueDisplayMode === 'api_value'
                    ? `${apiValueSummary.totalCeilingMultiplier > 0 ? `${apiValueSummary.totalCeilingMultiplier.toFixed(0)}x` : 'Free'} max`
                    : `${roi.coveragePct}%`}
                </span>
              </div>

              {valueDisplayMode === 'api_value' ? (
                <>
                  <div className="font-mono-tabular text-sm font-extrabold text-amber-600 dark:text-amber-300">
                    ~{formatUsdCompact(apiValueSummary.realizedMonthlyPaceUsd)}
                    <span className="text-[11px] font-normal text-ink-muted">
                      /mo · {apiValueSummary.realizedMultiplier.toFixed(1)}x
                    </span>
                  </div>
                  <div className="text-[10px] text-ink-muted font-mono-tabular">
                    Up to {formatUsdWhole(apiValueSummary.totalIncludedMonthlyCeilingUsd)}/mo included
                  </div>
                  <div className="h-1.5 w-full rounded-full surface-subtle overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-amber-500 to-emerald-400 transition-all duration-300"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.max(
                            6,
                            Math.round(
                              (apiValueSummary.realizedMonthlyPaceUsd /
                                Math.max(1, apiValueSummary.totalIncludedMonthlyCeilingUsd)) *
                                100
                            )
                          )
                        )}%`,
                      }}
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="font-mono-tabular text-sm font-bold text-ink">
                    ${roi.totalRealizedMonthlyValueUsd.toFixed(0)}{' '}
                    <span className="text-[11px] font-normal text-ink-muted">
                      / ${roi.effectiveMonthlyCostUsd.toFixed(2)}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full surface-subtle overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-blue-500 to-emerald-400 transition-all duration-300"
                      style={{ width: `${Math.min(100, roi.coveragePct)}%` }}
                    />
                  </div>
                  {apiValueSummary.totalCeilingMultiplier > 0 && (
                    <button
                      type="button"
                      onClick={() => store.setValueDisplayMode('api_value')}
                      className="w-full rounded-lg border border-amber-500/25 bg-amber-500/8 px-2 py-1 text-left text-[10px] font-bold text-amber-700 dark:text-amber-300 hover:bg-amber-500/15 transition cursor-pointer"
                    >
                      API ceiling: {formatUsdCompact(apiValueSummary.totalIncludedMonthlyCeilingUsd)}/mo ({apiValueSummary.totalCeilingMultiplier.toFixed(0)}x) →
                    </button>
                  )}
                </>
              )}

              <button
                type="button"
                onClick={() => setActiveTab('credits')}
                className="w-full pt-0.5 text-left text-[11px] font-semibold text-blue-500 hover:underline cursor-pointer"
              >
                Inspect ROI &amp; API value →
              </button>
            </div>
          </nav>
        </aside>

        {/* Active View Panel */}
        <main className="flex-1 min-w-0 space-y-5">
          {activeTab === 'overview' && (
            <>
              {store.isDemoData && (
                <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="text-ink">
                    <span className="font-bold text-amber-700 dark:text-amber-300">
                      Sample Demo Data Active:
                    </span>{' '}
                    <span className="text-ink-secondary">
                      These pool percentages are placeholder demo numbers — not your live account.
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setActiveTab('integrations')}
                      className="rounded-lg bg-emerald-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-emerald-500 cursor-pointer"
                    >
                      Sync Real Antigravity
                    </button>
                    <button
                      type="button"
                      onClick={() => setPlanModalOpen(true)}
                      className="rounded-lg border border-hairline surface-card px-3 py-1 text-[11px] font-semibold text-ink hover:border-strong cursor-pointer"
                    >
                      Switch to My Plan
                    </button>
                  </div>
                </div>
              )}

              {/* Compact Unified Search & Feature Finder */}
              <FeatureFinder
                state={store}
                selectedTier={store.selectedTier}
                pools={store.pools}
                billingDayOfMonth={store.billingDayOfMonth}
                creditTranches={store.creditTranches}
                monitoringSnapshot={store.googleLiveSync?.monitoringSnapshot ?? null}
                activeFeatureId={selectedFeature?.id ?? null}
                filterDeckToFeature={filterDeckToFeature}
                onToggleFilterDeck={() => setFilterDeckToFeature((v) => !v)}
                onSelectFeature={(entry) => {
                  setSelectedFeature(entry);
                  if (!entry) setFilterDeckToFeature(false);
                }}
                onSearchQueryChange={(q) => setPoolSearch(q)}
                onJumpToPool={focusPool}
                onOpenLiveSync={() => setActiveTab('integrations')}
              />

              {/* Slim Cycle Radar & Load-Balance Strip */}
              <CycleRadar
                pools={orderedPools}
                billingDayOfMonth={store.billingDayOfMonth}
                creditTranches={store.creditTranches}
                onSelectPool={focusPool}
                onOpenCredits={() => setActiveTab('credits')}
                onExportCalendar={() => {
                  const { icsContent, eventCount } = buildPoolDeckIcsCalendar(store, new Date());
                  downloadIcsFile(icsContent);
                  showToast(
                    `Downloaded ${eventCount} calendar reminder(s) (.ics) — import into Google or Apple Calendar.`
                  );
                }}
              />

              {!balanceBannerDismissed && (
                <LoadBalanceSummaryBanner
                  state={store}
                  now={now}
                  onOpenOptimizer={() => setActiveTab('advisor')}
                  onDismiss={() => setBalanceBannerDismissed(true)}
                />
              )}

              {/* Understated 1-Line Next Moves Opportunity Strip (keeps Pool Deck pristine!) */}
              {nextMovesPreview.topCards.length > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveTab('next_moves')}
                  className="w-full text-left rounded-2xl border border-blue-500/25 bg-blue-500/6 hover:bg-blue-500/12 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs transition cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="inline-flex items-center gap-1 rounded-full bg-blue-600 px-2 py-0.5 font-mono-tabular text-[10px] font-bold text-white shrink-0">
                      <Wand2 className="h-2.5 w-2.5" />
                      {nextMovesPreview.topCards.length} Next Move{nextMovesPreview.topCards.length === 1 ? '' : 's'}
                    </span>
                    <span className="font-semibold text-ink truncate">
                      {nextMovesPreview.topCards[0].title}
                    </span>
                    <span className="hidden md:inline text-[11px] text-ink-muted shrink-0">
                      · {nextMovesPreview.topCards[0].targetAgentLabel}
                    </span>
                  </div>
                  <span className="font-bold text-blue-500 shrink-0 text-[11px]">
                    Open Prompt Cards →
                  </span>
                </button>
              )}

              {/* Compact Category Tabs */}
              <div className="flex flex-wrap items-center gap-1.5">
                {CATEGORY_FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setCategoryFilter(f.id)}
                    className={`rounded-xl px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                      categoryFilter === f.id
                        ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-950'
                        : 'surface-card text-ink-secondary hover:text-ink'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              {/* Pool Cards Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {visiblePools.map((pool) => {
                  const matchedByFeature = selectedFeature?.routes.some(
                    (r) => r.poolId === pool.id
                  );
                  return (
                    <PoolCard
                      key={pool.id}
                      pool={pool}
                      billingDayOfMonth={store.billingDayOfMonth}
                      familySharingEnabled={store.familySharingEnabled}
                      creditTranches={store.creditTranches}
                      monitoringSnapshot={store.googleLiveSync?.monitoringSnapshot}
                      driveLastSyncedAt={store.googleLiveSync?.lastDriveSyncAt}
                      matchedFeatureName={matchedByFeature ? selectedFeature?.name : null}
                      apiValueBreakdown={
                        valueDisplayMode === 'api_value'
                          ? apiBreakdownByPoolId.get(pool.id) ?? null
                          : null
                      }
                      highlighted={highlightedPoolId === pool.id}
                      onUpdatePercent={(p, w) => store.updatePoolPercent(pool.id, p, w)}
                      onUpdateNumeric={(u, sec) => store.updatePoolNumeric(pool.id, u, sec)}
                      onQuickAction={(delta, label) => {
                        const prevPool = store.pools[pool.id];
                        store.logQuickAction(pool.id, delta, label);
                        showToast(
                          `${pool.shortName}: ${label}`,
                          prevPool && pool.metering !== 'cloud_vault'
                            ? () => {
                                store.restorePoolSnapshot(pool.id, prevPool);
                                showToast(`Undid ${pool.shortName} change.`);
                              }
                            : undefined
                        );
                      }}
                      onStartWindow={() => {
                        store.startRollingWindow(pool.id);
                        showToast(`Started ${pool.rollingWindowHours}h timer for ${pool.shortName}.`);
                      }}
                      onSyncTimer={(h, m) => {
                        store.syncPoolRemainingTimer(pool.id, h, m);
                        showToast(`Synced ${pool.shortName} reset timer to ${h}h ${m}m remaining.`);
                      }}
                      onRefreshPool={() => void handleRefreshPool(pool.id)}
                      refreshing={refreshingPoolId === pool.id}
                      onResetNow={() => {
                        const prevPool = store.pools[pool.id];
                        store.resetPoolNow(pool.id);
                        showToast(
                          `Reset ${pool.shortName} to full capacity.`,
                          prevPool
                            ? () => {
                                store.restorePoolSnapshot(pool.id, prevPool);
                                showToast(`Restored previous ${pool.shortName} state.`);
                              }
                            : undefined
                        );
                      }}
                      onSaveOverrides={(overrides) => {
                        store.updatePoolOverrides(pool.id, overrides);
                        showToast(`Updated ${pool.shortName} settings.`);
                      }}
                      onResetToDefault={() => {
                        store.resetPoolToTierDefault(pool.id);
                        showToast(`Restored ${pool.shortName} to ${tierSpec.shortName} defaults.`);
                      }}
                      onNavigateTab={(tab) => setActiveTab(tab)}
                    />
                  );
                })}
              </div>

              {visiblePools.length === 0 && (
                <div className="surface-card rounded-2xl p-8 text-center text-xs text-ink-muted">
                  No pools match that filter. Clear search or restore hidden pools in Integrations & Data.
                </div>
              )}
            </>
          )}

          {activeTab !== 'overview' && (
            <Suspense
              fallback={
                <div className="surface-card rounded-2xl p-8 flex items-center justify-center gap-2 text-xs text-ink-muted">
                  <RefreshCw className="h-4 w-4 animate-spin text-blue-500" />
                  Loading workspace view...
                </div>
              }
            >
              {activeTab === 'next_moves' && (
                <NextMovesView
                  state={store}
                  now={now}
                  syncingProjects={syncingMultiProvider}
                  onSyncLocalBridge={() => void handleSyncMultiProviderAndProjects()}
                  onRecordOutcome={(event) => {
                    store.recordPromptOutcome(event);
                    void postOutcomeEventToBridge(event, store.agySyncConfig?.bridgeUrl);
                  }}
                  onUpdateDecisionNote={(projectId, decisionId, patch) => {
                    store.updateProjectDecisionNote(projectId, decisionId, patch);
                  }}
                  onApplyMetaPatch={(proposal) => {
                    store.applyMetaCoachPatch(proposal);
                    void postMetaPatchToBridge(proposal, store.agySyncConfig?.bridgeUrl);
                    showToast(`Applied bounded Meta Coach patch (${proposal.key}).`);
                  }}
                  onRollbackPolicy={(version) => {
                    const ok = store.rollbackPlaybookPolicy(version);
                    if (ok) {
                      void postMetaRollbackToBridge(version, store.agySyncConfig?.bridgeUrl);
                      showToast(`Rolled back prompt playbook${version ? ` to v${version}` : ''}.`);
                    }
                  }}
                  onRecordCouncilSession={(session) => {
                    store.recordCouncilSession(session);
                  }}
                  onApplyCouncilProposal={(sessionId, proposalId) => {
                    const msg = store.applyCouncilWorkflowProposal(sessionId, proposalId);
                    if (msg) {
                      const updated = useDashboardStore.getState();
                      void syncLivingWorkflowsToBridge(
                        {
                          workflows: updated.livingWorkflows ?? [],
                          toolRadar: updated.toolRadar ?? [],
                          summary: msg,
                        },
                        updated.agySyncConfig?.bridgeUrl
                      );
                      showToast(msg);
                    }
                  }}
                  onRollbackWorkflows={() => {
                    const ok = store.rollbackLivingWorkflows();
                    if (ok) {
                      const updated = useDashboardStore.getState();
                      void syncLivingWorkflowsToBridge(
                        {
                          workflows: updated.livingWorkflows ?? [],
                          toolRadar: updated.toolRadar ?? [],
                          summary: 'Rolled back living workflows',
                        },
                        updated.agySyncConfig?.bridgeUrl
                      );
                      showToast('Rolled back Living Workflows to previous snapshot.');
                    }
                  }}
                  onAddEmergingTool={(tool) => {
                    store.addEmergingTool(tool);
                    const updated = useDashboardStore.getState();
                    void syncLivingWorkflowsToBridge(
                      {
                        workflows: updated.livingWorkflows ?? [],
                        toolRadar: updated.toolRadar ?? [],
                        summary: `Added tool ${tool.name}`,
                      },
                      updated.agySyncConfig?.bridgeUrl
                    );
                  }}
                  onUpdateToolStatus={(toolId, status) => {
                    store.updateEmergingToolStatus(toolId, status);
                    const updated = useDashboardStore.getState();
                    void syncLivingWorkflowsToBridge(
                      {
                        workflows: updated.livingWorkflows ?? [],
                        toolRadar: updated.toolRadar ?? [],
                        summary: `Updated tool status -> ${status}`,
                      },
                      updated.agySyncConfig?.bridgeUrl
                    );
                    showToast(`Marked tool radar item "${status}".`);
                  }}
                  onToggleMuteProject={(projectId) => store.toggleMuteProject(projectId)}
                  onOpenIntegrations={() => setActiveTab('integrations')}
                  onOpenAdvisor={() => setActiveTab('advisor')}
                  onNotify={showToast}
                />
              )}

              {activeTab === 'advisor' && (
                <AiAdvisorView
                  state={store}
                  now={now}
                  onSaveGitHubContext={(username, repos) =>
                    store.saveGitHubContext(username, repos)
                  }
                  onAddManualProject={(repo) => store.addManualGitHubProject(repo)}
                  onToggleGitHubRepo={(repoId) => store.toggleGitHubRepoIncluded(repoId)}
                  onRemoveGitHubRepo={(repoId) => store.removeGitHubRepo(repoId)}
                  onUpdateAdvisorConfig={(patch) => store.updateAdvisorConfig(patch)}
                  onSaveOptimizationReport={(report) => store.saveOptimizationReport(report)}
                  onToggleReportAction={(reportId, actionId) =>
                    store.toggleReportActionItem(reportId, actionId)
                  }
                  onDeleteOptimizationReport={(reportId) =>
                    store.deleteOptimizationReport(reportId)
                  }
                  onToggleRecipeStep={(recipeId, stepId) =>
                    store.toggleRecipeStep(recipeId, stepId)
                  }
                  onResetRecipeProgress={(recipeId) => {
                    store.resetRecipeProgress(recipeId);
                    showToast('Reset recipe checklist.');
                  }}
                  onQuickLogPool={(poolId, delta, label) => {
                    store.logQuickAction(poolId, delta, label);
                    const name = store.pools[poolId]?.shortName ?? poolId;
                    showToast(`${name}: ${label}`);
                  }}
                  onNotify={showToast}
                />
              )}

              {activeTab === 'credits' && (
                <CreditsAndRoiView
                  state={store}
                  now={now}
                  valueDisplayMode={valueDisplayMode}
                  onToggleValueDisplayMode={() => store.toggleValueDisplayMode()}
                  onClaimMonthlyCredit={(id) => {
                    store.claimMonthlyCloudCredit(id);
                    showToast('Claimed monthly Cloud / AI Studio credit grant.');
                  }}
                  onAddTranche={(input) => {
                    store.addManualTranche(input);
                    showToast(`Added $${input.grantedUsd.toFixed(2)} credit tranche for ${input.grantMonth}.`);
                  }}
                  onLogCloudSpend={(spendUsd, label) => store.logCloudSpend(spendUsd, label)}
                  onDeleteTranche={(id) => {
                    store.deleteTranche(id);
                    showToast('Removed credit tranche.');
                  }}
                  onUpdateTopUpLimit={(balance) => {
                    store.updatePoolOverrides('topup-credits', { limit: balance, visible: true });
                    showToast(`Set Top-Up AI Credits balance to ${balance.toLocaleString()}.`);
                  }}
                  onOpenCsvImport={() => setActiveTab('integrations')}
                  onOpenPlanSwitcher={() => setPlanModalOpen(true)}
                  onOpenGeminiAudit={() => setGeminiAuditOpen(true)}
                  onUpdateBillingDiagnostic={(patch) => store.setApiBillingDiagnostic(patch)}
                  onClearCloudDepletedFlag={() => {
                    store.setPoolDepletionFlag('cloud-credits', null);
                    void clearBridgePoolFlags(['cloud-credits'], store.agySyncConfig?.bridgeUrl);
                  }}
                  onNotify={showToast}
                />
              )}

              {activeTab === 'perks' && (
                <PerksAndFamilyView
                  state={store}
                  onTogglePerk={(id) => store.togglePerk(id)}
                  onToggleFamilySharing={() =>
                    store.setFamilyConfig({ familySharingEnabled: !store.familySharingEnabled })
                  }
                  onSetFamilyCount={(count) => store.setFamilyConfig({ familyMemberCount: count })}
                  onUpdateFamilySeats={(patch) => store.setFamilySeatTracker(patch)}
                  onOpenGeminiAudit={() => setGeminiAuditOpen(true)}
                />
              )}

              {activeTab === 'hub' && (
                <GoogleHubView
                  state={store}
                  hubLastChecked={store.hubLastChecked}
                  now={now}
                  onMarkChecked={(id) => store.markHubChecked(id)}
                  onDismissNotice={(noticeId) => store.dismissPlanNotice(noticeId)}
                  onRestoreNotices={() => store.restorePlanNotices()}
                />
              )}

              {activeTab === 'integrations' && (
                <IntegrationsView
                  state={store}
                  now={now}
                  onImportCsvSpend={(spendUsd, label) =>
                    store.logCloudSpend(spendUsd, label, 'csv_import')
                  }
                  onUpdateGoogleLiveSyncConfig={(patch) => store.updateGoogleLiveSyncConfig(patch)}
                  onApplyDriveQuota={(quota) => store.applyDriveQuotaSync(quota)}
                  onApplyMonitoringSnapshot={(snap) => store.applyCloudMonitoringSnapshot(snap)}
                  onApplyCloudState={(remote, syncedAt) =>
                    store.applyCloudSyncedState(remote, syncedAt)
                  }
                  onSetCloudSyncTimestamp={(syncedAt) => store.setCloudSyncTimestamp(syncedAt)}
                  onSessionChanged={() => setAuthSessionTick((n) => n + 1)}
                  onUpdateAgyBridgeUrl={(url) => store.updateAgyBridgeUrl(url)}
                  onApplyAgyUsage={(snap, source) => store.applyAgyUsageSync(snap, source)}
                  onApplyScreenshotSync={(res) => store.applyScreenshotSync(res)}
                  onQuickMatchAgyPools={({ gemini5h, geminiWeekly, partner5h, partnerWeekly }) => {
                    store.updatePoolPercent('antigravity', gemini5h, geminiWeekly);
                    store.updatePoolPercent('antigravity-partner', partner5h, partnerWeekly);
                    showToast(
                      `Matched Antigravity: Gemini ${gemini5h}% (5h) / ${geminiWeekly}% (wk) · Claude/GPT ${partner5h}% (5h) / ${partnerWeekly}% (wk).`
                    );
                  }}
                  onSetBillingConfig={(cfg) => store.setBillingConfig(cfg)}
                  onSetAutoSyncEnabled={(enabled) => store.setAutoSyncEnabled(enabled)}
                  onSetRefillAlertsEnabled={(enabled) => store.setRefillAlertsEnabled(enabled)}
                  onRestoreHiddenPool={(poolId) => {
                    store.updatePoolOverrides(poolId, { visible: true });
                    showToast('Restored hidden pool.');
                  }}
                  onOpenPlanSwitcher={() => setPlanModalOpen(true)}
                  onImportBackup={(next) => store.importBackupState(next)}
                  onLoadDemo={() => store.loadDemoProfile()}
                  onResetAll={() => store.resetAllData()}
                  extensionConnected={extensionConnected}
                  onRequestExtensionSync={() => {
                    requestExtensionSyncNow();
                    showToast(
                      extensionConnected
                        ? 'Requested fresh sync from PoolDeck Chrome Extension.'
                        : 'Extension not detected yet — load `extension/dist` unpacked in chrome://extensions.'
                    );
                  }}
                  onUpdateExternalSubscriptions={(patch) => {
                    store.setExternalSubscriptions(patch);
                    showToast('Updated Connected Subscriptions.');
                  }}
                  onSyncMultiProvider={handleSyncMultiProviderAndProjects}
                  syncingMultiProvider={syncingMultiProvider}
                  onSyncLocalHub={async () => {
                    const merged = await syncLocalBridgeTelemetry(
                      useDashboardStore.getState(),
                      store.agySyncConfig?.bridgeUrl
                    );
                    if (!merged) {
                      showToast('Local bridge offline. Start `npm run agy-bridge` to mirror state for pooldeck-mcp.');
                      return;
                    }
                    const updates = store.applyBridgeTelemetryMerge(merged);
                    showToast(
                      updates > 0
                        ? `Synced local MCP hub (${updates} agent update${updates === 1 ? '' : 's'} merged).`
                        : 'Synced PoolDeck telemetry to local MCP hub (~/.pooldeck/live-state.json).'
                    );
                  }}
                  onOpenGeminiAudit={() => setGeminiAuditOpen(true)}
                  onNotify={showToast}
                />
              )}
            </Suspense>
          )}
        </main>
      </div>

      {/* Footer */}
      <footer className="border-t border-hairline mt-8 py-4 px-4 sm:px-6">
        <div className="mx-auto max-w-[1440px] flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
          <span>
            PoolDeck · Open-source personal AI command center · Tier defaults verified{' '}
            {SPECS_LAST_VERIFIED} (unofficial, not affiliated with Google, OpenAI, or Anthropic)
          </span>
          <div className="flex flex-wrap items-center gap-3">
            <a
              href="./privacy.html"
              target="_blank"
              rel="noreferrer"
              className="font-semibold text-ink-secondary hover:text-ink transition"
            >
              Privacy
            </a>
            <a
              href="https://github.com/fulcrumstudios/pooldeck"
              target="_blank"
              rel="noreferrer"
              className="font-semibold text-ink-secondary hover:text-ink transition"
            >
              github.com/fulcrumstudios/pooldeck
            </a>
            <a
              href="https://fulcrumstudios.dev"
              target="_blank"
              rel="noreferrer"
              className="font-semibold text-ink-secondary hover:text-ink transition"
            >
              Built by Fulcrum Studios
            </a>
          </div>
        </div>
      </footer>

      {/* Modals */}
      <OnboardingModal
        open={!store.onboarded || planModalOpen}
        canClose={store.onboarded}
        initialTier={store.selectedTier}
        initialBillingDay={store.billingDayOfMonth}
        initialFamilySharing={store.familySharingEnabled}
        onConfirm={({ tierId, billingDayOfMonth, familySharingEnabled, preserveUsage }) => {
          store.selectTier(tierId, {
            preserveUsage,
            completeOnboarding: true,
            billingDayOfMonth,
            familySharingEnabled,
          });
          setPlanModalOpen(false);
          showToast(`Active plan set to ${PLAN_TIERS[tierId].name}.`);
        }}
        onLoadDemo={() => {
          store.loadDemoProfile();
          setPlanModalOpen(false);
          showToast('Loaded Sample Ultra 20x Workspace.');
        }}
        onClose={() => setPlanModalOpen(false)}
      />

      <QuickLogModal
        open={quickLogOpen}
        pools={orderedPools}
        logs={store.usageLogs}
        now={now}
        onClose={() => setQuickLogOpen(false)}
        onQuickAction={(poolId, delta, label) => {
          store.logQuickAction(poolId, delta, label);
          const name = store.pools[poolId]?.shortName ?? poolId;
          showToast(`${name}: ${label}`);
        }}
        onDeleteLog={(id) => store.deleteUsageLog(id)}
        onClearLogs={() => store.clearUsageLogs()}
      />

      {geminiAuditOpen && (
        <Suspense fallback={null}>
          <GeminiSelfAuditModal
            open={geminiAuditOpen}
            state={store}
            now={now}
            onClose={() => setGeminiAuditOpen(false)}
            onApplyProposals={(proposals) => store.applyGeminiSelfAuditProposals(proposals)}
            onNotify={showToast}
          />
        </Suspense>
      )}

      {syncModalOpen && (
        <Suspense fallback={null}>
          <PhoneSyncModal
            open={syncModalOpen}
            state={store}
            now={now}
            onClose={() => setSyncModalOpen(false)}
            onUpdateGoogleConfig={(patch) => store.updateGoogleLiveSyncConfig(patch)}
            onApplyDriveQuota={(quota) => store.applyDriveQuotaSync(quota)}
            onApplyMonitoringSnapshot={(snap) => store.applyCloudMonitoringSnapshot(snap)}
            onApplyCloudState={(remote, syncedAt) =>
              store.applyCloudSyncedState(remote, syncedAt)
            }
            onSetCloudSyncTimestamp={(syncedAt) => store.setCloudSyncTimestamp(syncedAt)}
            onSessionChanged={() => setAuthSessionTick((n) => n + 1)}
            onOpenIntegrations={() => setActiveTab('integrations')}
            onNotify={showToast}
          />
        </Suspense>
      )}

      {/* QR snapshot import confirmation (never auto-applied on page load) */}
      {pendingSnapshot && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm px-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="snapshot-import-title"
            className="w-full max-w-md surface-card rounded-2xl p-5 space-y-3 shadow-2xl"
          >
            <h2 id="snapshot-import-title" className="text-sm font-extrabold text-ink">
              Import PoolDeck snapshot from link?
            </h2>
            <p className="text-xs text-ink-secondary leading-relaxed">
              This link carries a{' '}
              <span className="font-semibold text-ink">
                {PLAN_TIERS[pendingSnapshot.selectedTier]?.shortName ?? pendingSnapshot.selectedTier}
              </span>{' '}
              dashboard snapshot
              {pendingSnapshot.stateUpdatedAt
                ? ` from ${new Date(pendingSnapshot.stateUpdatedAt).toLocaleString()}`
                : ''}
              . Importing replaces your pool usage, credit tranches, and perk checklist on this device.
            </p>
            <p className="text-xs text-ink-muted leading-relaxed">
              Your saved API keys, Google OAuth settings, local bridge URL, workflows, and history stay
              untouched. Only import links you created yourself.
            </p>
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setPendingSnapshot(null);
                  showToast('Snapshot import cancelled — your dashboard was not changed.');
                }}
                className="rounded-xl border border-hairline surface-card px-3 py-1.5 text-xs font-semibold text-ink hover:border-strong cursor-pointer"
              >
                Keep My Dashboard
              </button>
              <button
                type="button"
                onClick={confirmSnapshotImport}
                className="rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-500 cursor-pointer"
              >
                Import Snapshot
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-50 flex items-center gap-2.5 rounded-2xl border border-blue-500/35 bg-slate-900 text-slate-100 px-4 py-2.5 text-xs font-semibold shadow-2xl"
        >
          <span>{toast.message}</span>
          {toast.undo && (
            <button
              type="button"
              onClick={() => toast.undo?.()}
              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-blue-500 cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" /> Undo
            </button>
          )}
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            className="text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
