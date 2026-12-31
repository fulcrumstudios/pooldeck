import { memo, useMemo, useState } from 'react';
import { ExternalLink, Search, X } from 'lucide-react';
import { FEATURE_ROUTING_MAP, rankFeaturePools, searchFeatures, type FeatureRoutingEntry } from '../data/featureMap';
import { useDashboardFields } from '../store/useDashboardStore';

interface FeatureFinderProps {
  /** What the user typed. Empty while a feature is selected. */
  search: string;
  selected: FeatureRoutingEntry | null;
  onSearch: (text: string) => void;
  onSelect: (feature: FeatureRoutingEntry | null) => void;
  onJumpToPool: (poolId: string, feature: FeatureRoutingEntry) => void;
}

export const FeatureFinder = memo(function FeatureFinder({ search, selected, onSearch, onSelect, onJumpToPool }: FeatureFinderProps) {
  const quotas = useDashboardFields('pools', 'poolFlags', 'creditTranches', 'selectedTier');
  const [expanded, setExpanded] = useState(false);
  const text = selected?.name ?? search;
  const feature = selected ?? (search.trim().length >= 2 ? searchFeatures(search)[0] : undefined);
  const best = useMemo(() => feature && rankFeaturePools(feature, quotas)[0], [feature, quotas]);

  return (
    <section className="surface-card rounded-2xl p-3.5 space-y-2.5">
      <div className="relative">
        <Search className="h-4 w-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={text}
          onChange={(e) => onSearch(e.target.value)}
          aria-label="Find a tool for your task"
          placeholder="What are you doing, or which model? (e.g. Nano Banana 3, Veo, Colab, Codex...)"
          className="w-full rounded-xl border border-hairline surface-elevated pl-9 pr-8 py-2 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-blue-500"
        />
        {text && (
          <button type="button" onClick={() => onSearch('')} aria-label="Clear search" className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink cursor-pointer">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {FEATURE_ROUTING_MAP.map((entry, index) => {
          const active = selected?.id === entry.id;
          return (
            <button
              key={entry.id}
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(active ? null : entry)}
              className={`${!expanded && !active && index > 1 ? 'hidden sm:block' : ''} rounded-lg px-2.5 py-1 text-[11px] font-semibold border transition cursor-pointer ${active ? 'bg-blue-600 border-blue-600 text-white' : 'surface-elevated border-hairline text-ink-secondary hover:text-ink'}`}
            >
              {entry.name.split(' (')[0]}
            </button>
          );
        })}
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
          className="sm:hidden text-xs font-bold text-blue-500 px-1 py-1">
          {expanded ? 'Less' : 'More'}
        </button>
      </div>
      {feature && !best && (
        <div role="status" className="text-xs text-ink-secondary">
          {feature.id === 'veo-video'
            ? 'No available Flow credits for this clip. Check your balance, plan and reset time.'
            : 'No matching tool has available usage on this plan.'}
          {feature.id === 'veo-video' && quotas.pools['google-colab']?.visible && (
            <button type="button" className="ml-2 text-blue-500 font-bold" onClick={() => onSearch('colab')}>
              Master existing footage in Colab
            </button>
          )}
        </div>
      )}

      {feature && best && (
        <div className="rounded-xl surface-elevated p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="min-w-0">
            <span className="font-bold text-ink">Best open pool for {feature.name}:</span>{' '}
            <button type="button" onClick={() => onJumpToPool(best.poolId, feature)} className="font-bold text-blue-500 hover:underline cursor-pointer">
              {best.surfaceName}
            </button>{' '}
            <span className="text-ink-muted font-mono-tabular">({best.statusText})</span>
          </div>
          <a href={best.officialUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-500 hover:underline shrink-0">
            Open <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      )}
    </section>
  );
});
