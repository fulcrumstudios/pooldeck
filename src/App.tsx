import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Coins, DollarSign, LayoutGrid, Moon, Plus, RefreshCw, Sliders, Smartphone, Sparkles, Sun, Wand2 } from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { DEFAULT_OVERVIEW, OverviewView, type OverviewSettings } from './components/OverviewView';
import { Banner } from './components/ui/Banner';
import { Toast, type Notify, type ToastContent } from './components/ui/Toast';
import { PLAN_TIERS } from './data/plans';
import { useBackgroundWork } from './hooks/useBackgroundWork';
import { useExtensionBridge } from './hooks/useExtensionBridge';
import { usePlanValue } from './hooks/usePlanValue';
import { usePoolRefresh } from './hooks/usePoolRefresh';
import { useSessionAwareness } from './hooks/useSessionAwareness';
import { pushToBridge } from './store/bridgeSync';
import { hasOwnData } from './store/normalizeState';
import { isTemporaryPreview, undoPoint, useDashboardFields, useDashboardStore } from './store/useDashboardStore';
import type { ActiveTab } from './types/dashboard';
import { formatUsdCompact, getTierTotalMonthlyApiCeiling } from './utils/apiValueEstimator';
import { readDeepLink } from './utils/deepLinks';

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

const ICON_BUTTON = 'rounded-xl border border-hairline surface-elevated p-1.5 text-ink-secondary hover:text-ink cursor-pointer';

type DialogId = 'plan' | 'log' | 'phone' | 'audit';

type LoadedSnapshot =
  | { blocked: true; message: string }
  | {
      blocked: false;
      isDemo: boolean;
      accept: () => { applied: true; isDemo: boolean } | { applied: false; message: string };
    };

/** Unpacks a dashboard from a phone link. The result puts it into this browser once the user agrees. */
async function loadSnapshot(packed: string): Promise<LoadedSnapshot> {
  const { DEMO_SNAPSHOT_BLOCKED_MESSAGE, applySnapshotToLocalState, decodeSnapshotFromHashValue } = await import('./utils/syncLink');
  const snapshot = await decodeSnapshotFromHashValue(packed);
  const current = useDashboardStore.getState();
  if (snapshot.isDemoData && !current.isDemoData && hasOwnData(current)) {
    return { blocked: true, message: DEMO_SNAPSHOT_BLOCKED_MESSAGE };
  }
  return {
    blocked: false,
    isDemo: snapshot.isDemoData,
    accept: () => {
      const store = useDashboardStore.getState();
      const outcome = applySnapshotToLocalState(store, snapshot);
      if (!outcome.applied) return { applied: false, message: outcome.message };
      store.importBackupState(outcome.state);
      return { applied: true, isDemo: outcome.isDemo };
    },
  };
}

function openDemo(): void {
  const store = useDashboardStore.getState();
  // A demo link must not replace a returning user's own numbers.
  if (!hasOwnData(store)) store.loadDemoProfile();
}

function PlanRoiCard({ onOpenCredits }: { onOpenCredits: () => void }) {
  const { apiValue, roi } = usePlanValue();
  return (
    <div className="hidden lg:block surface-card rounded-2xl p-3 space-y-1.5 text-xs">
      <div className="text-[11px] font-bold text-ink-muted uppercase">Monthly Plan ROI</div>
      <div className="font-mono-tabular text-base font-extrabold text-ink">
        ${roi.totalRealizedMonthlyValueUsd.toFixed(0)} <span className="text-[11px] font-semibold text-emerald-500">({roi.coveragePct}%)</span>
      </div>
      <div className="h-1.5 rounded-full surface-subtle overflow-hidden">
        <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${Math.min(100, roi.coveragePct)}%` }} />
      </div>
      <button type="button" onClick={onOpenCredits} className="text-[11px] font-semibold text-blue-500 hover:underline cursor-pointer">
        Est. API equivalent: {formatUsdCompact(apiValue.totalIncludedMonthlyCeilingUsd)}/mo →
      </button>
    </div>
  );
}

export default function App() {
  const { theme, selectedTier, valueDisplayMode, onboarded, isDemoData } = useDashboardFields('theme', 'selectedTier', 'valueDisplayMode', 'onboarded', 'isDemoData');
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [overview, setOverview] = useState<OverviewSettings>(DEFAULT_OVERVIEW);
  const [dialog, setDialog] = useState<DialogId | null>(null);
  const [toast, setToast] = useState<ToastContent | null>(null);
  const [incoming, setIncoming] = useState<Extract<LoadedSnapshot, { blocked: false }> | null>(null);

  const notify = useCallback<Notify>((message, undo) => setToast({ message, undo }), []);
  const closeToast = useCallback(() => setToast(null), []);
  const closeDialog = useCallback(() => setDialog(null), []);
  const openSetup = useCallback(() => setActiveTab('integrations'), []);
  const changeOverview = useCallback((patch: Partial<OverviewSettings>) => setOverview((current) => ({ ...current, ...patch })), []);

  const preview = isTemporaryPreview();
  const refresh = usePoolRefresh(notify, openSetup);
  const sessions = useSessionAwareness(notify, openSetup);
  useBackgroundWork(notify);
  useExtensionBridge(notify);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  useEffect(() => {
    const link = readDeepLink(window.location);
    if (!link) return;
    window.history.replaceState(null, '', link.cleanUrl);
    if (link.demo) openDemo();
    if (link.tab) setActiveTab(link.tab);
    if (link.openGeminiAudit) setDialog('audit');
    if (link.google) useDashboardStore.getState().updateGoogleLiveSyncConfig(link.google);
    if (link.openSync) {
      openSetup();
      notify('Phone setup ready. Sign in with Google here to get your dashboard.');
    }
    let cancelled = false;
    if (link.snapshot) {
      loadSnapshot(link.snapshot).then(
        (loaded) => {
          if (cancelled) return;
          if (loaded.blocked) notify(loaded.message);
          else setIncoming(loaded);
        },
        (err: unknown) => {
          if (!cancelled) notify(err instanceof Error ? err.message : 'Could not read the phone link.');
        }
      );
    }
    return () => {
      cancelled = true;
    };
  }, [notify, openSetup]);

  /** Q opens and closes the quick log. */
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const isTyping = ev.target instanceof Element && ev.target.closest('input, textarea, select, [contenteditable]');
      if (ev.key?.toLowerCase() !== 'q' || ev.ctrlKey || ev.metaKey || ev.altKey || ev.repeat || isTyping) return;
      ev.preventDefault();
      setDialog((open) => (open === null ? 'log' : open === 'log' ? null : open));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handlePlanSaved = () => {
    sessions.setOffer('always');
    void pushToBridge().then(sessions.refresh);
  };

  const handleAcceptSnapshot = () => {
    if (!incoming) return;
    const undo = undoPoint();
    const outcome = incoming.accept();
    setIncoming(null);
    if (!outcome.applied) {
      notify(outcome.message);
      return;
    }
    notify(outcome.isDemo ? 'Imported demo snapshot (placeholder data).' : 'Imported snapshot!', undo);
  };

  return (
    <div className="min-h-screen ambient-hero flex flex-col">
      <header className="sticky top-0 z-30 border-b border-hairline bg-[var(--bg-surface)]/90 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-8 w-8 rounded-xl bg-gradient-to-br from-blue-600 to-emerald-500 flex items-center justify-center font-mono-tabular text-xs font-black text-white shrink-0">PD</div>
            <span className="text-base font-extrabold tracking-tight text-ink">PoolDeck</span>
            <button type="button" onClick={() => setDialog('plan')} title="Change your plan" className="rounded-full bg-violet-500/15 border border-violet-500/30 px-2.5 py-0.5 text-[11px] font-bold text-violet-600 dark:text-violet-300 hover:bg-violet-500/25 cursor-pointer shrink-0">
              {PLAN_TIERS[selectedTier].shortName}
            </button>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <button type="button" onClick={() => useDashboardStore.getState().toggleValueDisplayMode()} title="Estimated API equivalent at full usage, based on built-in benchmarks" className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-bold cursor-pointer ${valueDisplayMode === 'api_value' ? 'border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-300' : 'border-hairline surface-elevated text-ink-secondary hover:text-ink'}`}>
              <DollarSign className="h-3.5 w-3.5" /> {valueDisplayMode === 'api_value' ? `Est. ${formatUsdCompact(getTierTotalMonthlyApiCeiling(selectedTier))}/mo` : 'API $'}
            </button>
            <button type="button" onClick={() => setDialog('phone')} aria-label="Phone Sync" className={ICON_BUTTON}>
              <Smartphone className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => void refresh.refreshAll()} disabled={refresh.target === 'all'} aria-label="Refresh All Pools" className={ICON_BUTTON}>
              <RefreshCw className={`h-4 w-4 ${refresh.target === 'all' ? 'animate-spin text-blue-500' : ''}`} />
            </button>
            <button type="button" onClick={() => setDialog('log')} title="Log usage (Q)" className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-500 cursor-pointer">
              <Plus className="h-3.5 w-3.5" /> Log
            </button>
            <button type="button" onClick={() => useDashboardStore.getState().toggleTheme()} aria-label="Toggle theme" className={ICON_BUTTON}>
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-7xl w-full mx-auto px-4 py-4 flex flex-col lg:flex-row gap-5 flex-1">
        <aside className="lg:w-52 shrink-0 space-y-3">
          <nav className="grid grid-cols-5 sm:flex lg:flex-col gap-1 sm:gap-1.5">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-label={label}
                aria-current={activeTab === id ? 'page' : undefined}
                onClick={() => setActiveTab(id)}
                className={`inline-flex flex-col sm:flex-row items-center justify-center lg:justify-start gap-1 sm:gap-2 rounded-xl px-0.5 sm:px-3 py-2 text-[10px] sm:text-xs font-bold transition cursor-pointer ${activeTab === id ? 'bg-blue-600 text-white shadow-sm' : 'surface-card text-ink-secondary hover:text-ink'}`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="hidden sm:inline">{label}</span>
                <span className="sm:hidden" aria-hidden="true">{{overview:'Pools',next_moves:'Moves',advisor:'Optimizer',credits:'Credits',integrations:'Setup'}[id]}</span>
              </button>
            ))}
          </nav>
          {onboarded && <PlanRoiCard onOpenCredits={() => setActiveTab('credits')} />}
        </aside>

        <main className="flex-1 min-w-0 space-y-2.5 sm:space-y-4">
          {preview && <Banner tone="blue" actions={<button type="button" className="font-bold underline" onClick={() => window.location.reload()}>Exit preview</button>}>Temporary preview · Changes won’t be saved</Banner>}
          {isDemoData && activeTab !== 'overview' && <div className="text-xs font-bold text-amber-500">Example workspace · Sample balances</div>}
          {incoming && (
            <Banner
              tone={incoming.isDemo ? 'amber' : 'blue'}
              actions={
                <>
                  <button
                    type="button"
                    onClick={handleAcceptSnapshot}
                    className={`rounded-lg px-3 py-1 font-bold text-white cursor-pointer ${incoming.isDemo ? 'bg-amber-600 hover:bg-amber-500' : 'bg-blue-600'}`}
                  >
                    {incoming.isDemo ? 'Import Demo' : 'Import'}
                  </button>
                  <button type="button" onClick={() => setIncoming(null)} className="rounded-lg surface-card px-3 py-1 cursor-pointer">Dismiss</button>
                </>
              }
            >
              <span className="font-semibold">
                {incoming.isDemo
                  ? 'Incoming PoolDeck demo snapshot detected in URL (placeholder numbers, not your live account).'
                  : 'Incoming PoolDeck phone snapshot detected in URL.'}
              </span>
            </Banner>
          )}

          <ErrorBoundary key={activeTab}>
            <Suspense fallback={<div className="surface-card rounded-2xl p-8 flex items-center justify-center gap-2 text-xs text-ink-muted"><RefreshCw className="h-4 w-4 animate-spin text-blue-500" /> Loading view...</div>}>
              {activeTab === 'overview' && (
                <OverviewView settings={overview} onChange={changeOverview} refresh={refresh} sessions={sessions} onNavigate={setActiveTab} onChoosePlan={() => setDialog('plan')} onNotify={notify} />
              )}
              {activeTab === 'next_moves' && <NextMovesView refresh={refresh} onNotify={notify} />}
              {activeTab === 'advisor' && <AiAdvisorView onNotify={notify} />}
              {activeTab === 'credits' && <CreditsAndRoiView onNotify={notify} />}
              {activeTab === 'integrations' && (
                <IntegrationsView sessions={sessions} onOpenGeminiAudit={() => setDialog('audit')} onOpenPhoneSync={() => setDialog('phone')} onNotify={notify} />
              )}
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>

      <Suspense fallback={null}>
        {dialog === 'plan' && <OnboardingModal onSaved={handlePlanSaved} onNotify={notify} onClose={closeDialog} />}
        {dialog === 'log' && <QuickLogModal onNotify={notify} onClose={closeDialog} />}
        {dialog === 'phone' && <PhoneSyncModal onNotify={notify} onClose={closeDialog} />}
        {dialog === 'audit' && <GeminiSelfAuditModal onNotify={notify} onClose={closeDialog} />}
      </Suspense>

      {toast && <Toast toast={toast} onClose={closeToast} />}
    </div>
  );
}
