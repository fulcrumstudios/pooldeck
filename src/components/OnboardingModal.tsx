import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { PLAN_TIERS, TIER_ORDER } from '../data/plans';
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
  const store = useDashboardStore.getState();
  const [tier, setTier] = useState(store.selectedTier);
  const [day, setDay] = useState(String(store.billingDayOfMonth));
  const [family, setFamily] = useState(store.familySharingEnabled);
  const [members, setMembers] = useState(String(Math.max(2, store.familyMemberCount)));

  const save = () => {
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

  const loadDemo = () => {
    const undo = undoPoint();
    store.loadDemoProfile();
    onNotify('Loaded Ultra 20x demo profile.', undo);
    onClose();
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

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-hairline">
        <button type="button" onClick={loadDemo} className="inline-flex items-center gap-1 rounded-xl surface-elevated border border-hairline px-3 py-1.5 font-semibold text-amber-500 hover:border-amber-500 cursor-pointer">
          <Sparkles className="h-3.5 w-3.5" /> Explore Ultra 20x Demo
        </button>
        <button type="button" onClick={save} className="rounded-xl bg-blue-600 px-4 py-1.5 font-bold text-white hover:bg-blue-500 cursor-pointer">
          Save Plan
        </button>
      </div>
    </Modal>
  );
}
