import { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, RefreshCw, X, Zap } from 'lucide-react';
import { searchFeatures, type FeatureRoutingEntry } from '../data/featureMap';
import { PLAN_TIERS, buildInitialPoolsForTier, subscriptionOf } from '../data/plans';
import type { PoolRefresh } from '../hooks/usePoolRefresh';
import type { SessionAwareness } from '../hooks/useSessionAwareness';
import { hasOwnData } from '../store/normalizeState';
import { useDashboardFields, useDashboardStore } from '../store/useDashboardStore';
import type { ActiveTab, PoolCategory, PoolState } from '../types/dashboard';
import { downloadReminders } from '../utils/calendarExport';
import { CycleRadar } from './CycleRadar';
import { FeatureFinder } from './FeatureFinder';
import { LoadBalanceSummaryBanner } from './LoadBalanceSummaryBanner';
import { PoolCard } from './PoolCard';
import { Banner } from './ui/Banner';
import type { Notify } from './ui/Toast';

const CATEGORY_FILTERS: Array<{ id: 'all' | PoolCategory; label: string }> = [
  { id: 'all', label: 'All Pools' },
  { id: 'compute', label: 'Compute' },
  { id: 'developer', label: 'Developer' },
  { id: 'creative', label: 'Creative' },
  { id: 'storage', label: 'Storage' },
  { id: 'labs', label: 'Labs' },
];

/** What the user set up on this page. The app keeps it, so that it is still there after a look at another tab. */
export interface OverviewSettings {
  category: 'all' | PoolCategory;
  search: string;
  feature: FeatureRoutingEntry | null;
  showBalance: boolean;
}

export const DEFAULT_OVERVIEW: OverviewSettings = { category: 'all', search: '', feature: null, showBalance: true };

/** Use the same feature as the recommendation. Fall back to plain text for other searches. */
function findPools(pools: PoolState[], search: string): PoolState[] {
  const text = search.trim().toLowerCase();
  if (!text) return pools;
  const mentioned = pools.filter((p) => [p.name, p.description, ...(p.includedModels ?? [])].some((part) => part.toLowerCase().includes(text)));
  if (text.length < 2) return mentioned;
  const routes = searchFeatures(text)[0]?.routes ?? [];
  return routes.length ? pools.filter((p) => routes.some((r) => r.poolId === p.id)) : mentioned;
}

function SessionAwarenessBanner({ sessions, onOpenSetup }: { sessions: SessionAwareness; onOpenSetup: () => void }) {
  const tierName = useDashboardStore((s) => PLAN_TIERS[s.selectedTier].shortName);
  const { status, busy } = sessions;
  const waiting = status?.clients.filter((c) => c.detected && !c.aware).map((c) => c.name) ?? [];
  const who =
    waiting.length === 0 ? 'your AI coding sessions' : waiting.length <= 2 ? waiting.join(' & ') : `${waiting.slice(0, 2).join(', ')} + ${waiting.length - 2} more`;
  const setupButton = 'inline-flex items-center gap-1 rounded-lg bg-violet-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-violet-500 disabled:opacity-50 cursor-pointer';

  return (
    <Banner
      tone="violet"
      actions={
        <>
          {status ? (
            <button type="button" disabled={busy} onClick={() => void sessions.install()} className={setupButton}>
              {busy ? <RefreshCw className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3" />}
              {busy ? 'Wiring...' : 'Make Sessions Aware (1 Click)'}
            </button>
          ) : (
            <button type="button" onClick={onOpenSetup} className={setupButton}>1-Click Setup →</button>
          )}
          <button type="button" aria-label="Dismiss session awareness banner" onClick={() => sessions.setOffer('never')} className="rounded-lg p-1 text-ink-muted hover:text-ink cursor-pointer">
            <X className="h-3.5 w-3.5" />
          </button>
        </>
      }
    >
      <span className="inline-flex items-center gap-1 rounded-full bg-violet-600 px-2 py-0.5 mr-2 text-[10px] font-bold text-white">
        <Zap className="h-2.5 w-2.5" /> Session Awareness
      </span>
      Make <strong className="font-semibold">{who}</strong> aware of your <strong>{tierName}</strong> tools at Turn 0.
    </Banner>
  );
}

interface OverviewViewProps {
  settings: OverviewSettings;
  onChange: (patch: Partial<OverviewSettings>) => void;
  refresh: PoolRefresh;
  sessions: SessionAwareness;
  onNavigate: (tab: ActiveTab) => void;
  onChoosePlan: () => void;
  onNotify: Notify;
}

export function OverviewView({ settings, onChange, refresh, sessions, onNavigate, onChoosePlan, onNotify }: OverviewViewProps) {
  const { pools, poolOrder, selectedTier, externalSubscriptions, isDemoData, onboarded } = useDashboardFields(
    'pools', 'poolOrder', 'selectedTier', 'externalSubscriptions', 'isDemoData', 'onboarded'
  );
  const hasData = useDashboardStore(hasOwnData);
  const { category, search, feature, showBalance } = settings;
  const [highlightedPoolId, setHighlightedPoolId] = useState<string | null>(null);
  const openSetup = useCallback(() => onNavigate('integrations'), [onNavigate]);

  const visible = useMemo(() => poolOrder.map((id) => pools[id]).filter((p) => p?.visible), [poolOrder, pools]);
  const matching = useMemo(
    () => findPools(category === 'all' ? visible : visible.filter((p) => p.category === category), search),
    [visible, category, search]
  );
  /** Pools the user hid. Others are invisible because the plan does not have them. */
  const hidden = useMemo(() => {
    const plan = buildInitialPoolsForTier(selectedTier);
    return poolOrder.map((id) => pools[id]).filter((p) => {
      if (!p || p.visible) return false;
      const subscription = subscriptionOf(p.id);
      return subscription ? externalSubscriptions[subscription] : plan[p.id]?.visible;
    });
  }, [poolOrder, pools, selectedTier, externalSubscriptions]);

  /** Shows a pool wherever it is, so filters that may hide it have to go. */
  const focusPool = useCallback(
    (poolId: string, forFeature?: FeatureRoutingEntry) => {
      onChange({ category: 'all', search: '', ...(forFeature ? { feature: forFeature } : {}) });
      setHighlightedPoolId(poolId);
    },
    [onChange]
  );
  useEffect(() => {
    if (!highlightedPoolId) return;
    document.getElementById(`pool-card-${highlightedPoolId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const timer = setTimeout(() => setHighlightedPoolId(null), 2200);
    return () => clearTimeout(timer);
  }, [highlightedPoolId]);

  const handleSearch = useCallback((text: string) => onChange({ search: text, feature: null, category: 'all' }), [onChange]);
  const handleSelectFeature = useCallback((next: FeatureRoutingEntry | null) => onChange({ search: '', feature: next, category: 'all' }), [onChange]);
  const handleExportCalendar = useCallback(() => onNotify(`Downloaded ${downloadReminders(useDashboardStore.getState())} calendar reminder(s).`), [onNotify]);
  const handleOpenOptimizer = useCallback(() => onNavigate('advisor'), [onNavigate]);
  const handleHideBalance = useCallback(() => onChange({ showBalance: false }), [onChange]);

  return (
    <>
      {isDemoData ? (
        <Banner
          tone="amber"
          actions={
            <>
              <button type="button" onClick={openSetup} className="rounded-lg bg-emerald-600 px-3 py-1 font-bold text-white cursor-pointer">Sync Real Data</button>
              <button type="button" onClick={onChoosePlan} className="rounded-lg border border-hairline surface-card px-3 py-1 font-semibold cursor-pointer">My Plan</button>
            </>
          }
        >
          <strong className="text-amber-500">Demo Data Active</strong> — sample balances for Google AI Ultra.
        </Banner>
      ) : !onboarded && (
        <Banner tone="blue" actions={<>
          {!hasData && <button type="button" onClick={() => useDashboardStore.getState().loadDemoProfile()}
            className="px-2 py-1 text-blue-500 font-bold cursor-pointer">Try the demo</button>}
          <button type="button" onClick={onChoosePlan} className="rounded-lg bg-blue-600 px-3 py-1 font-bold text-white hover:bg-blue-500 cursor-pointer">Choose My Plan</button></>}>
          Showing <strong>{PLAN_TIERS[selectedTier].name}</strong> plan limits. Choose a plan, then enter or sync your balances.
        </Banner>
      )}

      <FeatureFinder search={search} selected={feature} onSearch={handleSearch} onSelect={handleSelectFeature} onJumpToPool={focusPool} />
      <CycleRadar pools={visible} onSelectPool={focusPool} onExportCalendar={handleExportCalendar} />
      {showBalance && <LoadBalanceSummaryBanner onOpenOptimizer={handleOpenOptimizer} onDismiss={handleHideBalance} />}
      {sessions.isOffered && <SessionAwarenessBanner sessions={sessions} onOpenSetup={openSetup} />}

      <div className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap">
        {CATEGORY_FILTERS.map((f) => (
          <button key={f.id} type="button" aria-pressed={category === f.id} onClick={() => onChange({ category: f.id, search: '', feature: null })} className={`shrink-0 rounded-xl px-3 py-1 text-xs font-semibold transition cursor-pointer ${category === f.id ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-950' : 'surface-card text-ink-secondary hover:text-ink'}`}>
            {f.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {matching.map((pool) => (
          <PoolCard
            key={pool.id}
            pool={pool}
            matchedFeatureName={feature?.routes.some((r) => r.poolId === pool.id) ? feature.name : undefined}
            highlighted={highlightedPoolId === pool.id}
            refreshing={refresh.target === pool.id}
            onRefreshPool={refresh.refreshPool}
            onNotify={onNotify}
            onNavigateTab={onNavigate}
          />
        ))}
      </div>
      {matching.length === 0 && <div className="surface-card rounded-2xl p-8 text-center text-xs text-ink-muted">No pools match that filter.</div>}

      {hidden.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
          Hidden:
          {hidden.map((p) => (
            <button key={p.id} type="button" onClick={() => useDashboardStore.getState().updatePoolOverrides(p.id, { visible: true })} className="inline-flex items-center gap-1 rounded-lg surface-elevated px-2 py-1 font-semibold text-ink-secondary hover:text-ink cursor-pointer">
              <Eye className="h-3 w-3" /> Show {p.shortName}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
