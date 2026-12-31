import { memo, useMemo } from 'react';
import { Scale, X } from 'lucide-react';
import { useNow } from '../hooks/useNow';
import { useDashboardFields } from '../store/useDashboardStore';
import { analyzePoolBalance } from '../utils/loadBalancer';

interface Props {
  onOpenOptimizer: () => void;
  onDismiss: () => void;
}

export const LoadBalanceSummaryBanner = memo(function LoadBalanceSummaryBanner({ onOpenOptimizer, onDismiss }: Props) {
  const quotas = useDashboardFields('pools', 'poolOrder', 'poolFlags', 'creditTranches');
  const now = useNow();
  const analysis = useMemo(() => analyzePoolBalance(quotas, now), [quotas, now]);
  const topRec = analysis.offloadRecommendations[0];
  if (!topRec && analysis.balanceScore >= 85) return null;

  return (
    <div className="surface-card rounded-2xl px-3.5 py-2.5 hidden sm:flex flex-wrap items-center justify-between gap-2 text-xs">
      <div className="flex items-center gap-2 min-w-0">
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 border border-emerald-500/25 px-2 py-0.5 font-mono-tabular text-[11px] font-bold text-emerald-600 dark:text-emerald-400 shrink-0">
          <Scale className="h-3 w-3" /> {analysis.balanceScore}/100
        </span>
        <span className="text-ink truncate">{topRec ? topRec.title : `${analysis.scoreLabel} across active pools.`}</span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button type="button" onClick={onOpenOptimizer} className="rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-500 cursor-pointer">
          Open Optimizer →
        </button>
        <button type="button" onClick={onDismiss} aria-label="Dismiss banner" className="p-1 text-ink-muted hover:text-ink cursor-pointer">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
});
