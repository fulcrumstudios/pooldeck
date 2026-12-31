import { memo, useState } from 'react';
import { CheckCircle2, Clock, Coins, Cpu, ExternalLink, Film, FlaskConical, HardDrive, RefreshCw, RotateCcw, ShieldCheck, SlidersHorizontal, Terminal, X } from 'lucide-react';
import { GOOGLE_CLAIM_CREDITS_URL, getPoolSunsetNotice } from '../data/plans';
import { useNow } from '../hooks/useNow';
import { clearDepletionFlag, pushToBridge } from '../store/bridgeSync';
import { useDashboardFields, useDashboardStore } from '../store/useDashboardStore';
import type { ActiveTab, PoolState } from '../types/dashboard';
import { computePoolApiValue, formatUsdWhole } from '../utils/apiValueEstimator';
import { computeCreditSummary } from '../utils/creditLedger';
import { formatCountdown, formatGb, getPoolResetInfo } from '../utils/resetTimers';
import { DualGauge } from './DualGauge';
import { ACCENT_STYLES, healthColorHex, type AccentToken } from './ui/AccentStyles';
import type { Notify } from './ui/Toast';

const POOL_ICON: Record<string, typeof Cpu> = {
  'gemini-app': Cpu, notebooklm: Cpu, antigravity: Terminal, 'antigravity-partner': Terminal,
  'openai-codex': Terminal, 'claude-code': Terminal, 'xai-grok': Terminal, jules: Terminal, 'gemini-cli': Terminal,
  'google-flow': Film, 'cloud-credits': Coins, 'google-one-storage': HardDrive,
};

/** A component of its own, so that the clock renders only this line again and not the whole card. */
function ResetCountdown({ pool }: { pool: PoolState }) {
  const billingDayOfMonth = useDashboardStore((s) => s.billingDayOfMonth);
  const now = useNow();
  const { primaryResetAt, secondaryResetAt, primaryLabel } = getPoolResetInfo(pool, billingDayOfMonth, now);
  const timeTo = (at: Date) => formatCountdown(at.getTime() - now.getTime(), true);

  return (
    <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted font-mono-tabular truncate">
      <Clock className="h-3 w-3 shrink-0" />
      {primaryResetAt ? `${primaryLabel}: ${timeTo(primaryResetAt)}` : primaryLabel}
      {secondaryResetAt ? ` · Wk ${timeTo(secondaryResetAt)}` : ''}
    </span>
  );
}

/** Shows that an agent reported the pool as used up, which keeps work away from it until the user takes that back. */
export function DepletionNotice({ poolId, onNotify }: { poolId: string; onNotify: Notify }) {
  const flag = useDashboardStore((s) => s.poolFlags[poolId]);
  if (!flag?.depleted) return null;
  const clear = () => {
    clearDepletionFlag(poolId);
    onNotify('Cleared. New tasks can go to this pool again.');
  };
  return (
    <div className="rounded-lg bg-amber-500/10 border border-amber-500/25 px-2.5 py-1 flex items-start justify-between gap-2 text-[11px] font-medium text-amber-700 dark:text-amber-300">
      <span title={flag.note} className="line-clamp-2 min-w-0 break-words">Reported as used up{flag.note ? `: ${flag.note}` : ''}</span>
      <button type="button" onClick={clear} className="font-bold hover:underline shrink-0 cursor-pointer">Clear</button>
    </div>
  );
}

function PercentBar({ pct, color }: { pct: number; color: string }) {
  return (
    <div className="h-2 rounded-full surface-subtle overflow-hidden">
      <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, backgroundColor: color }} />
    </div>
  );
}

function WindowsBody({ pool, styles }: { pool: PoolState; styles: AccentToken }) {
  const weeklyPct = pool.weeklyRemainingPct;
  if (pool.cadence === 'weekly_only') {
    return (
      <div className="flex items-center gap-3.5">
        <DualGauge primaryPct={weeklyPct} accent={pool.accent} centerLabel="WK" />
        <div className="flex-1 min-w-0 space-y-2 text-xs">
          <div>
            <div className="flex justify-between font-mono-tabular mb-1">
              <span className="text-ink-secondary">Shared Weekly Pool</span>
              <span className="font-bold text-ink">{weeklyPct}% left</span>
            </div>
            <PercentBar pct={weeklyPct} color={healthColorHex(weeklyPct, styles.hex)} />
          </div>
        </div>
      </div>
    );
  }
  // An empty week blocks the 5-hour window, however full it is.
  const windowPct = weeklyPct <= 0 ? 0 : pool.primaryRemainingPct;
  const windows = [
    { label: '5-Hour Window', pct: windowPct, hex: styles.hex },
    { label: 'Weekly Ceiling', pct: weeklyPct, hex: styles.hexSecondary },
  ];
  return (
    <div className="flex items-center gap-3.5">
      <DualGauge primaryPct={windowPct} secondaryPct={weeklyPct} accent={pool.accent} centerLabel="5H" />
      <div className="flex-1 min-w-0 space-y-2 text-xs">
        {windows.map(({ label, pct, hex }) => (
          <div key={label}>
            <div className="flex justify-between font-mono-tabular mb-1">
              <span className="text-ink-secondary">{label}</span>
              <span className="font-bold text-ink">{pct}% left</span>
            </div>
            <PercentBar pct={pct} color={healthColorHex(pct, hex)} />
          </div>
        ))}
        {pool.id === 'claude-code' && typeof pool.observedApiActivityUsd7d === 'number' && (
          <div className="text-[11px] text-ink-muted font-mono-tabular">
            Local CLI: ${pool.observedApiActivityUsd5h?.toFixed(2) ?? '0.00'} 5h · ${pool.observedApiActivityUsd7d.toFixed(0)} 7d
          </div>
        )}
      </div>
    </div>
  );
}

function CloudCreditsBody({ onOpenLedger }: { onOpenLedger: () => void }) {
  const creditTranches = useDashboardStore((s) => s.creditTranches);
  const monitoring = useDashboardStore((s) => s.googleLiveSync.monitoringSnapshot);
  const now = useNow();
  const { activeBalanceUsd, unclaimedUsd, currentMonthClaimed } = computeCreditSummary(creditTranches, now);
  return (
    <div className="space-y-2 text-xs">
      <div className="flex items-baseline justify-between">
        <span className="font-mono-tabular text-2xl font-extrabold text-emerald-600 dark:text-emerald-400">${activeBalanceUsd.toFixed(0)}</span>
        {unclaimedUsd > 0 && <span className="text-[11px] text-ink-muted">+${unclaimedUsd.toFixed(0)} unclaimed</span>}
      </div>
      <div className="flex items-center justify-between gap-2">
        {unclaimedUsd > 0 ? (
          <a href={GOOGLE_CLAIM_CREDITS_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-500">
            Claim ${unclaimedUsd.toFixed(0)} <ExternalLink className="h-3 w-3" />
          </a>
        ) : currentMonthClaimed ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="h-3.5 w-3.5" /> Monthly grant claimed
          </span>
        ) : (
          <span className="text-[11px] text-ink-muted">No grant this month</span>
        )}
        <button type="button" onClick={onOpenLedger} className="text-[11px] font-semibold text-blue-500 hover:underline cursor-pointer">
          FIFO Ledger →
        </button>
      </div>
      {monitoring && <div className="text-[11px] text-ink-muted font-mono-tabular">Live API: {monitoring.geminiApiRequests24h.toLocaleString()} reqs (24h)</div>}
    </div>
  );
}

function AmountBody({ pool, styles }: { pool: PoolState; styles: AccentToken }) {
  const isStorage = pool.metering === 'storage_gb';
  const usedPct = pool.limit > 0 ? Math.min(100, Math.round((pool.used / pool.limit) * 100)) : 0;
  const left = Math.max(0, Math.round((pool.limit - pool.used) * 100) / 100);
  return (
    <div className="space-y-2 text-xs">
      <div className="flex items-baseline justify-between font-mono-tabular">
        <span className="text-lg font-extrabold text-ink">
          {isStorage ? formatGb(pool.used) : left.toLocaleString()}
          <span className="ml-1 text-xs font-medium text-ink-muted">{isStorage ? `/ ${formatGb(pool.limit)}` : `${pool.unit} left`}</span>
        </span>
        <span className="text-[11px] font-bold text-ink-secondary">{isStorage ? `${usedPct}% used` : `${100 - usedPct}% open`}</span>
      </div>
      <PercentBar pct={isStorage ? usedPct : 100 - usedPct} color={healthColorHex(100 - usedPct, styles.hex)} />
    </div>
  );
}

function EntitlementsBody({ pool }: { pool: PoolState }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {(pool.entitlements ?? []).map((e) => (
        <span key={e.name} className={`rounded-lg px-2 py-0.5 text-[11px] font-semibold border ${e.available ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-600 dark:text-emerald-400' : 'surface-subtle border-hairline text-ink-muted'}`}>
          {e.available ? '✓ ' : ''}{e.name}
        </span>
      ))}
    </div>
  );
}

function ApiValuePill({ pool }: { pool: PoolState }) {
  const plan = useDashboardFields('selectedTier', 'creditTranches', 'externalSubscriptions');
  const now = useNow();
  const { cardHeadline, monthlyCeilingUsd } = computePoolApiValue(pool, plan, now);
  return (
    <div className="rounded-xl border border-amber-500/25 bg-amber-500/8 px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] font-mono-tabular">
      <span className="font-semibold text-amber-700 dark:text-amber-300 truncate">{cardHeadline}</span>
      <span className="font-bold text-ink-muted shrink-0">{formatUsdWhole(monthlyCeilingUsd)}/mo</span>
    </div>
  );
}

function PercentSlider({ label, pct, onChange }: { label: string; pct: number; onChange: (pct: number) => void }) {
  return (
    <label className="block space-y-1">
      <div className="flex justify-between"><span>{label}</span><span className="font-mono-tabular font-bold">{pct}%</span></div>
      <input type="range" min={0} max={100} value={pct} onChange={(e) => onChange(Number(e.target.value))} className="w-full pool-slider" />
    </label>
  );
}

/** Corrects a pool by hand. */
function AdjustPanel({ pool, onNotify }: { pool: PoolState; onNotify: Notify }) {
  const [hours, setHours] = useState('2');
  const [minutes, setMinutes] = useState('30');
  const actions = useDashboardStore.getState();
  const timeInput = 'w-12 rounded-md border border-hairline surface-card px-1.5 py-0.5 text-center font-mono-tabular';

  const setTimer = () => {
    actions.syncPoolRemainingTimer(pool.id, Number(hours) || 0, Number(minutes) || 0);
    onNotify(`Synced ${pool.shortName} reset timer.`);
  };
  const reset = () => {
    actions.resetPoolNow(pool.id);
    clearDepletionFlag(pool.id);
    void pushToBridge();
    onNotify(`Reset ${pool.shortName} to full.`, () => actions.restorePoolSnapshot(pool.id, pool));
  };
  const hide = () => {
    actions.updatePoolOverrides(pool.id, { visible: false });
    onNotify(`Hid ${pool.shortName}. You can show it again below the other pools.`, () => actions.updatePoolOverrides(pool.id, { visible: true }));
  };

  return (
    <div className="rounded-xl surface-elevated p-3 space-y-2.5 text-xs">
      {pool.metering === 'dual_percent' ? (
        pool.cadence === 'weekly_only' ? (
          <PercentSlider label="Weekly Remaining" pct={pool.weeklyRemainingPct} onChange={(pct) => actions.updatePoolPercent(pool.id, pct, pct)} />
        ) : (
          <>
            <PercentSlider label="5h Remaining" pct={pool.primaryRemainingPct} onChange={(pct) => actions.updatePoolPercent(pool.id, pct)} />
            <PercentSlider label="Weekly Remaining" pct={pool.weeklyRemainingPct} onChange={(pct) => actions.updatePoolPercent(pool.id, pool.primaryRemainingPct, pct)} />
            <div className="flex items-center gap-1.5 pt-1">
              <span className="text-[11px] text-ink-muted">Sync 5h timer:</span>
              <input type="number" min={0} max={24} value={hours} onChange={(e) => setHours(e.target.value)} aria-label="Hours left" className={timeInput} />
              <span>h</span>
              <input type="number" min={0} max={59} value={minutes} onChange={(e) => setMinutes(e.target.value)} aria-label="Minutes left" className={timeInput} />
              <span>m</span>
              <button type="button" onClick={setTimer} className="ml-auto rounded-md bg-blue-600 px-2 py-0.5 text-[11px] font-bold text-white cursor-pointer">Set</button>
            </div>
          </>
        )
      ) : pool.metering !== 'entitlement' && (
        <label className="block space-y-1">
          <div className="flex justify-between"><span>Used ({pool.unit})</span><span className="font-mono-tabular font-bold">{pool.used.toLocaleString()} / {pool.limit.toLocaleString()}</span></div>
          <input type="range" min={0} max={Math.max(1, pool.limit)} value={Math.min(pool.limit, pool.used)} onChange={(e) => actions.updatePoolNumeric(pool.id, Number(e.target.value))} className="w-full pool-slider" />
        </label>
      )}
      <div className="flex items-center justify-between pt-1 border-t border-hairline">
        <button type="button" onClick={reset} className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer">
          <RotateCcw className="h-3 w-3" /> Reset Full
        </button>
        <button type="button" onClick={hide} className="text-[11px] text-ink-muted hover:text-ink cursor-pointer">Hide Pool</button>
      </div>
    </div>
  );
}

interface PoolCardProps {
  pool: PoolState;
  /** The feature the user looks for, when this pool can do it. */
  matchedFeatureName?: string;
  highlighted?: boolean;
  refreshing?: boolean;
  onRefreshPool: (poolId: string) => void;
  onNotify: Notify;
  onNavigateTab: (tab: ActiveTab) => void;
}

export const PoolCard = memo(function PoolCard({ pool, matchedFeatureName, highlighted = false, refreshing = false, onRefreshPool, onNotify, onNavigateTab }: PoolCardProps) {
  const [adjustOpen, setAdjustOpen] = useState(false);
  const showApiValue = useDashboardStore((s) => s.valueDisplayMode === 'api_value');
  const styles = ACCENT_STYLES[pool.accent] ?? ACCENT_STYLES.blue;
  const Icon = POOL_ICON[pool.id] ?? FlaskConical;
  const sunset = getPoolSunsetNotice(pool.id);
  const iconButton = 'rounded-lg p-1.5 text-ink-muted hover:text-ink hover:bg-slate-500/10 cursor-pointer';

  return (
    <article id={`pool-card-${pool.id}`} className={`pool-card-opt surface-card rounded-2xl p-4 flex flex-col gap-3 transition ${styles.borderGlow} ${highlighted ? 'ring-2 ring-blue-500' : ''}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className={`h-8 w-8 rounded-xl border flex items-center justify-center shrink-0 ${styles.badge}`}>
            <Icon className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="text-sm font-bold text-ink leading-tight break-words">{pool.name}</h3>
              {pool.verifiedSource && (
                <span title={`Verified via ${pool.verifiedSource}`} className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-400 shrink-0">
                  <ShieldCheck className="h-2.5 w-2.5" /> Live
                </span>
              )}
            </div>
            <ResetCountdown pool={pool} />
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button type="button" onClick={() => onRefreshPool(pool.id)} aria-label={`Refresh ${pool.shortName}`} className={iconButton}>
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin text-blue-500' : ''}`} />
          </button>
          <button type="button" onClick={() => setAdjustOpen((v) => !v)} aria-label={`Adjust ${pool.shortName}`} aria-expanded={adjustOpen} className={iconButton}>
            {adjustOpen ? <X className="h-3.5 w-3.5" /> : <SlidersHorizontal className="h-3.5 w-3.5" />}
          </button>
          <a href={pool.officialUrl} target="_blank" rel="noreferrer" aria-label={`Open ${pool.shortName}`} className={iconButton}>
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>

      {matchedFeatureName && (
        <div className="rounded-lg bg-blue-500/10 border border-blue-500/25 px-2.5 py-1 text-[11px] font-semibold text-blue-600 dark:text-blue-300">Matches: {matchedFeatureName}</div>
      )}
      {sunset && (
        <div className="rounded-lg bg-amber-500/10 border border-amber-500/25 px-2.5 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">{sunset.text}</div>
      )}
      <DepletionNotice poolId={pool.id} onNotify={onNotify} />

      {pool.metering === 'dual_percent' ? (
        <WindowsBody pool={pool} styles={styles} />
      ) : pool.metering === 'cloud_vault' ? (
        <CloudCreditsBody onOpenLedger={() => onNavigateTab('credits')} />
      ) : pool.metering === 'entitlement' ? (
        <EntitlementsBody pool={pool} />
      ) : (
        <AmountBody pool={pool} styles={styles} />
      )}

      {showApiValue && <ApiValuePill pool={pool} />}

      {adjustOpen ? (
        <AdjustPanel pool={pool} onNotify={onNotify} />
      ) : pool.quickActions.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {pool.quickActions.map((qa) => (
            <button
              key={qa.id}
              type="button"
              onClick={() => onNotify(`${pool.shortName}: ${qa.label}`, useDashboardStore.getState().logQuickAction(pool.id, qa.delta, qa.label))}
              className="rounded-lg surface-elevated px-2 py-1 text-[11px] font-semibold text-ink-secondary hover:text-ink hover:border-strong transition cursor-pointer"
            >
              {qa.label}
            </button>
          ))}
        </div>
      )}
    </article>
  );
});
