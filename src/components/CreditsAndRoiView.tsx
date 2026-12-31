import { useMemo, useState } from 'react';
import { Calendar, CheckCircle2, ExternalLink, Plus, Trash2 } from 'lucide-react';
import { GOOGLE_CLAIM_CREDITS_URL, PLAN_TIERS, getMonthString, isTierAtLeast } from '../data/plans';
import { useNow } from '../hooks/useNow';
import { usePlanValue } from '../hooks/usePlanValue';
import { undoPoint, useDashboardFields, useDashboardStore } from '../store/useDashboardStore';
import { formatUsdCompact, formatUsdWhole } from '../utils/apiValueEstimator';
import { downloadReminders } from '../utils/calendarExport';
import { computeCreditSummary, diagnoseCloudCreditHealth } from '../utils/creditLedger';
import { analyzeBurnRatePace } from '../utils/usageHistory';
import { DepletionNotice } from './PoolCard';
import type { Notify } from './ui/Toast';

const FIELD = 'rounded-lg border border-hairline surface-elevated px-2 py-1 text-ink';

export function CreditsAndRoiView({ onNotify }: { onNotify: Notify }) {
  const data = useDashboardFields('selectedTier', 'creditTranches', 'pools', 'poolFlags', 'apiBillingMode', 'prepayBalanceUsd', 'perks', 'usageHistory');
  const { selectedTier, creditTranches, perks, usageHistory } = data;
  const now = useNow();
  const { apiValue, roi } = usePlanValue();
  const [spendUsd, setSpendUsd] = useState('5');
  const [spendLabel, setSpendLabel] = useState('Gemini API run');
  const [newGrantUsd, setNewGrantUsd] = useState(String(PLAN_TIERS[selectedTier].cloudMonthlyCreditUsd || 100));
  const [newGrantMonth, setNewGrantMonth] = useState(getMonthString(now));

  const actions = useDashboardStore.getState();
  const vault = useMemo(() => computeCreditSummary(creditTranches, now), [creditTranches, now]);
  const health = diagnoseCloudCreditHealth(data, now);
  const pace = analyzeBurnRatePace(data, now);
  const eligiblePerks = perks.filter((p) => isTierAtLeast(selectedTier, p.minTier));
  const canLogSpend = Number(spendUsd) > 0;

  /** Changes the ledger and offers to take it back. Logged spend also shows in the pool, the perks and the usage log. */
  const editLedger = (change: () => string | null) => {
    const undo = undoPoint('creditTranches', 'pools', 'perks', 'usageLogs');
    const done = change();
    if (done) onNotify(done, undo);
  };
  const claim = (trancheId?: string) =>
    editLedger(() => {
      actions.claimMonthlyCloudCredit(trancheId);
      return 'Marked monthly Cloud credit claimed!';
    });
  const deleteTranche = (id: string, month: string) =>
    editLedger(() => {
      actions.deleteTranche(id);
      return `Deleted the ${month} grant.`;
    });
  const logSpend = () =>
    editLedger(() => {
      const { appliedFromCreditsUsd } = actions.logCloudSpend(Number(spendUsd), spendLabel.trim() || 'Cloud API spend');
      return `Logged $${Number(spendUsd).toFixed(2)} spend ($${appliedFromCreditsUsd.toFixed(2)} from credits).`;
    });
  const addGrant = () =>
    editLedger(() => {
      if (actions.addManualTranche({ grantMonth: newGrantMonth.trim(), grantedUsd: Number(newGrantUsd), claimed: true })) return 'Added credit tranche.';
      onNotify(`Enter a month like ${getMonthString(now)} and an amount above $0.`);
      return null;
    });

  return (
    <div className="space-y-4 text-xs">
      <section className="surface-card rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-extrabold text-ink">
              {PLAN_TIERS[selectedTier].name} · {formatUsdCompact(apiValue.totalIncludedMonthlyCeilingUsd)}/mo estimated API equivalent
            </h2>
            <p className="text-ink-secondary">
              Estimated cost at full usage, based on built-in reference figures. Actual usage and prices vary.
            </p>
            <details className="mt-1 text-ink-secondary">
              <summary className="cursor-pointer font-semibold">How this estimate works</summary>
              Gemini compute ({formatUsdWhole(apiValue.semiAnalysisGeminiComputeUsd)}/mo) plus the estimates for
              partner models, Flow, Colab, Cloud credits, storage and other tools
              ({formatUsdWhole(apiValue.totalIncludedMonthlyCeilingUsd - apiValue.semiAnalysisGeminiComputeUsd)}/mo).
              This is a comparison only. Your available credits are shown in the ledger.
            </details>
          </div>
          <button
            type="button"
            onClick={() => onNotify(`Downloaded ${downloadReminders(useDashboardStore.getState())} calendar reminder(s).`)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-hairline surface-elevated px-3 py-1.5 font-semibold text-ink hover:border-strong cursor-pointer"
          >
            <Calendar className="h-3.5 w-3.5" /> Export Reminders (.ics)
          </button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 font-mono-tabular">
          {[
            ['Realized Value', `$${roi.totalRealizedMonthlyValueUsd.toFixed(0)}/mo`, `${roi.coveragePct}% of plan cost`],
            ['Active Cloud Stack', `$${vault.activeBalanceUsd.toFixed(2)}`, vault.unclaimedUsd > 0 ? `+$${vault.unclaimedUsd.toFixed(0)} unclaimed` : '12-mo FIFO'],
            ['Expiring <60d', `$${vault.expiringSoonUsd.toFixed(2)}`, `${vault.expiringSoonCount} tranche(s)`],
            ['AGY Weekly Pace', pace.agyWeeklyStatus.replace('_', ' '), pace.agyWeeklyHeadline],
          ].map(([title, value, detail]) => (
            <div key={title} className="rounded-xl surface-elevated p-3">
              <div className="text-[11px] text-ink-muted">{title}</div>
              <div className="text-lg font-extrabold text-ink">{value}</div>
              <div title={detail} className="text-[10px] text-ink-secondary truncate">{detail}</div>
            </div>
          ))}
        </div>
      </section>

      <section className={`rounded-2xl border p-3.5 space-y-2 ${health.status === 'healthy' ? 'border-emerald-500/30 bg-emerald-500/8' : 'border-amber-500/35 bg-amber-500/10'}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-bold text-ink">{health.headline}</div>
            <div className="text-ink-secondary">{health.detail}</div>
          </div>
          <a href={health.actionUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-500 shrink-0">
            {health.actionLabel} <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
        <DepletionNotice poolId="cloud-credits" onNotify={onNotify} />
      </section>

      <section className="surface-card rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-ink">Cloud / AI Studio FIFO Credit Ledger</h3>
          {vault.unclaimedUsd > 0 ? (
            <button type="button" onClick={() => claim()} className="rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-500 cursor-pointer">
              Mark ${vault.unclaimedUsd.toFixed(0)} Claimed
            </button>
          ) : vault.currentMonthClaimed && (
            <span className="inline-flex items-center gap-1 font-semibold text-emerald-500"><CheckCircle2 className="h-3.5 w-3.5" /> Current month claimed</span>
          )}
        </div>

        <div className="space-y-1.5">
          {vault.sortedTranches.map((t) => (
            <div key={t.id} className="rounded-xl surface-elevated px-3 py-2 flex flex-wrap items-center justify-between gap-2 font-mono-tabular">
              <div>
                <span className="font-bold text-ink">{t.grantMonth}</span>{' '}
                <span className="text-ink-secondary">${Math.max(0, t.grantedUsd - t.spentUsd).toFixed(2)} / ${t.grantedUsd.toFixed(2)} left</span>{' '}
                <span className="text-[11px] text-ink-muted">· exp {t.expiresAt.slice(0, 10)}</span>
              </div>
              <div className="flex items-center gap-2">
                {t.claimed ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-500"><CheckCircle2 className="h-3 w-3" /> Claimed</span>
                ) : (
                  <button type="button" onClick={() => claim(t.id)} className="rounded-md bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white cursor-pointer">Claim</button>
                )}
                <button type="button" onClick={() => deleteTranche(t.id, t.grantMonth)} aria-label={`Delete the ${t.grantMonth} grant`} className="text-ink-muted hover:text-rose-500 cursor-pointer"><Trash2 className="h-3.5 w-3.5" /></button>
              </div>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-2 border-t border-hairline">
          <div className="flex gap-1.5">
            <input type="number" min={0} step="0.5" value={spendUsd} onChange={(e) => setSpendUsd(e.target.value)} aria-label="Spend in USD" className={`w-20 font-mono-tabular ${FIELD}`} />
            <input value={spendLabel} onChange={(e) => setSpendLabel(e.target.value)} placeholder="Spend note..." className={`flex-1 min-w-0 ${FIELD}`} />
            <button type="button" disabled={!canLogSpend} onClick={logSpend} className="rounded-lg bg-blue-600 px-2.5 py-1 font-bold text-white hover:bg-blue-500 disabled:opacity-50 cursor-pointer">Log Spend</button>
          </div>
          <div className="flex gap-1.5">
            <input value={newGrantMonth} onChange={(e) => setNewGrantMonth(e.target.value)} placeholder="YYYY-MM" aria-label="Grant month" className={`w-24 font-mono-tabular ${FIELD}`} />
            <input type="number" min={0} value={newGrantUsd} onChange={(e) => setNewGrantUsd(e.target.value)} aria-label="Grant in USD" className={`w-20 font-mono-tabular ${FIELD}`} />
            <button type="button" onClick={addGrant} className="inline-flex items-center gap-1 rounded-lg surface-elevated border border-hairline px-2.5 py-1 font-semibold text-ink hover:border-strong cursor-pointer">
              <Plus className="h-3.5 w-3.5" /> Add Grant
            </button>
          </div>
        </div>
      </section>

      <section className="surface-card rounded-2xl p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-ink">Included Plan Perks &amp; Benefits</h3>
          <a href={GOOGLE_CLAIM_CREDITS_URL} target="_blank" rel="noreferrer" className="text-[11px] font-semibold text-blue-500 hover:underline">AI Studio Billing →</a>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {eligiblePerks.map((p) => (
            <div key={p.id} className="rounded-xl surface-elevated p-2.5 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-bold text-ink flex items-center gap-1.5">
                  {p.completed && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />}
                  <span className="truncate">{p.title}</span>
                </div>
                <p className="text-[11px] text-ink-muted">{p.note}</p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {!p.completed && p.actionUrl && (
                  <a href={p.actionUrl} target="_blank" rel="noreferrer" className="rounded-md bg-blue-600 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-blue-500">Open</a>
                )}
                <button type="button" onClick={() => actions.togglePerk(p.id)} className="rounded-md border border-hairline surface-card px-2 py-0.5 text-[11px] font-semibold text-ink hover:border-strong cursor-pointer">
                  {p.completed ? 'Claimed ✓' : 'Confirm'}
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {usageHistory.length > 1 && (
        <section className="surface-card rounded-2xl p-4 space-y-2">
          <h3 className="text-sm font-bold text-ink">Recent Antigravity Weekly Headroom Trend ({usageHistory.length} snapshots)</h3>
          <svg viewBox="0 0 360 72" className="w-full h-20" role="img" aria-label="Weekly Antigravity headroom over time">
            <polyline
              fill="none"
              stroke="#8B5CF6"
              strokeWidth="2.5"
              points={usageHistory.map((pt, i) => `${(i / (usageHistory.length - 1)) * 356 + 2},${68 - (pt.agyGeminiPct / 100) * 62}`).join(' ')}
            />
          </svg>
        </section>
      )}
    </div>
  );
}
