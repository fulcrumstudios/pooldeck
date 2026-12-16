import { memo, useState } from 'react';
import { CheckCircle2, Clock, Coins, Cpu, ExternalLink, Film, FlaskConical, HardDrive, RefreshCw, RotateCcw, ShieldCheck, SlidersHorizontal, Terminal, X } from 'lucide-react';
import { GOOGLE_CLAIM_CREDITS_URL, getPoolSunsetNotice } from '../data/plans';
import { useNow } from '../hooks/useNow';
import { useDashboardStore } from '../store/useDashboardStore';
import type { CreditTranche, LiveCloudMonitoringSnapshot, PoolState } from '../types/dashboard';
import { formatUsdWhole, type PoolApiValueBreakdown } from '../utils/apiValueEstimator';
import { computeCreditSummary } from '../utils/creditLedger';
import { formatCountdown, formatGb, getPoolResetInfo } from '../utils/resetTimers';
import { DualGauge } from './DualGauge';
import { ACCENT_STYLES, healthColorHex } from './ui/AccentStyles';

/** Leaf countdown so only this text node ticks — never the whole PoolCard tree. */
const LiveResetBadge = memo(function LiveResetBadge({ pool, billingDayOfMonth }: { pool: PoolState; billingDayOfMonth: number }) {
  const initialInfo = getPoolResetInfo(pool, billingDayOfMonth, new Date());
  const needsSecondTick = Boolean(initialInfo.primaryResetAt && initialInfo.primaryResetAt.getTime() - Date.now() < 3600_000);
  const now = useNow(needsSecondTick ? 1000 : 60_000);
  const info = getPoolResetInfo(pool, billingDayOfMonth, now);
  const pMs = info.primaryResetAt ? info.primaryResetAt.getTime() - now.getTime() : null;
  const sMs = info.secondaryResetAt ? info.secondaryResetAt.getTime() - now.getTime() : null;

  return (
    <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted font-mono-tabular truncate">
      <Clock className="h-3 w-3 shrink-0" />
      {pMs !== null && pMs > 0 ? `${info.primaryLabel}: ${formatCountdown(pMs, true)}` : info.primaryLabel}
      {sMs !== null && sMs > 0 ? ` · Wk ${formatCountdown(sMs, true)}` : ''}
    </span>
  );
});

const POOL_ICON: Record<string, typeof Cpu> = {
  'gemini-app': Cpu, notebooklm: Cpu, antigravity: Terminal, 'antigravity-partner': Terminal,
  'openai-codex': Terminal, 'claude-code': Terminal, jules: Terminal, 'gemini-cli': Terminal,
  'google-flow': Film, 'cloud-credits': Coins, 'google-one-storage': HardDrive,
};

interface PoolCardProps {
  pool: PoolState;
  billingDayOfMonth: number;
  creditTranches: CreditTranche[];
  monitoringSnapshot?: LiveCloudMonitoringSnapshot | null;
  matchedFeatureName?: string | null;
  apiValueBreakdown?: PoolApiValueBreakdown | null;
  highlighted?: boolean;
  refreshing?: boolean;
  onRefreshPool: (poolId: string) => void;
  onNotify: (msg: string, undo?: () => void) => void;
  onNavigateTab: (tab: 'credits' | 'integrations') => void;
}

export const PoolCard = memo(function PoolCard({
  pool,
  billingDayOfMonth,
  creditTranches,
  monitoringSnapshot,
  matchedFeatureName,
  apiValueBreakdown,
  highlighted = false,
  refreshing = false,
  onRefreshPool,
  onNotify,
  onNavigateTab,
}: PoolCardProps) {
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [syncHrs, setSyncHrs] = useState('2');
  const [syncMins, setSyncMins] = useState('30');

  const styles = ACCENT_STYLES[pool.accent] ?? ACCENT_STYLES.blue;
  const Icon = POOL_ICON[pool.id] ?? FlaskConical;
  const vault = pool.metering === 'cloud_vault' ? computeCreditSummary(creditTranches) : null;
  const sunset = getPoolSunsetNotice(pool.id);
  const remainingNumeric = Math.max(0, Math.round((pool.limit - pool.used) * 100) / 100);
  const usedPct = pool.limit > 0 ? Math.min(100, Math.round((pool.used / pool.limit) * 100)) : 0;
  const remPct = pool.metering === 'dual_percent' ? Math.min(pool.primaryRemainingPct, pool.weeklyRemainingPct) : Math.max(0, 100 - usedPct);
  const barHex = healthColorHex(remPct, styles.hex);
  const effective5h = pool.weeklyRemainingPct <= 0 ? 0 : pool.primaryRemainingPct;

  const actions = useDashboardStore.getState();

  return (
    <article
      id={`pool-card-${pool.id}`}
      className={`pool-card-opt surface-card rounded-2xl p-4 flex flex-col gap-3 transition ${styles.borderGlow} ${highlighted ? 'ring-2 ring-blue-500' : ''}`}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className={`h-8 w-8 rounded-xl border flex items-center justify-center shrink-0 ${styles.badge}`}>
            <Icon className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h3 className="text-sm font-bold text-ink truncate">{pool.name}</h3>
              {pool.verifiedSource && (
                <span title={`Verified via ${pool.verifiedSource}`} className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-400 shrink-0">
                  <ShieldCheck className="h-2.5 w-2.5" /> Live
                </span>
              )}
            </div>
            <LiveResetBadge pool={pool} billingDayOfMonth={billingDayOfMonth} />
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button type="button" onClick={() => onRefreshPool(pool.id)} aria-label={`Refresh ${pool.shortName}`} className="rounded-lg p-1.5 text-ink-muted hover:text-ink hover:bg-slate-500/10 cursor-pointer">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin text-blue-500' : ''}`} />
          </button>
          <button type="button" onClick={() => setAdjustOpen((v) => !v)} aria-label={`Adjust ${pool.shortName}`} className="rounded-lg p-1.5 text-ink-muted hover:text-ink hover:bg-slate-500/10 cursor-pointer">
            {adjustOpen ? <X className="h-3.5 w-3.5" /> : <SlidersHorizontal className="h-3.5 w-3.5" />}
          </button>
          <a href={pool.officialUrl} target="_blank" rel="noreferrer" aria-label={`Open ${pool.shortName}`} className="rounded-lg p-1.5 text-ink-muted hover:text-ink hover:bg-slate-500/10">
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>

      {matchedFeatureName && (
        <div className="rounded-lg bg-blue-500/10 border border-blue-500/25 px-2.5 py-1 text-[11px] font-semibold text-blue-600 dark:text-blue-300">
          Matches: {matchedFeatureName}
        </div>
      )}
      {sunset && (
        <div className="rounded-lg bg-amber-500/10 border border-amber-500/25 px-2.5 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
          {sunset.text}
        </div>
      )}

      {/* Metering Body */}
      {pool.metering === 'dual_percent' && (
        <div className="flex items-center gap-3.5">
          <DualGauge primaryPct={effective5h} secondaryPct={pool.weeklyRemainingPct} accent={pool.accent} centerLabel="5H" />
          <div className="flex-1 min-w-0 space-y-2 text-xs">
            <div>
              <div className="flex justify-between font-mono-tabular mb-1">
                <span className="text-ink-secondary">5-Hour Window</span>
                <span className="font-bold text-ink">{effective5h}% left</span>
              </div>
              <div className="h-2 rounded-full surface-subtle overflow-hidden">
                <div className="h-full rounded-full transition-all" style={{ width: `${effective5h}%`, backgroundColor: healthColorHex(effective5h, styles.hex) }} />
              </div>
            </div>
            <div>
              <div className="flex justify-between font-mono-tabular mb-1">
                <span className="text-ink-secondary">Weekly Ceiling</span>
                <span className="font-bold text-ink">{pool.weeklyRemainingPct}% left</span>
              </div>
              <div className="h-2 rounded-full surface-subtle overflow-hidden">
                <div className="h-full rounded-full transition-all" style={{ width: `${pool.weeklyRemainingPct}%`, backgroundColor: healthColorHex(pool.weeklyRemainingPct, styles.hexSecondary) }} />
              </div>
            </div>
            {pool.id === 'claude-code' && typeof pool.observedApiActivityUsd7d === 'number' && (
              <div className="text-[11px] text-ink-muted font-mono-tabular">
                Local CLI: ${pool.observedApiActivityUsd5h?.toFixed(2) ?? '0.00'} 5h · ${pool.observedApiActivityUsd7d.toFixed(0)} 7d
              </div>
            )}
          </div>
        </div>
      )}

      {pool.metering === 'cloud_vault' && vault && (
        <div className="space-y-2 text-xs">
          <div className="flex items-baseline justify-between">
            <span className="font-mono-tabular text-2xl font-extrabold text-emerald-600 dark:text-emerald-400">
              ${vault.activeBalanceUsd.toFixed(0)}
            </span>
            <span className="text-[11px] text-ink-muted">
              {vault.unclaimedUsd > 0 ? `+$${vault.unclaimedUsd.toFixed(0)} unclaimed` : 'Current month claimed'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            {vault.unclaimedUsd > 0 ? (
              <a href={GOOGLE_CLAIM_CREDITS_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-500">
                Claim ${vault.unclaimedUsd.toFixed(0)} <ExternalLink className="h-3 w-3" />
              </a>
            ) : (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" /> Monthly grant claimed
              </span>
            )}
            <button type="button" onClick={() => onNavigateTab('credits')} className="text-[11px] font-semibold text-blue-500 hover:underline cursor-pointer">
              FIFO Ledger →
            </button>
          </div>
          {monitoringSnapshot && (
            <div className="text-[11px] text-ink-muted font-mono-tabular">
              Live API: {monitoringSnapshot.geminiApiRequests24h.toLocaleString()} reqs (24h)
            </div>
          )}
        </div>
      )}

      {(pool.metering === 'numeric_credits' || pool.metering === 'daily_tasks' || pool.metering === 'daily_requests' || pool.metering === 'storage_gb') && (
        <div className="space-y-2 text-xs">
          <div className="flex items-baseline justify-between font-mono-tabular">
            <span className="text-lg font-extrabold text-ink">
              {pool.metering === 'storage_gb' ? formatGb(pool.used) : remainingNumeric.toLocaleString()}
              <span className="ml-1 text-xs font-medium text-ink-muted">
                {pool.metering === 'storage_gb' ? `/ ${formatGb(pool.limit)}` : `${pool.unit} left`}
              </span>
            </span>
            <span className="text-[11px] font-bold text-ink-secondary">
              {pool.metering === 'storage_gb' ? `${usedPct}% used` : `${100 - usedPct}% open`}
            </span>
          </div>
          <div className="h-2 rounded-full surface-subtle overflow-hidden">
            <div className="h-full rounded-full transition-all" style={{ width: `${pool.metering === 'storage_gb' ? usedPct : 100 - usedPct}%`, backgroundColor: barHex }} />
          </div>
        </div>
      )}

      {pool.metering === 'entitlement' && (
        <div className="flex flex-wrap gap-1.5">
          {(pool.entitlements ?? []).map((e) => (
            <span key={e.name} className={`rounded-lg px-2 py-0.5 text-[11px] font-semibold border ${e.available ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-600 dark:text-emerald-400' : 'surface-subtle border-hairline text-ink-muted'}`}>
              {e.available ? '✓ ' : ''}{e.name}
            </span>
          ))}
        </div>
      )}

      {/* API Value Pill */}
      {apiValueBreakdown && (
        <div className="rounded-xl border border-amber-500/25 bg-amber-500/8 px-2.5 py-1.5 flex items-center justify-between text-[11px] font-mono-tabular">
          <span className="font-semibold text-amber-700 dark:text-amber-300 truncate">{apiValueBreakdown.cardHeadline}</span>
          <span className="font-bold text-ink-muted shrink-0">{formatUsdWhole(apiValueBreakdown.monthlyCeilingUsd)}/mo</span>
        </div>
      )}

      {/* Quick Actions */}
      {pool.quickActions.length > 0 && !adjustOpen && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {pool.quickActions.map((qa) => (
            <button
              key={qa.id}
              type="button"
              onClick={() => {
                const prev = useDashboardStore.getState().pools[pool.id];
                actions.logQuickAction(pool.id, qa.delta, qa.label);
                onNotify(`${pool.shortName}: ${qa.label}`, prev && pool.metering !== 'cloud_vault' ? () => actions.restorePoolSnapshot(pool.id, prev) : undefined);
              }}
              className="rounded-lg surface-elevated px-2 py-1 text-[11px] font-semibold text-ink-secondary hover:text-ink hover:border-strong transition cursor-pointer"
            >
              {qa.label}
            </button>
          ))}
        </div>
      )}

      {/* Compact Manual Adjust Drawer */}
      {adjustOpen && (
        <div className="rounded-xl surface-elevated p-3 space-y-2.5 text-xs">
          {pool.metering === 'dual_percent' ? (
            <>
              <label className="block space-y-1">
                <div className="flex justify-between"><span>5h Remaining</span><span className="font-mono-tabular font-bold">{pool.primaryRemainingPct}%</span></div>
                <input type="range" min={0} max={100} value={pool.primaryRemainingPct} onChange={(e) => actions.updatePoolPercent(pool.id, Number(e.target.value))} className="w-full pool-slider" />
              </label>
              <label className="block space-y-1">
                <div className="flex justify-between"><span>Weekly Remaining</span><span className="font-mono-tabular font-bold">{pool.weeklyRemainingPct}%</span></div>
                <input type="range" min={0} max={100} value={pool.weeklyRemainingPct} onChange={(e) => actions.updatePoolPercent(pool.id, pool.primaryRemainingPct, Number(e.target.value))} className="w-full pool-slider" />
              </label>
              <div className="flex items-center gap-1.5 pt-1">
                <span className="text-[11px] text-ink-muted">Sync 5h timer:</span>
                <input type="number" min={0} max={24} value={syncHrs} onChange={(e) => setSyncHrs(e.target.value)} className="w-12 rounded-md border border-hairline surface-card px-1.5 py-0.5 text-center font-mono-tabular" />
                <span>h</span>
                <input type="number" min={0} max={59} value={syncMins} onChange={(e) => setSyncMins(e.target.value)} className="w-12 rounded-md border border-hairline surface-card px-1.5 py-0.5 text-center font-mono-tabular" />
                <span>m</span>
                <button type="button" onClick={() => { actions.syncPoolRemainingTimer(pool.id, Number(syncHrs) || 0, Number(syncMins) || 0); onNotify(`Synced ${pool.shortName} reset timer.`); }} className="ml-auto rounded-md bg-blue-600 px-2 py-0.5 text-[11px] font-bold text-white cursor-pointer">
                  Set
                </button>
              </div>
            </>
          ) : pool.metering !== 'entitlement' && (
            <label className="block space-y-1">
              <div className="flex justify-between"><span>Used ({pool.unit})</span><span className="font-mono-tabular font-bold">{pool.used.toLocaleString()} / {pool.limit.toLocaleString()}</span></div>
              <input type="range" min={0} max={Math.max(1, pool.limit)} value={Math.min(pool.limit, pool.used)} onChange={(e) => actions.updatePoolNumeric(pool.id, Number(e.target.value))} className="w-full pool-slider" />
            </label>
          )}
          <div className="flex items-center justify-between pt-1 border-t border-hairline">
            <button type="button" onClick={() => { const prev = useDashboardStore.getState().pools[pool.id]; actions.resetPoolNow(pool.id); onNotify(`Reset ${pool.shortName} to full.`, prev ? () => actions.restorePoolSnapshot(pool.id, prev) : undefined); }} className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer">
              <RotateCcw className="h-3 w-3" /> Reset Full
            </button>
            <button type="button" onClick={() => actions.updatePoolOverrides(pool.id, { visible: false })} className="text-[11px] text-ink-muted hover:text-ink cursor-pointer">
              Hide Pool
            </button>
          </div>
        </div>
      )}
    </article>
  );
});
