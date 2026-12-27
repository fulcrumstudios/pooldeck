import { useState } from 'react';
import { AlertTriangle, Sparkles } from 'lucide-react';
import { PLAN_TIERS, TIER_ORDER } from '../data/plans';
import { hasOwnData } from '../store/normalizeState';
import { undoPoint, useDashboardStore } from '../store/useDashboardStore';
import { Modal } from './ui/Modal';
import type { Notify } from './ui/Toast';

interface Props {
  onSaved: () => void;
  onNotify: Notify;
  onClose: () => void;
}

/** Reads a typed whole number and keeps it in range. An empty or unreadable field gives the fallback. */
function readWholeNumber(text: string, min: number, max: number, fallback: number): number {
  const value = Math.round(Number(text));
  return text.trim() && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

export function OnboardingModal({ onSaved, onNotify, onClose }: Props) {
  const initial = useDashboardStore.getState();
  const hasSavedData = useDashboardStore(hasOwnData);
  const [tier, setTier] = useState(initial.selectedTier);
  const [day, setDay] = useState(String(initial.billingDayOfMonth));
  const [family, setFamily] = useState(initial.familySharingEnabled);
  const [members, setMembers] = useState(String(Math.max(2, initial.familyMemberCount)));
  const [confirmingDemo, setConfirmingDemo] = useState(false);

  const save = () => {
    const store = useDashboardStore.getState();
    store.selectTier(tier, {
      billingDayOfMonth: readWholeNumber(day, 1, 31, store.billingDayOfMonth),
      familySharingEnabled: family,
      familyMemberCount: family ? readWholeNumber(members, 2, 6, 2) : 1,
      preserveUsage: true,
      completeOnboarding: true,
    });
    onSaved();
    onNotify(`Switched to ${PLAN_TIERS[tier].name}.`);
    onClose();
  };

  const applyDemo = () => {
    const undo = undoPoint();
    useDashboardStore.getState().loadDemoProfile();
    onNotify('Loaded Ultra 20x demo profile.', undo);
    onClose();
  };

  const handleDemoClick = () => {
    // Returning users with saved data must confirm before replacing persisted pools, history, and workflows.
    if (hasOwnData(useDashboardStore.getState())) {
      setConfirmingDemo(true);
      return;
    }
    applyDemo();
  };

  return (
    <Modal title="Choose Your Google AI Plan" width="max-w-xl" onClose={onClose}>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {TIER_ORDER.map((id) => {
          const spec = PLAN_TIERS[id];
          return (
            <button key={id} type="button" aria-pressed={tier === id} onClick={() => setTier(id)} className={`rounded-xl p-3 text-left border transition cursor-pointer ${tier === id ? 'border-blue-500 bg-blue-500/10' : 'border-hairline surface-elevated hover:border-strong'}`}>
              <div className="flex items-center justify-between">
                <span className="font-bold text-ink">{spec.name}</span>
                <span className="font-mono-tabular font-bold text-blue-500">${spec.monthlyPriceUsd}/mo</span>
              </div>
              <p className="text-[11px] text-ink-secondary mt-1">{spec.tagline}</p>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-3 pt-1">
        <label className="inline-flex items-center gap-1.5">
          <span className="text-ink-secondary">Billing day:</span>
          <input type="number" min={1} max={31} value={day} onChange={(e) => setDay(e.target.value)} className="w-16 rounded-lg border border-hairline surface-elevated px-2 py-1 font-mono-tabular text-ink" />
        </label>
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input type="checkbox" checked={family} onChange={(e) => setFamily(e.target.checked)} />
          <span className="text-ink-secondary">Family sharing</span>
        </label>
        {family && (
          <input type="number" min={2} max={6} value={members} onChange={(e) => setMembers(e.target.value)} aria-label="Family members" className="w-14 rounded-lg border border-hairline surface-elevated px-2 py-1 font-mono-tabular text-ink" />
        )}
      </div>

      {hasSavedData && confirmingDemo ? (
        <div role="alert" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-2.5">
          <div className="flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-bold text-ink">Replace your saved dashboard with Ultra 20x Demo?</p>
              <p className="text-[11px] text-ink-secondary">
                Your saved pools, usage logs, credit ledger, council sessions, and custom workflows will be replaced with synthetic placeholder data (API keys and sync connections stay). Export a JSON backup in Sync &amp; Setup first if you want to keep them.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmingDemo(false)}
              className="rounded-xl surface-elevated border border-hairline px-3 py-1.5 font-semibold text-ink-secondary hover:text-ink cursor-pointer"
            >
              Keep My Data
            </button>
            <button
              type="button"
              onClick={applyDemo}
              className="inline-flex items-center gap-1 rounded-xl bg-amber-600 px-3 py-1.5 font-bold text-white hover:bg-amber-500 cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5" /> Replace My Data with Ultra 20x Demo
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2 pt-2 border-t border-hairline">
          {hasSavedData && (
            <p className="text-[11px] text-ink-muted">
              Saved dashboard data detected — switching plans keeps your numbers intact. Loading demo mode requires confirmation because it replaces saved data.
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleDemoClick}
              className={`inline-flex items-center gap-1 rounded-xl surface-elevated border border-hairline px-3 py-1.5 font-semibold cursor-pointer ${
                hasSavedData
                  ? 'text-ink-secondary hover:border-amber-500/60 hover:text-amber-500'
                  : 'text-amber-500 hover:border-amber-500'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" /> {hasSavedData ? 'Load Ultra 20x Demo…' : 'Explore Ultra 20x Demo'}
            </button>
            <button type="button" onClick={save} className="rounded-xl bg-blue-600 px-4 py-1.5 font-bold text-white hover:bg-blue-500 cursor-pointer">
              Save Plan
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
