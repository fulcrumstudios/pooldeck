import { memo, useMemo, useState } from 'react';
import { ExternalLink, Search, X } from 'lucide-react';
import { FEATURE_ROUTING_MAP, routeTaskToOpenPools, type FeatureRoutingEntry } from '../data/featureMap';
import type { DashboardState } from '../types/dashboard';

interface FeatureFinderProps {
  state: DashboardState;
  activeFeature: FeatureRoutingEntry | null;
  onSelectFeature: (entry: FeatureRoutingEntry | null) => void;
  onSearchQueryChange: (q: string) => void;
  onJumpToPool: (poolId: string) => void;
}

export const FeatureFinder = memo(function FeatureFinder({ state, activeFeature, onSelectFeature, onSearchQueryChange, onJumpToPool }: FeatureFinderProps) {
  const [query, setQuery] = useState('');
  const routed = useMemo(() => (query.trim().length >= 2 ? routeTaskToOpenPools(query, state) : null), [query, state]);

  const applyQuery = (next: string) => {
    setQuery(next);
    onSearchQueryChange(next);
    if (!next.trim()) onSelectFeature(null);
  };

  return (
    <section className="surface-card rounded-2xl p-3.5 space-y-2.5">
      <div className="relative">
        <Search className="h-4 w-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={query}
          onChange={(e) => applyQuery(e.target.value)}
          placeholder="What are you doing, or which model? (e.g. Nano Banana 3, Veo, Colab, Codex...)"
          className="w-full rounded-xl border border-hairline surface-elevated pl-9 pr-8 py-2 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-blue-500"
        />
        {query && (
          <button type="button" onClick={() => applyQuery('')} aria-label="Clear search" className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink cursor-pointer">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {FEATURE_ROUTING_MAP.map((entry) => {
          const active = activeFeature?.id === entry.id;
          return (
            <button
              key={entry.id}
              type="button"
              onClick={() => {
                if (active) { onSelectFeature(null); applyQuery(''); }
                else { onSelectFeature(entry); setQuery(entry.name); onSearchQueryChange(''); }
              }}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold border transition cursor-pointer ${active ? 'bg-blue-600 border-blue-600 text-white' : 'surface-elevated border-hairline text-ink-secondary hover:text-ink'}`}
            >
              {entry.name.split(' (')[0]}
            </button>
          );
        })}
      </div>

      {routed && routed.options.length > 0 && (
        <div className="rounded-xl surface-elevated p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="min-w-0">
            <span className="font-bold text-ink">Best open pool for {routed.feature.name}:</span>{' '}
            <button type="button" onClick={() => onJumpToPool(routed.options[0].poolId)} className="font-bold text-blue-500 hover:underline cursor-pointer">
              {routed.options[0].surfaceName}
            </button>{' '}
            <span className="text-ink-muted font-mono-tabular">({routed.options[0].statusText})</span>
          </div>
          <a href={routed.options[0].officialUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-500 hover:underline shrink-0">
            Open <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      )}
    </section>
  );
});
