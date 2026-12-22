import { memo, useMemo, useState } from 'react';
import { Calendar, ChevronDown, ChevronUp, ExternalLink, RefreshCw } from 'lucide-react';
import { GOOGLE_CLAIM_CREDITS_URL } from '../data/plans';
import { useNow } from '../hooks/useNow';
import { useDashboardFields } from '../store/useDashboardStore';
import type { PoolState } from '../types/dashboard';
import { computeCreditSummary } from '../utils/creditLedger';
import { formatCountdown, getPoolResetInfo } from '../utils/resetTimers';

interface CycleRadarProps {
  pools: PoolState[];
  onSelectPool: (poolId: string) => void;
  onExportCalendar: () => void;
}

export const CycleRadar = memo(function CycleRadar({ pools, onSelectPool, onExportCalendar }: CycleRadarProps) {
  const { billingDayOfMonth, creditTranches } = useDashboardFields('billingDayOfMonth', 'creditTranches');
  const [expanded, setExpanded] = useState(false);
  const now = useNow();
  const vault = useMemo(() => computeCreditSummary(creditTranches, now), [creditTranches, now]);

  const resets = useMemo(
    () =>
      pools
        .flatMap((p) => {
          const { primaryResetAt } = getPoolResetInfo(p, billingDayOfMonth, now);
          return primaryResetAt ? [{ poolId: p.id, name: p.shortName, ms: primaryResetAt.getTime() - now.getTime() }] : [];
        })
        .sort((a, b) => a.ms - b.ms),
    [pools, billingDayOfMonth, now]
  );
  const next = resets[0];

  return (
    <section className="surface-card rounded-2xl px-4 py-2.5 text-xs space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <RefreshCw className="h-3.5 w-3.5 text-blue-500 shrink-0" />
          <span className="font-bold text-ink">Cycle Radar</span>
          {next && (
            <button type="button" onClick={() => onSelectPool(next.poolId)} className="text-ink-secondary hover:text-ink truncate cursor-pointer">
              Next: <strong className="text-ink">{next.name}</strong> in <span className="font-mono-tabular font-bold text-blue-500">{formatCountdown(next.ms, true)}</span>
            </button>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {vault.unclaimedUsd > 0 && (
            <a href={GOOGLE_CLAIM_CREDITS_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-500">
              Claim ${vault.unclaimedUsd.toFixed(0)} <ExternalLink className="h-3 w-3" />
            </a>
          )}
          <button type="button" onClick={onExportCalendar} title="Download .ics reset reminders" className="inline-flex items-center gap-1 rounded-lg border border-hairline surface-elevated px-2 py-1 text-[11px] font-semibold text-ink-secondary hover:text-ink cursor-pointer">
            <Calendar className="h-3 w-3" /> .ics
          </button>
          {resets.length > 1 && (
            <button type="button" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)} className="inline-flex items-center gap-1 rounded-lg border border-hairline surface-elevated px-2 py-1 text-[11px] font-semibold text-ink-secondary hover:text-ink cursor-pointer">
              All ({resets.length}) {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          )}
        </div>
      </div>
      {expanded && (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-1.5 pt-1 border-t border-hairline">
          {resets.map((r) => (
            <button key={r.poolId} type="button" onClick={() => onSelectPool(r.poolId)} className="rounded-xl surface-elevated px-2.5 py-1.5 text-left hover:border-strong cursor-pointer">
              <div className="font-semibold text-ink truncate">{r.name}</div>
              <div className="font-mono-tabular text-[11px] text-blue-500">{formatCountdown(r.ms, true)}</div>
            </button>
          ))}
        </div>
      )}
    </section>
  );
});
