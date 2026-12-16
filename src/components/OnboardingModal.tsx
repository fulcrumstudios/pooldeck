import { useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { PLAN_TIERS, TIER_ORDER } from '../data/plans';
import type { PlanTierId } from '../types/dashboard';

interface Props {
  open: boolean;
  currentTier: PlanTierId;
  billingDay: number;
  familySharing: boolean;
  familyCount: number;
  onApply: (opts: { tierId: PlanTierId; billingDayOfMonth: number; familySharingEnabled: boolean; familyMemberCount: number; preserveUsage: boolean }) => void;
  onLoadDemo: () => void;
  onClose: () => void;
}

export function OnboardingModal({ open, currentTier, billingDay, familySharing, familyCount, onApply, onLoadDemo, onClose }: Props) {
  const [tier, setTier] = useState<PlanTierId>(currentTier);
  const [day, setDay] = useState(billingDay);
  const [family, setFamily] = useState(familySharing);
  const [members, setMembers] = useState(familyCount);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
      <div className="surface-card rounded-2xl max-w-xl w-full p-5 space-y-4 text-xs">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-extrabold text-ink">Choose Your Google AI Plan</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-ink-muted hover:text-ink cursor-pointer"><X className="h-4 w-4" /></button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {TIER_ORDER.map((id) => {
            const s = PLAN_TIERS[id];
            const active = tier === id;
            return (
              <button key={id} type="button" onClick={() => setTier(id)} className={`rounded-xl p-3 text-left border transition cursor-pointer ${active ? 'border-blue-500 bg-blue-500/10' : 'border-hairline surface-elevated hover:border-strong'}`}>
                <div className="flex items-center justify-between">
                  <span className="font-bold text-ink">{s.name}</span>
                  <span className="font-mono-tabular font-bold text-blue-500">${s.monthlyPriceUsd}/mo</span>
                </div>
                <p className="text-[11px] text-ink-secondary mt-1">{s.tagline}</p>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <label className="inline-flex items-center gap-1.5">
            <span className="text-ink-secondary">Billing day:</span>
            <input type="number" min={1} max={31} value={day} onChange={(e) => setDay(Number(e.target.value) || 15)} className="w-16 rounded-lg border border-hairline surface-elevated px-2 py-1 font-mono-tabular text-ink" />
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={family} onChange={(e) => setFamily(e.target.checked)} />
            <span className="text-ink-secondary">Family sharing</span>
          </label>
          {family && (
            <input type="number" min={2} max={6} value={members} onChange={(e) => setMembers(Number(e.target.value) || 2)} className="w-14 rounded-lg border border-hairline surface-elevated px-2 py-1 font-mono-tabular text-ink" />
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-hairline">
          <button type="button" onClick={() => { onLoadDemo(); onClose(); }} className="inline-flex items-center gap-1 rounded-xl surface-elevated border border-hairline px-3 py-1.5 font-semibold text-amber-500 hover:border-amber-500 cursor-pointer">
            <Sparkles className="h-3.5 w-3.5" /> Explore Ultra 20x Demo
          </button>
          <button type="button" onClick={() => { onApply({ tierId: tier, billingDayOfMonth: day, familySharingEnabled: family, familyMemberCount: family ? Math.max(2, members) : 1, preserveUsage: true }); onClose(); }} className="rounded-xl bg-blue-600 px-4 py-1.5 font-bold text-white hover:bg-blue-500 cursor-pointer">
            Save Plan
          </button>
        </div>
      </div>
    </div>
  );
}
