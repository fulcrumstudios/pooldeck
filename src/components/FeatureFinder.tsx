import { useState } from 'react';
import {
  ArrowRight,
  Compass,
  ExternalLink,
  Filter,
  Radio,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  FEATURE_ROUTING_CATALOG,
  searchFeatures,
  type FeatureRoutingEntry,
} from '../data/featureMap';
import type {
  CreditTranche,
  DashboardState,
  LiveCloudMonitoringSnapshot,
  PlanTierId,
  PoolState,
} from '../types/dashboard';
import { computeCreditSummary } from '../utils/creditLedger';
import { formatCountdown, formatGb, getPoolResetInfo } from '../utils/resetTimers';
import { routeTaskIntent } from '../utils/taskRouter';
import { useNow } from '../hooks/useNow';

const DIRECT_MODEL_KEYWORDS = [
  'nano banana',
  'veo',
  'claude',
  'opus',
  'sonnet',
  'gpt',
  'jules',
  'notebooklm',
  'deep research',
  'antigravity',
  'gemini',
  'flow',
  'storage',
  'drive',
  'genie',
  'mariner',
  'whisk',
];

function isDirectModelQuery(raw: string): boolean {
  const q = raw.trim().toLowerCase();
  return DIRECT_MODEL_KEYWORDS.some((kw) => q.includes(kw));
}

interface FeatureFinderProps {
  state: DashboardState;
  selectedTier: PlanTierId;
  pools: Record<string, PoolState>;
  billingDayOfMonth: number;
  creditTranches: CreditTranche[];
  monitoringSnapshot: LiveCloudMonitoringSnapshot | null;
  /** Fixed clock override (tests/snapshots). Omit to use the finder's own 1-second live clock. */
  now?: Date;
  activeFeatureId: string | null;
  filterDeckToFeature: boolean;
  onToggleFilterDeck: () => void;
  onSelectFeature: (entry: FeatureRoutingEntry | null) => void;
  onSearchQueryChange?: (q: string) => void;
  onJumpToPool: (poolId: string) => void;
  onOpenLiveSync: () => void;
}

function getLivePoolStatusText(
  pool: PoolState | undefined,
  billingDayOfMonth: number,
  creditTranches: CreditTranche[],
  monitoringSnapshot: LiveCloudMonitoringSnapshot | null,
  featureId: string,
  now: Date
): { headline: string; sub: string } | null {
  if (!pool) return null;
  const resetInfo = getPoolResetInfo(pool, billingDayOfMonth, now);
  const resetMs = resetInfo.primaryResetAt
    ? resetInfo.primaryResetAt.getTime() - now.getTime()
    : null;
  const resetSuffix =
    resetMs !== null ? ` · resets in ${formatCountdown(resetMs, true)}` : '';

  if (pool.metering === 'dual_percent') {
    return {
      headline: `${pool.primaryRemainingPct}% left (5h) · ${pool.weeklyRemainingPct}% weekly`,
      sub: resetMs !== null ? `Next refill in ${formatCountdown(resetMs)}` : '5h window ready',
    };
  }
  if (pool.metering === 'numeric_credits' || pool.metering === 'daily_tasks' || pool.metering === 'daily_requests') {
    const left = Math.max(0, Math.round((pool.limit - pool.used) * 100) / 100);
    return {
      headline:
        pool.limit > 0
          ? `${left.toLocaleString()} / ${pool.limit.toLocaleString()} ${pool.unit} left`
          : `${pool.used.toLocaleString()} ${pool.unit} logged`,
      sub: resetSuffix ? resetSuffix.slice(3) : resetInfo.primaryLabel,
    };
  }
  if (pool.metering === 'cloud_vault') {
    const vault = computeCreditSummary(creditTranches, now);
    const bananaMetric =
      featureId === 'nano-banana-3'
        ? monitoringSnapshot?.quotaMetrics.find((m) =>
            m.metricKey.toLowerCase().includes('image') ||
            (m.modelHint ?? '').toLowerCase().includes('nano banana')
          )
        : null;
    const apiSub = bananaMetric
      ? `Live API (24h): ${bananaMetric.last24hTotal.toLocaleString()} image reqs`
      : monitoringSnapshot
        ? `Live API (24h): ${monitoringSnapshot.geminiApiRequests24h.toLocaleString()} Gemini · ${monitoringSnapshot.vertexApiRequests24h.toLocaleString()} Vertex`
        : 'Connect Google OAuth for live API counts';
    return {
      headline: `$${vault.activeBalanceUsd.toFixed(2)} active credits`,
      sub: apiSub,
    };
  }
  if (pool.metering === 'storage_gb') {
    const freeGb = Math.max(0, pool.limit - pool.used);
    return {
      headline: `${formatGb(freeGb)} free of ${formatGb(pool.limit)}`,
      sub: `${formatGb(pool.used)} currently used`,
    };
  }
  if (pool.metering === 'entitlement') {
    const unlocked = (pool.entitlements ?? []).filter((e) => e.available).length;
    return {
      headline: `${unlocked} / ${(pool.entitlements ?? []).length} Labs features unlocked`,
      sub: pool.tierHighlight,
    };
  }
  return null;
}

export function FeatureFinder({
  state,
  selectedTier,
  pools,
  billingDayOfMonth,
  creditTranches,
  monitoringSnapshot,
  now: nowOverride,
  activeFeatureId,
  filterDeckToFeature,
  onToggleFilterDeck,
  onSelectFeature,
  onSearchQueryChange,
  onJumpToPool,
  onOpenLiveSync,
}: FeatureFinderProps) {
  const liveNow = useNow(1000);
  const now = nowOverride ?? liveNow;
  const [query, setQuery] = useState('');

  const quickChips = FEATURE_ROUTING_CATALOG.filter((f) =>
    ['nano-banana-3', 'veo-video', 'antigravity-partner-claude', 'deep-research'].includes(f.id)
  );
  const matches = query.trim() ? searchFeatures(query) : [];
  const taskDecision =
    !activeFeatureId && query.trim() && !isDirectModelQuery(query)
      ? routeTaskIntent(query, state, now)
      : null;

  const activeFeature =
    FEATURE_ROUTING_CATALOG.find((f) => f.id === activeFeatureId) ??
    (!taskDecision && query.trim() && matches.length > 0 ? matches[0] : null);

  const handleSelect = (entry: FeatureRoutingEntry) => {
    if (activeFeatureId === entry.id && !query.trim()) {
      onSelectFeature(null);
    } else {
      onSelectFeature(entry);
    }
  };

  return (
    <section className="space-y-3">
      {/* Compact Unified Search + Quick Feature Chips Bar */}
      <div className="surface-card rounded-2xl px-3.5 py-2.5 flex flex-col lg:flex-row lg:items-center gap-2.5">
        <div className="relative flex-1 min-w-0">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-ink-muted" />
          <input
            id="feature-finder-search"
            name="featureFinderSearch"
            aria-label="Ask which pool to use for a task or search a model"
            type="text"
            value={query}
            onChange={(e) => {
              const val = e.target.value;
              setQuery(val);
              const routedTask =
                val.trim() && !isDirectModelQuery(val)
                  ? routeTaskIntent(val, state, now)
                  : null;
              if (routedTask) {
                onSelectFeature(null);
                onSearchQueryChange?.('');
              } else {
                onSearchQueryChange?.(val);
                const found = searchFeatures(val);
                onSelectFeature(val.trim() && found.length > 0 ? found[0] : null);
              }
            }}
            placeholder="What are you doing, or which model? (e.g. generate icons, write tests, Nano Banana 3, Claude...)"
            className="w-full rounded-xl surface-elevated pl-8 pr-8 py-1.5 text-xs text-ink focus:border-blue-500 focus:outline-none"
          />
          {(query || activeFeatureId) && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                onSearchQueryChange?.('');
                onSelectFeature(null);
              }}
              aria-label="Clear feature filter"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <Sparkles className="h-3.5 w-3.5 text-amber-500 hidden sm:block mr-0.5" />
          {(query.trim() ? matches.slice(0, 4) : quickChips).map((item) => {
            const isSelected = activeFeature?.id === item.id;
            const shortLabel =
              item.id === 'antigravity-partner-claude'
                ? 'Claude / GPT'
                : item.id === 'veo-video'
                  ? 'Veo Video'
                  : item.name;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelect(item)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                  isSelected
                    ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/25'
                    : 'surface-elevated border border-hairline text-ink-secondary hover:text-ink hover:border-strong'
                }`}
              >
                {shortLabel}
              </button>
            );
          })}
        </div>
      </div>

      {/* Live Task Router Recommendation Card */}
      {taskDecision && !activeFeature && (
        <div className="rounded-2xl border border-emerald-500/35 bg-emerald-500/8 p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2.5 py-0.5 text-[10px] font-bold text-white">
                  <Compass className="h-3 w-3" />
                  Best Pool Right Now
                </span>
                <span className="text-xs font-bold text-ink">{taskDecision.taskLabel}</span>
              </div>
              <div className="flex flex-wrap items-baseline gap-2 pt-0.5">
                <span className="text-sm font-extrabold text-ink">
                  Use {taskDecision.best.poolName}
                </span>
                <span className="rounded-md surface-card border border-hairline px-2 py-0.5 text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                  {taskDecision.best.toolHint}
                </span>
                <span className="font-mono-tabular text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                  {taskDecision.best.liveStatus}
                </span>
              </div>
              <p className="text-xs text-ink-secondary leading-relaxed">
                {taskDecision.best.whyRecommended}
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                setQuery('');
                onSearchQueryChange?.('');
              }}
              className="text-xs font-medium text-ink-muted hover:text-ink cursor-pointer"
            >
              Close
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-emerald-500/20">
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={taskDecision.best.openUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-500 transition"
              >
                Open {taskDecision.best.shortName}
                <ExternalLink className="h-3 w-3" />
              </a>
              <button
                type="button"
                onClick={() => onJumpToPool(taskDecision.best.poolId)}
                className="inline-flex items-center gap-1 rounded-xl border border-hairline surface-card px-3 py-1.5 text-xs font-semibold text-ink hover:border-strong cursor-pointer"
              >
                Jump to card <ArrowRight className="h-3 w-3" />
              </button>
            </div>

            {taskDecision.alternatives.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
                <span>Also open:</span>
                {taskDecision.alternatives.map((alt) => (
                  <button
                    key={alt.poolId}
                    type="button"
                    onClick={() => onJumpToPool(alt.poolId)}
                    className="rounded-lg surface-card border border-hairline px-2 py-0.5 font-semibold text-ink-secondary hover:text-ink hover:border-strong cursor-pointer"
                  >
                    {alt.shortName} ({alt.liveStatus.split('·')[0].trim()})
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Active Feature Routing Drawer */}
      {activeFeature && (
        <div className="rounded-2xl border border-blue-500/30 bg-blue-500/6 p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-extrabold text-ink">{activeFeature.name}</span>
                <span className="rounded-full surface-card px-2 py-0.5 text-[10px] font-semibold text-ink-secondary">
                  {activeFeature.category}
                </span>
                <span className="rounded-full bg-blue-500/15 px-2 py-0.5 text-[10px] font-bold text-blue-600 dark:text-blue-400">
                  Draws from {activeFeature.routes.length}{' '}
                  {activeFeature.routes.length === 1 ? 'pool' : 'pools'}
                </span>
              </div>
              <p className="text-xs text-ink-secondary mt-1">{activeFeature.summary}</p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onToggleFilterDeck}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                  filterDeckToFeature
                    ? 'border-blue-500 bg-blue-600 text-white'
                    : 'border-hairline surface-card text-ink-secondary hover:text-ink'
                }`}
              >
                <Filter className="h-3 w-3" />
                {filterDeckToFeature
                  ? `Showing ${activeFeature.routes.length} Matching Only`
                  : `Filter Deck (${activeFeature.routes.length})`}
              </button>
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  onSelectFeature(null);
                }}
                className="text-xs font-medium text-ink-muted hover:text-ink cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5">
            {activeFeature.routes.map((route) => {
              const liveStatus = getLivePoolStatusText(
                pools[route.poolId],
                billingDayOfMonth,
                creditTranches,
                monitoringSnapshot,
                activeFeature.id,
                now
              );
              return (
                <div
                  key={`${activeFeature.id}-${route.poolId}-${route.surface}`}
                  className="rounded-xl surface-card p-3 flex flex-col justify-between gap-2.5"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
                        If used in:
                      </span>
                      {route.liveSyncMode === 'official_api' ? (
                        <button
                          type="button"
                          onClick={onOpenLiveSync}
                          className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20 cursor-pointer"
                        >
                          <Radio className="h-2.5 w-2.5" />
                          Live OAuth Sync
                        </button>
                      ) : route.liveSyncMode === 'agy_cli' ? (
                        <button
                          type="button"
                          onClick={onOpenLiveSync}
                          className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20 cursor-pointer"
                        >
                          <Radio className="h-2.5 w-2.5" />
                          Live agy CLI Sync
                        </button>
                      ) : (
                        <span className="inline-flex items-center rounded-full surface-subtle px-2 py-0.5 text-[10px] font-medium text-ink-muted">
                          Google UI Meter
                        </span>
                      )}
                    </div>

                    <div className="text-xs font-bold text-ink">{route.surface}</div>

                    {/* Live Current Status Right Inside the Drawer */}
                    {liveStatus && (
                      <div className="rounded-lg border border-blue-500/25 bg-blue-500/8 px-2.5 py-2">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                          {route.poolName} · Current Status
                        </div>
                        <div className="font-mono-tabular text-xs font-bold text-ink mt-0.5">
                          {liveStatus.headline}
                        </div>
                        <div className="font-mono-tabular text-[10px] text-ink-secondary mt-0.5">
                          {liveStatus.sub}
                        </div>
                      </div>
                    )}

                    <p className="text-[11px] text-ink-secondary leading-relaxed">
                      {route.howMetered}
                    </p>

                    <div className="rounded-lg surface-elevated px-2.5 py-1.5 text-[11px]">
                      <span className="font-semibold text-ink">Your tier:</span>{' '}
                      <span className="text-ink-secondary">
                        {route.tierLimitSummary(selectedTier)}
                      </span>
                    </div>

                    <div className="text-[11px] text-ink-muted">
                      <strong className="text-ink-secondary">Verify live:</strong>{' '}
                      {route.whereToCheckLive}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-hairline">
                    <button
                      type="button"
                      onClick={() => onJumpToPool(route.poolId)}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-500 hover:underline cursor-pointer"
                    >
                      Jump to card <ArrowRight className="h-3 w-3" />
                    </button>
                    <a
                      href={route.liveCheckUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-secondary hover:text-ink"
                    >
                      Open <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
