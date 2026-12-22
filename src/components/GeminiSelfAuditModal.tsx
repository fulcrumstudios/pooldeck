import { useMemo, useState } from 'react';
import { Check, Copy, Sparkles } from 'lucide-react';
import { undoPoint, useDashboardStore } from '../store/useDashboardStore';
import { copyText } from '../utils/clipboard';
import { buildGeminiSelfAuditPrompt, detectUnverifiedDashboardGaps, parseGeminiSelfAuditReply } from '../utils/geminiSelfAudit';
import { Modal } from './ui/Modal';
import type { Notify } from './ui/Toast';

type AuditResult = ReturnType<typeof parseGeminiSelfAuditReply>;

const NOTHING_FOUND: AuditResult = { proposals: [], warnings: [] };

export function GeminiSelfAuditModal({ onNotify, onClose }: { onNotify: Notify; onClose: () => void }) {
  const state = useDashboardStore();
  const { gaps, skippedLiveLabels } = useMemo(() => detectUnverifiedDashboardGaps(state), [state]);
  const [selected, setSelected] = useState<string[]>(() => gaps.map((g) => g.id));
  const [mariner, setMariner] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [{ proposals, warnings }, setResult] = useState(NOTHING_FOUND);
  const [error, setError] = useState<string | null>(null);

  const copyPrompt = () => {
    const asked = selected.length > 0 ? selected : gaps.map((g) => g.id);
    const prompt = buildGeminiSelfAuditPrompt(state, asked, { includeMarinerInstructions: mariner });
    void copyText(prompt, onNotify, 'Copied Ask My Gemini prompt — paste into gemini.google.com!');
  };

  const preview = () => {
    let result = NOTHING_FOUND;
    let problem: string | null = null;
    try {
      result = parseGeminiSelfAuditReply(replyText, state);
      if (result.proposals.length === 0) problem = 'No verified updates found in Gemini reply.';
    } catch (e) {
      problem = e instanceof Error ? e.message : 'Could not parse Gemini JSON.';
    }
    setResult(result);
    setError(problem);
  };

  const apply = () => {
    const undo = undoPoint();
    const applied = state.applyGeminiSelfAuditProposals(proposals);
    onNotify(`Applied ${applied} verified Gemini self-audit update(s).`, undo);
    onClose();
  };

  return (
    <Modal title="Ask My Gemini — Missing Data Auto-Fill" icon={Sparkles} width="max-w-2xl" onClose={onClose}>
      {skippedLiveLabels.length > 0 && (
        <div className="text-[11px] text-emerald-500">Skipped live-verified pools (&lt;24h): {skippedLiveLabels.join(', ')}</div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {gaps.map((g) => {
          const on = selected.includes(g.id);
          return (
            <button key={g.id} type="button" aria-pressed={on} onClick={() => setSelected((prev) => (on ? prev.filter((x) => x !== g.id) : [...prev, g.id]))} className={`rounded-lg px-2.5 py-1 font-semibold border cursor-pointer ${on ? 'bg-blue-600 border-blue-600 text-white' : 'surface-elevated border-hairline text-ink-secondary hover:text-ink'}`}>
              {g.label}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="inline-flex items-center gap-1.5 text-ink-secondary cursor-pointer">
          <input type="checkbox" checked={mariner} onChange={(e) => setMariner(e.target.checked)} /> Include Project Mariner instructions
        </label>
        <button type="button" onClick={copyPrompt} className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 font-bold text-white hover:bg-blue-500 cursor-pointer">
          <Copy className="h-3.5 w-3.5" /> Copy Prompt
        </button>
      </div>

      <textarea value={replyText} onChange={(e) => setReplyText(e.target.value)} rows={5} aria-label="Gemini's reply" placeholder="Paste Gemini's JSON reply here..." className="w-full rounded-xl border border-hairline surface-elevated p-2.5 font-mono-tabular text-[11px] text-ink" />
      {error && <div className="text-rose-500">{error}</div>}
      {warnings.map((w) => <div key={w} className="text-amber-500">{w}</div>)}

      <div className="flex justify-between items-center">
        <button type="button" onClick={preview} disabled={!replyText.trim()} className="rounded-xl surface-elevated border border-hairline px-3 py-1.5 font-bold text-ink hover:border-strong disabled:opacity-50 cursor-pointer">
          Preview Updates
        </button>
        {proposals.length > 0 && (
          <button type="button" onClick={apply} className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3.5 py-1.5 font-bold text-white hover:bg-emerald-500 cursor-pointer">
            <Check className="h-3.5 w-3.5" /> Apply {proposals.length} Update(s)
          </button>
        )}
      </div>

      {proposals.length > 0 && (
        <div className="space-y-1.5 border-t border-hairline pt-2">
          {proposals.map((p) => (
            <div key={p.id} className="rounded-lg surface-elevated px-2.5 py-1.5 flex justify-between gap-2">
              <span className="font-semibold text-ink">{p.label}</span>
              <span title={p.evidence} className="text-[11px] text-ink-muted truncate">{p.evidence}</span>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
