import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { Coins, DollarSign, LayoutGrid, Moon, Plus, RefreshCw, Sliders, Smartphone, Sparkles, Sun, Wand2, X, Zap } from 'lucide-react';
import { CycleRadar } from './components/CycleRadar';
import { FeatureFinder } from './components/FeatureFinder';
import { LoadBalanceSummaryBanner } from './components/LoadBalanceSummaryBanner';
import { PoolCard } from './components/PoolCard';
import type { FeatureRoutingEntry } from './data/featureMap';
import { PLAN_TIERS } from './data/plans';
import { useNow } from './hooks/useNow';
import { useDashboardStore } from './store/useDashboardStore';
import type { ActiveTab, PoolCategory } from './types/dashboard';
import { computePlanApiValueSummary, formatUsdCompact } from './utils/apiValueEstimator';
import { buildPoolDeckIcsCalendar, downloadIcsFile } from './utils/calendarExport';
import { calculatePlanRoi } from './utils/creditLedger';
import { broadcastSummaryToExtension, requestExtensionSyncNow, validateExtensionTelemetryMessage } from './utils/extensionBridge';
import { fetchDriveStorageQuotaWithToken, fetchLiveCloudMonitoringUsage, getActiveGoogleSession, onGoogleSessionChange } from './utils/googleOAuth';
import {
  fetchLiveAgyUsageFromBridge,
  parseAgyUsageOutput,
  postMetaPatchToBridge,
  postMetaRollbackToBridge,
  postOutcomeEventToBridge,
  syncAllFromLocalBridge,
  syncLivingWorkflowsToBridge,
  syncLocalBridgeTelemetry,
} from './utils/localBridge';
import {
  fetchSessionAwarenessStatusFromBridge,
  installSessionAwarenessViaBridge,
  uninstallSessionAwarenessViaBridge,
  type SessionAwarenessStatus,
  type SessionClientId,
} from './utils/sessionAwarenessBridge';
import { formatCountdown, formatGb, getPoolResetInfo } from './utils/resetTimers';
import { decodeSnapshotFromHashValue, mergeSnapshotIntoLocalState, type DashboardSnapshot } from './utils/syncLink';

const NextMovesView = lazy(() => import('./components/NextMovesView').then((m) => ({ default: m.NextMovesView })));
const AiAdvisorView = lazy(() => import('./components/AiAdvisorView').then((m) => ({ default: m.AiAdvisorView })));
const CreditsAndRoiView = lazy(() => import('./components/CreditsAndRoiView').then((m) => ({ default: m.CreditsAndRoiView })));
const IntegrationsView = lazy(() => import('./components/IntegrationsView').then((m) => ({ default: m.IntegrationsView })));
const PhoneSyncModal = lazy(() => import('./components/PhoneSyncModal').then((m) => ({ default: m.PhoneSyncModal })));
const GeminiSelfAuditModal = lazy(() => import('./components/GeminiSelfAuditModal').then((m) => ({ default: m.GeminiSelfAuditModal })));
const OnboardingModal = lazy(() => import('./components/OnboardingModal').then((m) => ({ default: m.OnboardingModal })));
const QuickLogModal = lazy(() => import('./components/QuickLogModal').then((m) => ({ default: m.QuickLogModal })));

const NAV_ITEMS: Array<{ id: ActiveTab; label: string; icon: typeof LayoutGrid }> = [
  { id: 'overview', label: 'Pool Deck', icon: LayoutGrid },
  { id: 'next_moves', label: 'Next Moves', icon: Wand2 },
  { id: 'advisor', label: 'AI Optimizer', icon: Sparkles },
  { id: 'credits', label: 'Credits & ROI', icon: Coins },
  { id: 'integrations', label: 'Sync & Setup', icon: Sliders },
];

const CATEGORY_FILTERS: Array<{ id: 'all' | PoolCategory; label: string }> = [
  { id: 'all', label: 'All Pools' },
  { id: 'compute', label: 'Compute' },
  { id: 'developer', label: 'Developer' },
  { id: 'creative', label: 'Creative' },
  { id: 'storage', label: 'Storage' },
  { id: 'labs', label: 'Labs' },
];

export default function App() {
  // Granular top-level selectors so unrelated state changes never trigger full tree renders
  const theme = useDashboardStore((s) => s.theme);
  const selectedTier = useDashboardStore((s) => s.selectedTier);
  const valueDisplayMode = useDashboardStore((s) => s.valueDisplayMode);
  const isDemoData = useDashboardStore((s) => s.isDemoData);
  const billingDayOfMonth = useDashboardStore((s) => s.billingDayOfMonth);
  const familySharingEnabled = useDashboardStore((s) => s.familySharingEnabled);
  const familyMemberCount = useDashboardStore((s) => s.familyMemberCount);
  const poolOrder = useDashboardStore((s) => s.poolOrder);
  const pools = useDashboardStore((s) => s.pools);
  const creditTranches = useDashboardStore((s) => s.creditTranches);
  const monitoringSnapshot = useDashboardStore((s) => s.googleLiveSync.monitoringSnapshot);
  const agyBridgeUrl = useDashboardStore((s) => s.agySyncConfig.bridgeUrl);

  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [categoryFilter, setCategoryFilter] = useState<'all' | PoolCategory>('all');
  const [poolSearch, setPoolSearch] = useState('');
  const [selectedFeature, setSelectedFeature] = useState<FeatureRoutingEntry | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [sessionBannerDismissed, setSessionBannerDismissed] = useState(false);
  const [justSwitchedPlan, setJustSwitchedPlan] = useState(false);
  const [sessionAwarenessStatus, setSessionAwarenessStatus] = useState<SessionAwarenessStatus | null>(null);
  const [installingSessionAwareness, setInstallingSessionAwareness] = useState(false);
  const [highlightedPoolId, setHighlightedPoolId] = useState<string | null>(null);
  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [quickLogOpen, setQuickLogOpen] = useState(false);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [geminiAuditOpen, setGeminiAuditOpen] = useState(false);
  const [refreshingPoolId, setRefreshingPoolId] = useState<string | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [toast, setToast] = useState<{ message: string; undo?: () => void } | null>(null);
  const [pendingSnapshot, setPendingSnapshot] = useState<DashboardSnapshot | null>(null);
  const now = useNow(60_000);

  const showToast = useCallback((message: string, undo?: () => void) => setToast({ message, undo }), []);

  const handleRefreshSessionAwareness = useCallback(async () => {
    const status = await fetchSessionAwarenessStatusFromBridge(
      useDashboardStore.getState().agySyncConfig.bridgeUrl
    );
    setSessionAwarenessStatus((prev) => (status === null && prev === null ? prev : status));
  }, []);

  const handleInstallSessionAwareness = useCallback(
    async (clients?: SessionClientId[]) => {
      setInstallingSessionAwareness(true);
      try {
        const latest = useDashboardStore.getState();
        const res = await installSessionAwarenessViaBridge(latest, {
          clients,
          bridgeUrl: latest.agySyncConfig.bridgeUrl,
        });
        if (!res) {
          setActiveTab('integrations');
          showToast('Local bridge offline — copy the 1-line setup command or start `npm run agy-bridge` in Sync & Setup.');
          return;
        }
        setSessionAwarenessStatus(res.status);
        const tierLabel = PLAN_TIERS[latest.selectedTier]?.shortName ?? latest.selectedTier;
        if (res.ok) {
          showToast(
            `Sessions are now aware of your ${tierLabel} tools (${res.installedClients?.join(', ') || 'connected'})! Start a new session to see it live.`
          );
        } else {
          const failed = res.results.filter((r) => !r.ok).map((r) => `${r.client}: ${r.error}`);
          showToast(`Partially wired. Issues: ${failed.join(' · ')}`);
        }
      } finally {
        setInstallingSessionAwareness(false);
      }
    },
    [showToast]
  );

  const handleUninstallSessionAwareness = useCallback(
    async (clients?: SessionClientId[]) => {
      setInstallingSessionAwareness(true);
      try {
        const res = await uninstallSessionAwarenessViaBridge({
          clients,
          bridgeUrl: useDashboardStore.getState().agySyncConfig.bridgeUrl,
        });
        if (!res) {
          showToast('Local bridge offline — run `npm run setup-sessions -- --uninstall` to remove.');
          return;
        }
        setSessionAwarenessStatus(res.status);
        showToast('Removed PoolDeck SessionStart hooks, MCP entries, and skills cleanly.');
      } finally {
        setInstallingSessionAwareness(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    void handleRefreshSessionAwareness();
  }, [handleRefreshSessionAwareness]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  // Auto-reset timer + hash snapshot import + Chrome extension bridge listener
  useEffect(() => {
    const actions = useDashboardStore.getState();
    actions.runAutoResets(new Date());
    const resetTimer = setInterval(() => useDashboardStore.getState().runAutoResets(new Date()), 30_000);

    const hash = window.location.hash.slice(1);
    if (hash.startsWith('snapshot=')) {
      window.history.replaceState(null, '', window.location.pathname);
      void decodeSnapshotFromHashValue(hash.slice('snapshot='.length))
        .then((snap) => setPendingSnapshot(snap))
        .catch(() => {});
    } else if (hash.includes('oauth_client_id=')) {
      window.history.replaceState(null, '', window.location.pathname);
      const p = new URLSearchParams(hash);
      actions.updateGoogleLiveSyncConfig({ oauthClientId: p.get('oauth_client_id') ?? undefined, gcpProjectId: p.get('gcp_project_id') ?? undefined });
      if (p.get('open_sync') === '1') setActiveTab('integrations');
    }

    const onMsg = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const valid = validateExtensionTelemetryMessage(ev.data);
      if (valid) {
        const n = useDashboardStore.getState().applyExtensionTelemetrySync(valid);
        if (n > 0) showToast(`Extension synced ${n} live pool(s).`);
      }
    };
    window.addEventListener('message', onMsg);
    const unsubAuth = onGoogleSessionChange((ev) => { if (ev === 'expired') showToast('Google session expired — sign in again in Sync & Setup.'); });
    requestExtensionSyncNow();
    broadcastSummaryToExtension(useDashboardStore.getState());

    return () => { clearInterval(resetTimer); window.removeEventListener('message', onMsg); unsubAuth(); };
  }, [showToast]);

  const handleRefreshPool = useCallback(async (poolId: string) => {
    const actions = useDashboardStore.getState();
    const pool = actions.pools[poolId];
    if (!pool) return;

    if (poolId === 'antigravity' || poolId === 'antigravity-partner') {
      setRefreshingPoolId(poolId);
      try {
        const snap = await fetchLiveAgyUsageFromBridge(actions.agySyncConfig.bridgeUrl, true);
        actions.applyAgyUsageSync(snap, 'agy_cli_live');
        showToast(`Synced Antigravity: ${snap.rawSummary}`);
      } catch {
        const n = actions.runAutoResets(new Date());
        showToast(n > 0 ? `Refilled ${n} expired timer(s).` : 'Start `npm run agy-bridge` in Sync & Setup for live Antigravity sync.');
      } finally {
        setRefreshingPoolId(null);
      }
      return;
    }

    if (poolId === 'google-one-storage' || poolId === 'cloud-credits') {
      const sess = getActiveGoogleSession();
      if (!sess) { setActiveTab('integrations'); showToast(`Sign in with Google to live-refresh ${pool.shortName}.`); return; }
      setRefreshingPoolId(poolId);
      try {
        if (poolId === 'google-one-storage') {
          const q = await fetchDriveStorageQuotaWithToken(sess.accessToken);
          actions.applyDriveQuotaSync({ ...q, email: sess.email });
          showToast(`Live Drive storage: ${formatGb(q.usedGb)} used.`);
        } else if (actions.googleLiveSync.gcpProjectId.trim()) {
          const snap = await fetchLiveCloudMonitoringUsage(sess.accessToken, actions.googleLiveSync.gcpProjectId.trim());
          actions.applyCloudMonitoringSnapshot(snap);
          showToast(`Cloud Monitoring: ${snap.geminiApiRequests24h} Gemini API reqs (24h).`);
        } else {
          setActiveTab('integrations');
          showToast('Add a GCP Project ID in Sync & Setup to pull live Cloud Monitoring.');
        }
      } catch (e) {
        showToast(e instanceof Error ? e.message : 'Google refresh failed.');
      } finally {
        setRefreshingPoolId(null);
      }
      return;
    }

    const refilled = actions.runAutoResets(new Date());
    if (refilled > 0) { showToast(`Refilled ${refilled} expired timer(s).`); return; }
    const info = getPoolResetInfo(pool, actions.billingDayOfMonth, new Date());
    const ms = info.primaryResetAt ? info.primaryResetAt.getTime() - Date.now() : null;
    showToast(ms && ms > 0 ? `${pool.shortName}: next refill in ${formatCountdown(ms, true)}.` : `Checked ${pool.shortName} timer.`);
  }, [showToast]);

  /** Parallelized single-roundtrip refresh across Local Bridge (/sync) + Google OAuth. */
  const handleRefreshAll = useCallback(async (force = false) => {
    setRefreshingAll(true);
    try {
      const actions = useDashboardStore.getState();
      const parts: string[] = [];
      const refilled = actions.runAutoResets(new Date());
      if (refilled > 0) parts.push(`${refilled} refilled`);
      const sess = getActiveGoogleSession();

      const [bridgeRes, driveRes, monRes] = await Promise.all([
        syncAllFromLocalBridge(actions.agySyncConfig.bridgeUrl, force),
        sess ? fetchDriveStorageQuotaWithToken(sess.accessToken).catch(() => null) : Promise.resolve(null),
        sess && actions.googleLiveSync.gcpProjectId.trim()
          ? fetchLiveCloudMonitoringUsage(sess.accessToken, actions.googleLiveSync.gcpProjectId.trim()).catch(() => null)
          : Promise.resolve(null),
      ]);

      if (bridgeRes) {
        if (bridgeRes.agyRawJson) {
          const snap = parseAgyUsageOutput(bridgeRes.agyRawJson);
          actions.applyAgyUsageSync(snap, 'agy_cli_live');
          parts.push(`AGY (${snap.rawSummary})`);
        }
        actions.applyMultiProviderTelemetry(bridgeRes.multiProvider);
        actions.applyBridgeTelemetryMerge(bridgeRes.telemetry);
        actions.setLocalProjectSignals(bridgeRes.projects);
        if (bridgeRes.projects.length > 0) parts.push(`${bridgeRes.projects.length} repo(s)`);
      }
      if (driveRes) { actions.applyDriveQuotaSync({ ...driveRes, email: sess?.email ?? null }); parts.push(`Drive ${formatGb(driveRes.usedGb)}`); }
      if (monRes) { actions.applyCloudMonitoringSnapshot(monRes); parts.push(`API ${monRes.geminiApiRequests24h} reqs`); }

      requestExtensionSyncNow();
      showToast(parts.length > 0 ? `Synced: ${parts.join(' · ')}` : 'Timers checked — start `npm run agy-bridge` or sign in with Google for live sync.');
    } finally {
      setRefreshingAll(false);
    }
  }, [showToast]);

  const focusPool = useCallback((poolId: string) => {
    setActiveTab('overview');
    setCategoryFilter('all');
    setHighlightedPoolId(poolId);
    setTimeout(() => document.getElementById(`pool-card-${poolId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
    setTimeout(() => setHighlightedPoolId(null), 2200);
  }, []);

  const orderedPools = useMemo(() => poolOrder.map((id) => pools[id]).filter((p): p is NonNullable<typeof p> => Boolean(p && p.visible)), [poolOrder, pools]);
  const visiblePools = useMemo(() => {
    const q = poolSearch.trim().toLowerCase();
    return orderedPools.filter((p) => {
      if (categoryFilter !== 'all' && p.category !== categoryFilter) return false;
      if (q && !p.name.toLowerCase().includes(q) && !p.description.toLowerCase().includes(q) && !(p.includedModels ?? []).some((m) => m.toLowerCase().includes(q))) return false;
      return true;
    });
  }, [orderedPools, categoryFilter, poolSearch]);

  const fullState = useDashboardStore.getState();
  const tierSpec = PLAN_TIERS[selectedTier];
  const roi = useMemo(() => calculatePlanRoi(fullState, now), [selectedTier, creditTranches, pools, now]);
  const apiVal = useMemo(() => computePlanApiValueSummary(fullState, now), [selectedTier, creditTranches, pools, now]);

  return (
    <div className="min-h-screen ambient-hero flex flex-col">
      {/* Clean Non-Overlapping Header */}
      <header className="sticky top-0 z-30 border-b border-hairline bg-[var(--bg-surface)]/90 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-8 w-8 rounded-xl bg-gradient-to-br from-blue-600 to-emerald-500 flex items-center justify-center font-mono-tabular text-xs font-black text-white shrink-0">PD</div>
            <span className="text-base font-extrabold tracking-tight text-ink">PoolDeck</span>
            <button type="button" onClick={() => setPlanModalOpen(true)} className="rounded-full bg-violet-500/15 border border-violet-500/30 px-2.5 py-0.5 text-[11px] font-bold text-violet-600 dark:text-violet-300 hover:bg-violet-500/25 cursor-pointer shrink-0">
              {tierSpec.shortName}
            </button>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <button type="button" onClick={() => useDashboardStore.getState().toggleValueDisplayMode()} title="Toggle API Value view" className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-bold cursor-pointer ${valueDisplayMode === 'api_value' ? 'border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-300' : 'border-hairline surface-elevated text-ink-secondary hover:text-ink'}`}>
              <DollarSign className="h-3.5 w-3.5" /> {valueDisplayMode === 'api_value' ? `${formatUsdCompact(apiVal.totalIncludedMonthlyCeilingUsd)}/mo` : 'API $'}
            </button>
            <button type="button" onClick={() => setSyncModalOpen(true)} aria-label="Phone Sync" className="rounded-xl border border-hairline surface-elevated p-1.5 text-ink-secondary hover:text-ink cursor-pointer">
              <Smartphone className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => void handleRefreshAll(true)} disabled={refreshingAll} aria-label="Refresh All Pools" className="rounded-xl border border-hairline surface-elevated p-1.5 text-ink-secondary hover:text-ink cursor-pointer">
              <RefreshCw className={`h-4 w-4 ${refreshingAll ? 'animate-spin text-blue-500' : ''}`} />
            </button>
            <button type="button" onClick={() => setQuickLogOpen(true)} className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-500 cursor-pointer">
              <Plus className="h-3.5 w-3.5" /> Log
            </button>
            <button type="button" onClick={() => useDashboardStore.getState().toggleTheme()} aria-label="Toggle theme" className="rounded-xl border border-hairline surface-elevated p-1.5 text-ink-secondary hover:text-ink cursor-pointer">
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Layout */}
      <div className="max-w-7xl w-full mx-auto px-4 py-4 flex flex-col lg:flex-row gap-5 flex-1">
        {/* Compact Sidebar / Mobile Tab Bar */}
        <aside className="lg:w-52 shrink-0 space-y-3">
          <nav className="flex lg:flex-col gap-1.5 overflow-x-auto pb-1 lg:pb-0">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`inline-flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-bold whitespace-nowrap transition cursor-pointer ${activeTab === id ? 'bg-blue-600 text-white shadow-sm' : 'surface-card text-ink-secondary hover:text-ink'}`}
              >
                <Icon className="h-4 w-4 shrink-0" /> {label}
              </button>
            ))}
          </nav>

          <div className="hidden lg:block surface-card rounded-2xl p-3 space-y-1.5 text-xs">
            <div className="text-[11px] font-bold text-ink-muted uppercase">Monthly Plan ROI</div>
            <div className="font-mono-tabular text-base font-extrabold text-ink">${roi.totalRealizedMonthlyValueUsd.toFixed(0)} <span className="text-[11px] font-semibold text-emerald-500">({roi.coveragePct}%)</span></div>
            <div className="h-1.5 rounded-full surface-subtle overflow-hidden">
              <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${Math.min(100, roi.coveragePct)}%` }} />
            </div>
            <button type="button" onClick={() => setActiveTab('credits')} className="text-[11px] font-semibold text-blue-500 hover:underline cursor-pointer">
              API Ceiling: {formatUsdCompact(apiVal.totalIncludedMonthlyCeilingUsd)}/mo →
            </button>
          </div>
        </aside>

        {/* Active View */}
        <main className="flex-1 min-w-0 space-y-4">
          {pendingSnapshot && (
            <div className="rounded-2xl border border-blue-500/35 bg-blue-500/10 px-4 py-3 flex items-center justify-between gap-2 text-xs">
              <span className="text-ink font-semibold">Incoming PoolDeck phone snapshot detected in URL.</span>
              <div className="flex gap-2">
                <button type="button" onClick={() => { useDashboardStore.getState().importBackupState(mergeSnapshotIntoLocalState(useDashboardStore.getState(), pendingSnapshot)); setPendingSnapshot(null); window.history.replaceState(null, '', window.location.pathname); showToast('Imported snapshot!'); }} className="rounded-lg bg-blue-600 px-3 py-1 font-bold text-white cursor-pointer">Import</button>
                <button type="button" onClick={() => setPendingSnapshot(null)} className="rounded-lg surface-card px-3 py-1 cursor-pointer">Dismiss</button>
              </div>
            </div>
          )}

          {activeTab === 'overview' && (
            <>
              {isDemoData && (
                <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-ink"><strong className="text-amber-500">Demo Data Active</strong> — placeholder numbers, not your live account.</span>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setActiveTab('integrations')} className="rounded-lg bg-emerald-600 px-3 py-1 font-bold text-white cursor-pointer">Sync Real Data</button>
                    <button type="button" onClick={() => setPlanModalOpen(true)} className="rounded-lg border border-hairline surface-card px-3 py-1 font-semibold cursor-pointer">My Plan</button>
                  </div>
                </div>
              )}

              <FeatureFinder state={fullState} activeFeature={selectedFeature} onSelectFeature={setSelectedFeature} onSearchQueryChange={setPoolSearch} onJumpToPool={focusPool} />

              <CycleRadar
                pools={orderedPools}
                billingDayOfMonth={billingDayOfMonth}
                creditTranches={creditTranches}
                onSelectPool={focusPool}
                onExportCalendar={() => { const { icsContent, eventCount } = buildPoolDeckIcsCalendar(useDashboardStore.getState(), new Date()); downloadIcsFile(icsContent); showToast(`Downloaded ${eventCount} calendar reminder(s).`); }}
              />

              {!bannerDismissed && <LoadBalanceSummaryBanner state={fullState} now={now} onOpenOptimizer={() => setActiveTab('advisor')} onDismiss={() => setBannerDismissed(true)} />}

              {!sessionBannerDismissed &&
                ((sessionAwarenessStatus?.ok &&
                  sessionAwarenessStatus.detectedCount > 0 &&
                  !sessionAwarenessStatus.allDetectedAware) ||
                  (justSwitchedPlan && !sessionAwarenessStatus?.allDetectedAware)) && (
                  <div className="rounded-2xl border border-violet-500/35 bg-violet-500/10 px-4 py-2.5 flex flex-wrap md:flex-nowrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <span className="inline-flex items-center gap-1 rounded-full bg-violet-600 px-2 py-0.5 text-[10px] font-bold text-white shrink-0">
                        <Zap className="h-2.5 w-2.5" />
                        Session Awareness
                      </span>
                      <span className="text-ink truncate">
                        Make{' '}
                        <strong className="font-semibold">
                          {(() => {
                            const unwired =
                              sessionAwarenessStatus?.clients
                                .filter((c) => c.detected && !c.aware)
                                .map((c) => c.name) ?? [];
                            if (unwired.length === 0) return 'your AI coding sessions';
                            if (unwired.length <= 2) return unwired.join(' & ');
                            return `${unwired.slice(0, 2).join(', ')} + ${unwired.length - 2} more`;
                          })()}
                        </strong>{' '}
                        aware of your <strong>{tierSpec.shortName}</strong> tools at Turn 0.
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {sessionAwarenessStatus?.ok ? (
                        <button
                          type="button"
                          disabled={installingSessionAwareness}
                          onClick={() => void handleInstallSessionAwareness()}
                          className="inline-flex items-center gap-1 rounded-lg bg-violet-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-violet-500 disabled:opacity-50 cursor-pointer"
                        >
                          {installingSessionAwareness ? <RefreshCw className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3" />}
                          {installingSessionAwareness ? 'Wiring...' : 'Make Sessions Aware (1 Click)'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setActiveTab('integrations')}
                          className="inline-flex items-center gap-1 rounded-lg bg-violet-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-violet-500 cursor-pointer"
                        >
                          1-Click Setup →
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label="Dismiss session awareness banner"
                        onClick={() => setSessionBannerDismissed(true)}
                        className="rounded-lg p-1 text-ink-muted hover:text-ink cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}

              <div className="flex flex-wrap items-center gap-1.5">
                {CATEGORY_FILTERS.map((f) => (
                  <button key={f.id} type="button" onClick={() => setCategoryFilter(f.id)} className={`rounded-xl px-3 py-1 text-xs font-semibold transition cursor-pointer ${categoryFilter === f.id ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-950' : 'surface-card text-ink-secondary hover:text-ink'}`}>
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {visiblePools.map((pool) => (
                  <PoolCard
                    key={pool.id}
                    pool={pool}
                    billingDayOfMonth={billingDayOfMonth}
                    creditTranches={creditTranches}
                    monitoringSnapshot={monitoringSnapshot}
                    matchedFeatureName={selectedFeature?.routes.some((r) => r.poolId === pool.id) ? selectedFeature.name : null}
                    apiValueBreakdown={valueDisplayMode === 'api_value' ? apiVal.byPoolId[pool.id] ?? null : null}
                    highlighted={highlightedPoolId === pool.id}
                    refreshing={refreshingPoolId === pool.id}
                    onRefreshPool={handleRefreshPool}
                    onNotify={showToast}
                    onNavigateTab={setActiveTab}
                  />
                ))}
              </div>

              {visiblePools.length === 0 && (
                <div className="surface-card rounded-2xl p-8 text-center text-xs text-ink-muted">No pools match that filter.</div>
              )}
            </>
          )}

          {activeTab !== 'overview' && (
            <Suspense fallback={<div className="surface-card rounded-2xl p-8 flex items-center justify-center gap-2 text-xs text-ink-muted"><RefreshCw className="h-4 w-4 animate-spin text-blue-500" /> Loading view...</div>}>
              {activeTab === 'next_moves' && (
                <NextMovesView
                  now={now}
                  syncingProjects={refreshingAll}
                  onSyncLocalBridge={() => void handleRefreshAll(true)}
                  onRecordOutcome={(ev) => { useDashboardStore.getState().recordPromptOutcome(ev); void postOutcomeEventToBridge(ev, agyBridgeUrl); }}
                  onUpdateDecisionNote={(pid, did, p) => useDashboardStore.getState().updateProjectDecisionNote(pid, did, p)}
                  onApplyMetaPatch={(prop) => { useDashboardStore.getState().applyMetaCoachPatch(prop); void postMetaPatchToBridge(prop, agyBridgeUrl); showToast(`Applied Meta Coach patch (${prop.key}).`); }}
                  onRollbackPolicy={(v) => { if (useDashboardStore.getState().rollbackPlaybookPolicy(v)) { void postMetaRollbackToBridge(v, agyBridgeUrl); showToast('Rolled back playbook policy.'); } }}
                  onRecordCouncilSession={(s) => useDashboardStore.getState().recordCouncilSession(s)}
                  onApplyCouncilProposal={(sid, pid) => {
                    const msg = useDashboardStore.getState().applyCouncilWorkflowProposal(sid, pid);
                    if (msg) { const u = useDashboardStore.getState(); void syncLivingWorkflowsToBridge({ workflows: u.livingWorkflows, toolRadar: u.toolRadar, summary: msg }, agyBridgeUrl); showToast(msg); }
                  }}
                  onRollbackWorkflows={() => { if (useDashboardStore.getState().rollbackLivingWorkflows()) showToast('Rolled back living workflows.'); }}
                  onAddEmergingTool={(t) => { useDashboardStore.getState().addEmergingTool(t); showToast(`Tracking "${t.name}".`); }}
                  onUpdateToolStatus={(id, st) => useDashboardStore.getState().updateEmergingToolStatus(id, st)}
                  onNotify={showToast}
                />
              )}
              {activeTab === 'advisor' && (
                <AiAdvisorView
                  now={now}
                  onUpdateAdvisorConfig={(p) => useDashboardStore.getState().updateAdvisorConfig(p)}
                  onSaveGitHubContext={(u, r) => useDashboardStore.getState().saveGitHubContext(u, r)}
                  onSaveReport={(r) => useDashboardStore.getState().saveOptimizationReport(r)}
                  onToggleReportAction={(rid, aid) => useDashboardStore.getState().toggleReportActionItem(rid, aid)}
                  onDeleteReport={(rid) => useDashboardStore.getState().deleteOptimizationReport(rid)}
                  onNotify={showToast}
                />
              )}
              {activeTab === 'credits' && <CreditsAndRoiView now={now} onNotify={showToast} />}
              {activeTab === 'integrations' && (
                <IntegrationsView
                  now={now}
                  sessionAwarenessStatus={sessionAwarenessStatus}
                  installingSessionAwareness={installingSessionAwareness}
                  onRefreshSessionAwareness={handleRefreshSessionAwareness}
                  onInstallSessionAwareness={handleInstallSessionAwareness}
                  onUninstallSessionAwareness={handleUninstallSessionAwareness}
                  onOpenGeminiAudit={() => setGeminiAuditOpen(true)}
                  onOpenPhoneSync={() => setSyncModalOpen(true)}
                  onNotify={showToast}
                />
              )}
            </Suspense>
          )}
        </main>
      </div>

      {/* Lazy Modals */}
      <Suspense fallback={null}>
        {planModalOpen && (
          <OnboardingModal
            open={planModalOpen}
            currentTier={selectedTier}
            billingDay={billingDayOfMonth}
            familySharing={familySharingEnabled}
            familyCount={familyMemberCount}
            onApply={(opts) => {
              useDashboardStore.getState().selectTier(opts.tierId, { ...opts, completeOnboarding: true });
              setJustSwitchedPlan(true);
              setSessionBannerDismissed(false);
              void syncLocalBridgeTelemetry(
                useDashboardStore.getState(),
                useDashboardStore.getState().agySyncConfig.bridgeUrl
              ).then(() => handleRefreshSessionAwareness());
              showToast(`Switched to ${PLAN_TIERS[opts.tierId].name}.`);
            }}
            onLoadDemo={() => { useDashboardStore.getState().loadDemoProfile(); showToast('Loaded Ultra 20x demo profile.'); }}
            onClose={() => setPlanModalOpen(false)}
          />
        )}
        {quickLogOpen && <QuickLogModal open={quickLogOpen} pools={orderedPools} onLog={(id, d, l) => { useDashboardStore.getState().logQuickAction(id, d, l); showToast(`Logged: ${l}`); }} onClose={() => setQuickLogOpen(false)} />}
        {syncModalOpen && <PhoneSyncModal open={syncModalOpen} state={useDashboardStore.getState()} onClose={() => setSyncModalOpen(false)} onNotify={showToast} />}
        {geminiAuditOpen && <GeminiSelfAuditModal open={geminiAuditOpen} state={useDashboardStore.getState()} onApplyProposals={(p) => useDashboardStore.getState().applyGeminiSelfAuditProposals(p)} onClose={() => setGeminiAuditOpen(false)} onNotify={showToast} />}
      </Suspense>

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-4 right-4 z-50 surface-card rounded-xl shadow-lg px-3.5 py-2.5 flex items-center gap-2.5 text-xs max-w-md border border-strong">
          <span className="text-ink">{toast.message}</span>
          {toast.undo && <button type="button" onClick={() => { toast.undo?.(); setToast(null); }} className="font-bold text-blue-500 hover:underline cursor-pointer">Undo</button>}
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss" className="text-ink-muted hover:text-ink cursor-pointer"><X className="h-3.5 w-3.5" /></button>
        </div>
      )}
    </div>
  );
}
