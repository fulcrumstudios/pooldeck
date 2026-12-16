import { useMemo, useState } from 'react';
import { Check, Copy, Sparkles, X } from 'lucide-react';
import type { DashboardState } from '../types/dashboard';
import { buildGeminiSelfAuditPrompt, detectUnverifiedDashboardGaps, parseGeminiSelfAuditReply, type SelfAuditProposalItem } from '../utils/geminiSelfAudit';

interface Props {
  open: boolean;
  state: DashboardState;
  onApplyProposals: (proposals: SelfAuditProposalItem[]) => number;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function GeminiSelfAuditModal({ open, state, onApplyProposals, onClose, onNotify }: Props) {
  const { gaps, skippedLiveLabels } = useMemo(() => detectUnverifiedDashboardGaps(state), [state]);
  const [selected, setSelected] = useState<string[]>(() => gaps.map((g) => g.id));
  const [mariner, setMariner] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [proposals, setProposals] = useState<SelfAuditProposalItem[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);

  if (!open) return null;

  const prompt = buildGeminiSelfAuditPrompt(state, selected.length ? selected : gaps.map((g) => g.id), { includeMarinerInstructions: mariner });

  const handleParse = () => {
    setErr(null);
    try {
      const res = parseGeminiSelfAuditReply(replyText, state);
      setProposals(res.proposals);
      setWarnings(res.warnings);
      if (res.proposals.length === 0) setErr('No verified updates found in Gemini reply.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not parse Gemini JSON.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
      <div className="surface-card rounded-2xl max-w-2xl w-full max-h-[88vh] overflow-y-auto p-5 space-y-3.5 text-xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2"><Sparkles className="h-4 w-4 text-blue-500" /><h3 className="text-sm font-bold text-ink">Ask My Gemini — Missing Data Auto-Fill</h3></div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-ink-muted hover:text-ink cursor-pointer"><X className="h-4 w-4" /></button>
        </div>

        {skippedLiveLabels.length > 0 && (
          <div className="text-[11px] text-emerald-500">Skipped live-verified pools (&lt;24h): {skippedLiveLabels.join(', ')}</div>
        )}

        <div className="flex flex-wrap gap-1.5">
          {gaps.map((g) => {
            const on = selected.includes(g.id);
            return (
              <button key={g.id} type="button" onClick={() => setSelected((prev) => (on ? prev.filter((x) => x !== g.id) : [...prev, g.id]))} className={`rounded-lg px-2.5 py-1 font-semibold border cursor-pointer ${on ? 'bg-blue-600 border-blue-600 text-white' : 'surface-elevated border-hairline text-ink-secondary'}`}>
                {g.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between">
          <label className="inline-flex items-center gap-1.5 text-ink-secondary cursor-pointer">
            <input type="checkbox" checked={mariner} onChange={(e) => setMariner(e.target.checked)} /> Include Project Mariner instructions
          </label>
          <button type="button" onClick={() => { navigator.clipboard?.writeText(prompt); onNotify('Copied Ask My Gemini prompt — paste into gemini.google.com!'); }} className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 font-bold text-white cursor-pointer">
            <Copy className="h-3.5 w-3.5" /> Copy Prompt
          </button>
        </div>

        <textarea value={replyText} onChange={(e) => setReplyText(e.target.value)} rows={5} placeholder="Paste Gemini's JSON reply here..." className="w-full rounded-xl border border-hairline surface-elevated p-2.5 font-mono-tabular text-[11px] text-ink" />
        {err && <div className="text-rose-500">{err}</div>}
        {warnings.map((w, i) => <div key={i} className="text-amber-500">{w}</div>)}

        <div className="flex justify-between items-center">
          <button type="button" onClick={handleParse} disabled={!replyText.trim()} className="rounded-xl surface-elevated border border-hairline px-3 py-1.5 font-bold text-ink hover:border-strong cursor-pointer">
            Preview Updates
          </button>
          {proposals.length > 0 && (
            <button type="button" onClick={() => { const n = onApplyProposals(proposals); onNotify(`Applied ${n} verified Gemini self-audit update(s).`); onClose(); }} className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3.5 py-1.5 font-bold text-white cursor-pointer">
              <Check className="h-3.5 w-3.5" /> Apply {proposals.length} Update(s)
            </button>
          )}
        </div>

        {proposals.length > 0 && (
          <div className="space-y-1.5 border-t border-hairline pt-2">
            {proposals.map((p) => (
              <div key={p.id} className="rounded-lg surface-elevated px-2.5 py-1.5 flex justify-between gap-2">
                <span className="font-semibold text-ink">{p.label}</span>
                <span className="text-[11px] text-ink-muted truncate">{p.evidence}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
