import { useMemo, useState } from 'react';
import { Calendar, CheckCircle2, ExternalLink, Plus, Trash2 } from 'lucide-react';
import { GOOGLE_CLAIM_CREDITS_URL, PLAN_TIERS, getMonthString, isTierAtLeast } from '../data/plans';
import { useDashboardStore } from '../store/useDashboardStore';
import { computePlanApiValueSummary, formatUsdCompact, formatUsdWhole } from '../utils/apiValueEstimator';
import { buildPoolDeckIcsCalendar, downloadIcsFile } from '../utils/calendarExport';
import { calculatePlanRoi, computeCreditSummary, diagnoseCloudCreditHealth } from '../utils/creditLedger';
import { analyzeBurnRatePace } from '../utils/usageHistory';

interface CreditsAndRoiViewProps {
  now: Date;
  onNotify: (msg: string) => void;
}

export function CreditsAndRoiView({ now, onNotify }: CreditsAndRoiViewProps) {
  const state = useDashboardStore();
  const [spendUsd, setSpendUsd] = useState('5');
  const [spendLabel, setSpendLabel] = useState('Gemini API run');
  const [newGrantUsd, setNewGrantUsd] = useState(String(PLAN_TIERS[state.selectedTier].cloudMonthlyCreditUsd || 100));
  const [newGrantMonth, setNewGrantMonth] = useState(getMonthString(now));

  const actions = useDashboardStore.getState();
  const vault = useMemo(() => computeCreditSummary(state.creditTranches, now), [state.creditTranches, now]);
  const roi = useMemo(() => calculatePlanRoi(state, now), [state, now]);
  const apiVal = useMemo(() => computePlanApiValueSummary(state, now), [state, now]);
  const health = useMemo(() => diagnoseCloudCreditHealth(state, now), [state, now]);
  const pace = useMemo(() => analyzeBurnRatePace(state, now), [state, now]);
  const eligiblePerks = useMemo(() => state.perks.filter((p) => isTierAtLeast(state.selectedTier, p.minTier)), [state.perks, state.selectedTier]);

  return (
    <div className="space-y-4 text-xs">
      {/* API Value Showcase & ROI Summary */}
      <section className="surface-card rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-extrabold text-ink">
              {PLAN_TIERS[state.selectedTier].name} · {formatUsdCompact(apiVal.totalIncludedMonthlyCeilingUsd)}/mo API Value Ceiling
            </h2>
            <p className="text-ink-secondary">
              {apiVal.totalCeilingMultiplier.toFixed(0)}x your ${roi.effectiveMonthlyCostUsd.toFixed(2)}/mo subscription · SemiAnalysis Gemini compute benchmark: {formatUsdWhole(apiVal.semiAnalysisGeminiComputeUsd)}/mo ({apiVal.semiAnalysisMultiplier}x).
            </p>
          </div>
          <button
            type="button"
            onClick={() => { const { icsContent, eventCount } = buildPoolDeckIcsCalendar(state, now); downloadIcsFile(icsContent); onNotify(`Downloaded ${eventCount} calendar reminder(s).`); }}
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
            ['AGY Weekly Pace', pace.agyWeeklyStatus.replace('_', ' '), pace.agyWeeklyHeadline.slice(0, 36)],
          ].map(([k, v, sub]) => (
            <div key={k} className="rounded-xl surface-elevated p-3">
              <div className="text-[11px] text-ink-muted">{k}</div>
              <div className="text-lg font-extrabold text-ink">{v}</div>
              <div className="text-[10px] text-ink-secondary truncate">{sub}</div>
            </div>
          ))}
        </div>
      </section>

      {/* Credit Health Diagnostic */}
      <section className={`rounded-2xl border p-3.5 flex flex-wrap items-center justify-between gap-2 ${health.status === 'healthy' ? 'border-emerald-500/30 bg-emerald-500/8' : 'border-amber-500/35 bg-amber-500/10'}`}>
        <div>
          <div className="font-bold text-ink">{health.headline}</div>
          <div className="text-ink-secondary">{health.detail}</div>
        </div>
        <a href={health.actionUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-500 shrink-0">
          {health.actionLabel} <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </section>

      {/* FIFO Cloud Credit Ledger */}
      <section className="surface-card rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-ink">Cloud / AI Studio FIFO Credit Ledger</h3>
          {vault.unclaimedUsd > 0 ? (
            <button type="button" onClick={() => { actions.claimMonthlyCloudCredit(); onNotify('Marked monthly Cloud credit claimed!'); }} className="rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-500 cursor-pointer">
              Mark ${vault.unclaimedUsd.toFixed(0)} Claimed
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 font-semibold text-emerald-500"><CheckCircle2 className="h-3.5 w-3.5" /> Current month claimed</span>
          )}
        </div>

        <div className="space-y-1.5">
          {vault.sortedTranches.map((t) => {
            const rem = Math.max(0, t.grantedUsd - t.spentUsd);
            return (
              <div key={t.id} className="rounded-xl surface-elevated px-3 py-2 flex flex-wrap items-center justify-between gap-2 font-mono-tabular">
                <div>
                  <span className="font-bold text-ink">{t.grantMonth}</span>{' '}
                  <span className="text-ink-secondary">${rem.toFixed(2)} / ${t.grantedUsd.toFixed(2)} left</span>{' '}
                  <span className="text-[11px] text-ink-muted">· exp {t.expiresAt.slice(0, 10)}</span>
                </div>
                <div className="flex items-center gap-2">
                  {t.claimed ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-500"><CheckCircle2 className="h-3 w-3" /> Claimed</span>
                  ) : (
                    <button type="button" onClick={() => actions.claimMonthlyCloudCredit(t.id)} className="rounded-md bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white cursor-pointer">Claim</button>
                  )}
                  <button type="button" onClick={() => actions.deleteTranche(t.id)} aria-label="Delete tranche" className="text-ink-muted hover:text-rose-500 cursor-pointer"><Trash2 className="h-3.5 w-3.5" /></button>
                </div>
              </div>
            );
          })}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-2 border-t border-hairline">
          <div className="flex gap-1.5">
            <input type="number" step="0.5" value={spendUsd} onChange={(e) => setSpendUsd(e.target.value)} className="w-20 rounded-lg border border-hairline surface-elevated px-2 py-1 font-mono-tabular text-ink" />
            <input value={spendLabel} onChange={(e) => setSpendLabel(e.target.value)} placeholder="Spend note..." className="flex-1 rounded-lg border border-hairline surface-elevated px-2 py-1 text-ink" />
            <button type="button" onClick={() => { const res = actions.logCloudSpend(Number(spendUsd) || 0, spendLabel); onNotify(`Logged $${spendUsd} spend ($${res.appliedFromCreditsUsd} from credits).`); }} className="rounded-lg bg-blue-600 px-2.5 py-1 font-bold text-white cursor-pointer">
              Log Spend
            </button>
          </div>
          <div className="flex gap-1.5">
            <input value={newGrantMonth} onChange={(e) => setNewGrantMonth(e.target.value)} placeholder="YYYY-MM" className="w-24 rounded-lg border border-hairline surface-elevated px-2 py-1 font-mono-tabular text-ink" />
            <input type="number" value={newGrantUsd} onChange={(e) => setNewGrantUsd(e.target.value)} className="w-20 rounded-lg border border-hairline surface-elevated px-2 py-1 font-mono-tabular text-ink" />
            <button type="button" onClick={() => { actions.addManualTranche({ grantMonth: newGrantMonth, grantedUsd: Number(newGrantUsd) || 100, claimed: true }); onNotify('Added credit tranche.'); }} className="inline-flex items-center gap-1 rounded-lg surface-elevated border border-hairline px-2.5 py-1 font-semibold text-ink hover:border-strong cursor-pointer">
              <Plus className="h-3.5 w-3.5" /> Add Grant
            </button>
          </div>
        </div>
      </section>

      {/* Bundled Perks & Plan Benefits */}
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
                  <a href={p.actionUrl} target="_blank" rel="noreferrer" className="rounded-md bg-blue-600 px-2 py-0.5 text-[11px] font-bold text-white">Open</a>
                )}
                <button type="button" onClick={() => actions.togglePerk(p.id)} className="rounded-md border border-hairline surface-card px-2 py-0.5 text-[11px] font-semibold text-ink cursor-pointer">
                  {p.completed ? 'Claimed ✓' : 'Confirm'}
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Lightweight Usage History Trend */}
      {state.usageHistory.length > 1 && (
        <section className="surface-card rounded-2xl p-4 space-y-2">
          <h3 className="text-sm font-bold text-ink">Recent Antigravity Weekly Headroom Trend ({state.usageHistory.length} snapshots)</h3>
          <svg viewBox="0 0 360 72" className="w-full h-20">
            <polyline
              fill="none"
              stroke="#8B5CF6"
              strokeWidth="2.5"
              points={state.usageHistory.map((pt, i) => `${(i / Math.max(1, state.usageHistory.length - 1)) * 356 + 2},${68 - (pt.agyGeminiPct / 100) * 62}`).join(' ')}
            />
          </svg>
        </section>
      )}
    </div>
  );
}
