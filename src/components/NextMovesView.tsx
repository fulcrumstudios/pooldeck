import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, ExternalLink, RefreshCw, RotateCcw, Sparkles, Wand2, X } from 'lucide-react';
import { useNow } from '../hooks/useNow';
import type { PoolRefresh } from '../hooks/usePoolRefresh';
import { useDashboardStore } from '../store/useDashboardStore';
import type { CouncilSeatId, DismissReason, MetaCoachPatchProposal, NextMoveCard, PromptOutcomeEvent, ToolRadarStatus } from '../types/dashboard';
import { buildCouncilContextSummary, buildCouncilQuotaPreview, buildLocalSynthesisCouncilSession, resolveLivingWorkflowForSubscriptions, shouldNudgeCouncil } from '../utils/adaptiveWorkflows';
import { copyText } from '../utils/clipboard';
import {
  fetchCouncilStatusFromBridge,
  postMetaPatchToBridge,
  postMetaRollbackToBridge,
  postOutcomeEventToBridge,
  requestHighEffortCouncilViaBridge,
  syncLivingWorkflowsToBridge,
  type CouncilBridgeStatus,
} from '../utils/localBridge';
import { runBrowserMetaCoachAnalysis } from '../utils/metaCoach';
import { generateNextMoveCards } from '../utils/nextMovesEngine';
import type { Notify } from './ui/Toast';

const DISMISS_REASONS: Array<[DismissReason, string]> = [
  ['too_generic', 'Too generic'], ['wrong_agent', 'Wrong agent'], ['already_done', 'Already done'], ['bad_timing', 'Bad timing'], ['not_relevant', 'Not relevant'],
];
const TOOL_STATUSES: ToolRadarStatus[] = ['watching', 'testing', 'adopted', 'dismissed'];
const FIELD = 'flex-1 rounded-lg border border-hairline surface-elevated px-2.5 py-1.5 text-ink';
const bridgeUrl = () => useDashboardStore.getState().agySyncConfig.bridgeUrl;

/** Hands the user's workflows to the agents on this PC. */
function shareWorkflows(summary: string): void {
  const { livingWorkflows, toolRadar } = useDashboardStore.getState();
  void syncLivingWorkflowsToBridge({ workflows: livingWorkflows, toolRadar, summary }, bridgeUrl());
}

/** Leaves the workflows out, because agents may have improved theirs since. */
function shareToolRadar(summary: string): void {
  void syncLivingWorkflowsToBridge({ toolRadar: useDashboardStore.getState().toolRadar, summary }, bridgeUrl());
}

type Wording = Partial<Pick<NextMoveCard, 'title' | 'promptText' | 'whyNow'>>;

interface MoveCardProps {
  card: NextMoveCard;
  /** Its place in the list, counted from 1. */
  rank: number;
  /** What a model made of the card's texts. */
  wording?: Wording;
  onNotify: Notify;
}

function MoveCard({ card, rank, wording, onNotify }: MoveCardProps) {
  const notes = useDashboardStore((s) => s.projectDecisionNotes[card.projectId]);
  const [showBrief, setShowBrief] = useState(false);
  const [askReason, setAskReason] = useState(false);
  const prompt = wording?.promptText || card.promptText;
  const BriefChevron = showBrief ? ChevronUp : ChevronDown;

  /** Remembers what became of the card, here and for the agents on this PC. */
  const record = (event: PromptOutcomeEvent['event'], reason?: DismissReason) => {
    const { playbookPolicy, recordPromptOutcome } = useDashboardStore.getState();
    const outcome: PromptOutcomeEvent = {
      v: 1, eventId: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, cardId: card.id, fingerprint: card.fingerprint,
      projectId: card.projectId, projectName: card.projectName, at: new Date().toISOString(), event, reason,
      archetype: card.archetype, targetAgent: card.targetAgent, targetPoolId: card.targetPoolId,
      policyVersion: playbookPolicy.version, rank, exploration: card.exploration,
    };
    recordPromptOutcome(outcome);
    void postOutcomeEventToBridge(outcome, bridgeUrl());
  };

  const copyPrompt = async () => {
    if (await copyText(prompt, onNotify, `Copied prompt for ${card.projectName}.`)) record('copied');
  };

  return (
    <article className="surface-card rounded-2xl p-4 space-y-3 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-full bg-blue-500/12 border border-blue-500/25 px-2 py-0.5 font-bold text-blue-600 dark:text-blue-300">{card.projectName}</span>
            <span className="rounded-full surface-elevated px-2 py-0.5 font-semibold text-ink-secondary">{card.targetAgentLabel}</span>
            <span className="font-mono-tabular text-[11px] text-ink-muted">{card.targetPoolStatus}</span>
            {card.exploration && <span className="rounded-full bg-violet-500/12 px-2 py-0.5 text-[10px] font-bold text-violet-500">Explore</span>}
          </div>
          <h3 className="text-sm font-bold text-ink">{wording?.title || card.title}</h3>
          <p className="text-ink-secondary">{wording?.whyNow || card.whyNow}</p>
        </div>
        <span className="font-mono-tabular text-[11px] text-ink-muted shrink-0">~{card.estimatedMinutes}m</span>
      </div>

      <pre className="whitespace-pre-wrap rounded-xl surface-elevated p-3 font-mono-tabular text-[11px] text-ink leading-relaxed">{prompt}</pre>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={() => void copyPrompt()} className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 font-bold text-white hover:bg-blue-500 cursor-pointer">
            <Copy className="h-3.5 w-3.5" /> Copy Prompt
          </button>
          <button type="button" onClick={() => { record('completed'); onNotify(`Marked "${card.projectName}" move done.`); }} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600/15 border border-emerald-500/30 px-2.5 py-1.5 font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-600/25 cursor-pointer">
            <Check className="h-3.5 w-3.5" /> Done
          </button>
          <button type="button" onClick={() => { record('snoozed'); onNotify('Snoozed for 3 days.'); }} className="rounded-lg border border-hairline surface-elevated px-2.5 py-1.5 font-semibold text-ink-secondary hover:text-ink cursor-pointer">
            Snooze
          </button>
          <button type="button" aria-label="Dismiss this move" aria-expanded={askReason} onClick={() => setAskReason(!askReason)} className="rounded-lg border border-hairline surface-elevated px-2 py-1.5 text-ink-muted hover:text-ink cursor-pointer">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="flex items-center gap-2">
          {card.handoffBrief && (
            <button type="button" aria-expanded={showBrief} onClick={() => setShowBrief(!showBrief)} className="inline-flex items-center gap-1 font-semibold text-blue-500 hover:underline cursor-pointer">
              Brief &amp; Decisions <BriefChevron className="h-3.5 w-3.5" />
            </button>
          )}
          {card.openUrl && (
            <a href={card.openUrl} target="_blank" rel="noreferrer" aria-label={`Open ${card.targetAgentLabel}`} className="text-ink-muted hover:text-ink"><ExternalLink className="h-3.5 w-3.5" /></a>
          )}
        </div>
      </div>

      {askReason && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-hairline">
          <span className="text-[11px] text-ink-muted">Why dismiss?</span>
          {DISMISS_REASONS.map(([reason, label]) => (
            <button key={reason} type="button" onClick={() => { record('dismissed', reason); onNotify(`Dismissed (${label}).`); }} className="rounded-lg surface-elevated px-2 py-0.5 text-[11px] hover:border-strong cursor-pointer">
              {label}
            </button>
          ))}
        </div>
      )}

      {showBrief && card.handoffBrief && (
        <div className="rounded-xl surface-elevated p-3 space-y-2 border-t border-hairline">
          <div className="font-semibold text-ink">Where it left off: <span className="font-normal text-ink-secondary">{card.handoffBrief.whereLeftOff}</span></div>
          {card.handoffBrief.openDecisions.map((d) => {
            const resolved = notes?.[d.id]?.resolved === true;
            return (
              <div key={d.id} className="rounded-lg surface-card p-2 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-ink">{d.question}</span>
                  <button type="button" onClick={() => useDashboardStore.getState().updateProjectDecisionNote(card.projectId, d.id, { resolved: !resolved })} className={`rounded px-2 py-0.5 text-[10px] font-bold cursor-pointer ${resolved ? 'bg-emerald-600 text-white' : 'surface-elevated text-ink-secondary'}`}>
                    {resolved ? 'Resolved' : 'Mark Resolved'}
                  </button>
                </div>
                {d.optionsHint && <div className="text-[11px] text-ink-muted">Options: {d.optionsHint}</div>}
              </div>
            );
          })}
        </div>
      )}
    </article>
  );
}

export function NextMovesView({ refresh, onNotify }: { refresh: PoolRefresh; onNotify: Notify }) {
  const state = useDashboardStore();
  const now = useNow();
  const syncing = refresh.target === 'projects' || refresh.target === 'all';
  const [subTab, setSubTab] = useState<'moves' | 'workflows' | 'council'>('moves');
  const [wordings, setWordings] = useState<Record<string, Wording>>({});
  const [polishing, setPolishing] = useState(false);
  const [paidPolishPrompt, setPaidPolishPrompt] = useState<{ message: string; fingerprint: string } | null>(null);
  const [councilTopic, setCouncilTopic] = useState('');
  const [councilWeb, setCouncilWeb] = useState(false);
  const [seatOverrides, setSeatOverrides] = useState<Partial<Record<CouncilSeatId, boolean>>>({});
  const [bridgeCouncilStatus, setBridgeCouncilStatus] = useState<CouncilBridgeStatus | null>(null);
  const [runningCouncil, setRunningCouncil] = useState(false);
  const [councilError, setCouncilError] = useState<string | null>(null);
  const [toolName, setToolName] = useState('');
  const [toolImpact, setToolImpact] = useState('');

  const moves = useMemo(() => generateNextMoveCards(state, now), [state, now]);
  const polishFingerprint = useMemo(
    () =>
      JSON.stringify({
        engine: state.advisorConfig.engine,
        model: state.advisorConfig.model,
        cards: moves.topCards.slice(0, 3).map((c) => ({
          id: c.id,
          projectName: c.projectName,
          title: c.title,
          promptText: c.promptText,
          deliverable: c.deliverable,
        })),
      }),
    [state.advisorConfig.engine, state.advisorConfig.model, moves.topCards]
  );
  const activePaidPolishPrompt =
    paidPolishPrompt && paidPolishPrompt.fingerprint === polishFingerprint ? paidPolishPrompt : null;

  useEffect(() => {
    setPaidPolishPrompt((current) => (current && current.fingerprint !== polishFingerprint ? null : current));
  }, [polishFingerprint]);

  useEffect(() => {
    if (subTab !== 'council') return;
    let active = true;
    void fetchCouncilStatusFromBridge(state.agySyncConfig.bridgeUrl).then((status) => {
      if (active) setBridgeCouncilStatus(status);
    });
    return () => {
      active = false;
    };
  }, [subTab, state.agySyncConfig.bridgeUrl]);

  const report = useMemo(() => runBrowserMetaCoachAnalysis(state.promptOutcomes, state.playbookPolicy, now), [state.promptOutcomes, state.playbookPolicy, now]);
  const seatPreviews = useMemo(
    () => buildCouncilQuotaPreview(state, now, bridgeCouncilStatus?.clis),
    [state, now, bridgeCouncilStatus]
  );
  const selectedSeats = useMemo(
    () => seatPreviews.filter((seat) => seat.eligible && (seatOverrides[seat.seatId] ?? seat.defaultSelected)).map((seat) => seat.seatId),
    [seatPreviews, seatOverrides]
  );
  const nudge = useMemo(() => shouldNudgeCouncil(state, now), [state, now]);
  const workflows = useMemo(() => state.livingWorkflows.map((wf) => resolveLivingWorkflowForSubscriptions(wf, state, now)), [state, now]);

  const polish = async (allowPaidFallback = false) => {
    const requestFingerprint = polishFingerprint;
    if (allowPaidFallback && (!paidPolishPrompt || paidPolishPrompt.fingerprint !== requestFingerprint)) {
      setPaidPolishPrompt(null);
      return;
    }
    setPolishing(true);
    setPaidPolishPrompt(null);
    let PaidFallbackErrorCtor: (new (message: string) => Error) | null = null;
    try {
      const { PaidFallbackConfirmationRequiredError, polishTopNextMoveCards } = await import('../utils/aiAdvisor');
      PaidFallbackErrorCtor = PaidFallbackConfirmationRequiredError;
      const res = await polishTopNextMoveCards(moves.topCards, state, { allowPaidFallback });
      setWordings(res.updates);
      onNotify(`Polished top cards via ${res.engine === 'antigravity_bridge' ? 'Antigravity' : 'Gemini API'}.`);
    } catch (e) {
      if (PaidFallbackErrorCtor && e instanceof PaidFallbackErrorCtor) {
        setPaidPolishPrompt({ message: e.message, fingerprint: requestFingerprint });
      }
      onNotify(e instanceof Error ? e.message : 'Prompt polish failed.');
    } finally {
      setPolishing(false);
    }
  };

  const runCouncil = async () => {
    if (selectedSeats.length === 0) return;
    setRunningCouncil(true);
    setCouncilError(null);
    try {
      const question = { focusTopic: councilTopic, includeWebResearch: councilWeb, seats: selectedSeats, contextSummary: buildCouncilContextSummary(state, now) };
      const res = await requestHighEffortCouncilViaBridge(question, bridgeUrl());
      if (res.ok) {
        state.recordCouncilSession(res.data);
        onNotify('Live Multi-Lab Council completed.');
      } else if (res.kind === 'offline') {
        state.recordCouncilSession(buildLocalSynthesisCouncilSession(state, councilTopic, selectedSeats, new Date()));
        onNotify('Local bridge offline — generated instant local council synthesis.');
      } else {
        const detail =
          res.kind === 'http' && res.status === 409
            ? `${res.message} Wait for the active run to finish before starting another.`
            : res.message;
        setCouncilError(detail);
        onNotify(detail);
      }
    } finally {
      setRunningCouncil(false);
    }
  };

  const applyPatch = (proposal: MetaCoachPatchProposal) => {
    state.applyMetaCoachPatch(proposal);
    void postMetaPatchToBridge(proposal, bridgeUrl());
    onNotify(`Applied Meta Coach patch (${proposal.key}).`);
  };
  const rollbackPolicy = () => {
    if (!state.rollbackPlaybookPolicy()) return;
    void postMetaRollbackToBridge(undefined, bridgeUrl());
    onNotify('Rolled back playbook policy.');
  };
  const applyProposal = (sessionId: string, proposalId: string) => {
    const done = state.applyCouncilWorkflowProposal(sessionId, proposalId);
    if (!done) return;
    shareWorkflows(done);
    onNotify(done);
  };
  const rollbackWorkflows = () => {
    if (!state.rollbackLivingWorkflows()) return;
    shareWorkflows('Rolled back living workflows');
    onNotify('Rolled back living workflows.');
  };
  const trackTool = () => {
    const name = toolName.trim();
    const impact = toolImpact.trim();
    state.addEmergingTool({ name, provider: 'ecosystem', category: 'model', summary: impact || 'Tracked manually', suggestedWorkflowImpact: impact || 'Evaluate for workflows' });
    shareToolRadar(`Added tool ${name}`);
    onNotify(`Tracking "${name}".`);
    setToolName('');
    setToolImpact('');
  };
  const setToolStatus = (toolId: string, status: ToolRadarStatus) => {
    state.updateEmergingToolStatus(toolId, status);
    shareToolRadar(`Updated tool status -> ${status}`);
  };

  return (
    <div className="space-y-4">
      <div className="surface-card rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {([['moves', `Next Moves (${moves.topCards.length})`], ['workflows', `Living Workflows (${workflows.length})`], ['council', 'Meta Coach & Council']] as const).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={subTab === id} onClick={() => setSubTab(id)} className={`rounded-xl px-3 py-1.5 font-bold transition cursor-pointer ${subTab === id ? 'bg-blue-600 text-white' : 'surface-elevated text-ink-secondary hover:text-ink'}`}>
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void refresh.refreshProjects()} disabled={syncing} className="inline-flex items-center gap-1.5 rounded-xl border border-hairline surface-elevated px-3 py-1.5 font-semibold text-ink hover:border-strong cursor-pointer">
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin text-blue-500' : ''}`} /> Sync Local Repos
          </button>
          {subTab === 'moves' && (
            <button type="button" onClick={() => void polish()} disabled={polishing || moves.topCards.length === 0} className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-3 py-1.5 font-bold text-white hover:bg-violet-500 disabled:opacity-50 cursor-pointer">
              <Sparkles className="h-3.5 w-3.5" /> {polishing ? 'Polishing...' : 'Polish Top 3'}
            </button>
          )}
        </div>
      </div>

      {subTab === 'moves' && (
        <div className="space-y-3">
          {nudge.nudge && (
            <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 px-3.5 py-2 flex items-center justify-between text-xs">
              <span className="text-ink"><strong>Meta Coach Nudge:</strong> {nudge.reason}</span>
              <button type="button" onClick={() => setSubTab('council')} className="font-bold text-violet-500 hover:underline cursor-pointer">Open Council →</button>
            </div>
          )}
          {activePaidPolishPrompt && (
            <div role="alert" className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-ink"><strong>Paid Gemini API confirmation:</strong> {activePaidPolishPrompt.message}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button type="button" onClick={() => void polish(true)} disabled={polishing || moves.topCards.length === 0} className="rounded-lg bg-amber-600 px-2.5 py-1 font-bold text-white hover:bg-amber-500 disabled:opacity-50 cursor-pointer">
                  Use Paid Gemini API
                </button>
                <button type="button" onClick={() => setPaidPolishPrompt(null)} className="rounded-lg border border-hairline surface-elevated px-2.5 py-1 font-semibold text-ink-secondary hover:text-ink cursor-pointer">
                  Cancel
                </button>
              </div>
            </div>
          )}
          {moves.topCards.map((card, i) => <MoveCard key={card.id} card={card} rank={i + 1} wording={wordings[card.id]} onNotify={onNotify} />)}
          {moves.topCards.length === 0 && (
            <div className="surface-card rounded-2xl p-8 text-center text-xs text-ink-muted">
              No moves right now. &quot;Sync Local Repos&quot; reads your projects through the local bridge, and snoozed moves come back by themselves.
            </div>
          )}
          {moves.moreCards.length > 0 && (
            <details className="surface-card rounded-2xl p-3 text-xs">
              <summary className="cursor-pointer font-bold text-ink-secondary">More candidates ({moves.moreCards.length})</summary>
              <div className="mt-3 space-y-3">
                {moves.moreCards.map((card, i) => <MoveCard key={card.id} card={card} rank={moves.topCards.length + i + 1} wording={wordings[card.id]} onNotify={onNotify} />)}
              </div>
            </details>
          )}
        </div>
      )}

      {subTab === 'workflows' && (
        <div className="space-y-4 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-ink-secondary">Workflows auto-adapt to your live multi-lab quotas (&lt;30% weekly inversion).</span>
            {state.workflowSnapshots.length > 0 && (
              <button type="button" onClick={rollbackWorkflows} className="inline-flex items-center gap-1 font-semibold text-amber-500 hover:underline cursor-pointer">
                <RotateCcw className="h-3.5 w-3.5" /> Rollback Workflows
              </button>
            )}
          </div>
          {workflows.map(({ workflow, steps, reroutedCount, unavailableCount }) => (
            <section key={workflow.id} className="surface-card rounded-2xl p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-ink">{workflow.title} <span className="font-mono-tabular text-[11px] text-ink-muted">v{workflow.version}</span></h3>
                  <p className="text-ink-secondary">{workflow.goal}</p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {reroutedCount > 0 && <span className="rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-bold text-amber-600 dark:text-amber-300">{reroutedCount} auto-rerouted</span>}
                  {unavailableCount > 0 && <span className="rounded-full bg-rose-500/12 px-2 py-0.5 text-[11px] font-bold text-rose-600 dark:text-rose-300">{unavailableCount} unavailable</span>}
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                {steps.map((step) => (
                  <div key={step.id} className={`rounded-xl surface-elevated p-2.5 space-y-1 ${step.unavailable ? 'opacity-75 border border-rose-500/30' : ''}`}>
                    <div className="font-bold text-ink">{step.phase}</div>
                    <div className={`text-[11px] font-semibold ${step.unavailable ? 'text-rose-600 dark:text-rose-300' : 'text-blue-500'}`}>{step.activeAgentLabel} · <span className="font-mono-tabular text-ink-muted">{step.poolStatusBadge}</span></div>
                    <p className="text-[11px] text-ink-secondary">{step.action}</p>
                    {step.rerouted && step.rerouteReason && <div className="text-[10px] text-amber-500">{step.rerouteReason}</div>}
                    {step.unavailable && step.unavailableReason && <div className="text-[10px] text-rose-600 dark:text-rose-300">{step.unavailableReason}</div>}
                  </div>
                ))}
              </div>
            </section>
          ))}

          <section className="surface-card rounded-2xl p-4 space-y-3">
            <h3 className="text-sm font-bold text-ink">Emerging Tool Radar ({state.toolRadar.length})</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {state.toolRadar.map((tool) => (
                <div key={tool.id} className="rounded-xl surface-elevated p-2.5 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-ink truncate">{tool.name}</div>
                    <p className="text-[11px] text-ink-secondary">{tool.summary}</p>
                  </div>
                  <select value={tool.status} onChange={(e) => setToolStatus(tool.id, e.target.value as ToolRadarStatus)} aria-label={`Status of ${tool.name}`} className="rounded-lg border border-hairline surface-card px-2 py-1 text-[11px] font-semibold text-ink">
                    {TOOL_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
                  </select>
                </div>
              ))}
            </div>
            <form onSubmit={(e) => { e.preventDefault(); trackTool(); }} className="flex flex-wrap gap-2 pt-1">
              <input value={toolName} onChange={(e) => setToolName(e.target.value)} placeholder="Add tool/model name..." className={`min-w-40 ${FIELD}`} />
              <input value={toolImpact} onChange={(e) => setToolImpact(e.target.value)} placeholder="1-line workflow impact..." className={`min-w-48 ${FIELD}`} />
              <button type="submit" disabled={!toolName.trim()} className="rounded-lg bg-blue-600 px-3 py-1.5 font-bold text-white disabled:opacity-50 cursor-pointer">Track Tool</button>
            </form>
          </section>
        </div>
      )}

      {subTab === 'council' && (
        <div className="space-y-4 text-xs">
          <section className="surface-card rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-ink">Meta-Analysis Coach (Policy v{report.policyVersion})</h3>
                <p className="text-ink-secondary">{report.headline}</p>
              </div>
              {state.playbookSnapshots.length > 0 && (
                <button type="button" onClick={rollbackPolicy} className="inline-flex items-center gap-1 rounded-lg border border-hairline surface-elevated px-2.5 py-1 font-semibold text-amber-500 cursor-pointer">
                  <RotateCcw className="h-3.5 w-3.5" /> Rollback Policy
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono-tabular">
              {([['Completed 7d', report.completedLast7d], ['Copy→Done', `${report.copyToDoneRatePct}%`], ['Events', report.totalEvents], ['Sessions', report.sessionsObserved]] as const).map(([title, value]) => (
                <div key={title} className="rounded-xl surface-elevated p-2.5"><div className="text-[11px] text-ink-muted">{title}</div><div className="text-base font-extrabold text-ink">{value}</div></div>
              ))}
            </div>
            {report.proposals.map((p) => (
              <div key={p.id} className="rounded-xl surface-elevated p-3 flex items-center justify-between gap-2">
                <div><div className="font-bold text-ink">{p.key}: {p.fromValue} → {p.toValue}</div><div className="text-ink-secondary">{p.reason}</div></div>
                <button type="button" onClick={() => applyPatch(p)} className="rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-500 shrink-0 cursor-pointer">Apply Patch</button>
              </div>
            ))}
          </section>

          <section className="surface-card rounded-2xl p-4 space-y-3">
            <h3 className="text-sm font-bold text-ink">High-Effort Multi-Lab Council</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              {seatPreviews.map(({ seatId, modelName, eligible, headroomSummary, quotaCostNote, ineligibleReason }) => {
                const isSeated = selectedSeats.includes(seatId);
                return (
                  <button
                    key={seatId}
                    type="button"
                    disabled={!eligible}
                    aria-pressed={isSeated}
                    onClick={() => setSeatOverrides((prev) => ({ ...prev, [seatId]: !isSeated }))}
                    className={`rounded-xl p-2.5 text-left border transition ${
                      !eligible
                        ? 'border-hairline surface-elevated opacity-55 cursor-not-allowed'
                        : isSeated
                          ? 'border-blue-500 bg-blue-500/10 cursor-pointer'
                          : 'border-hairline surface-elevated cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-bold text-ink">{modelName}</span>
                      {!eligible && (
                        <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-300">
                          Unavailable
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-ink-muted font-mono-tabular">{headroomSummary}</div>
                    <div className="text-[10px] text-ink-secondary">{eligible ? quotaCostNote : ineligibleReason ?? quotaCostNote}</div>
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input value={councilTopic} onChange={(e) => setCouncilTopic(e.target.value)} placeholder="Optional focus topic (e.g. optimize release pipeline)..." className={`min-w-52 ${FIELD}`} />
              <label className="inline-flex items-center gap-1.5 text-ink-secondary cursor-pointer">
                <input type="checkbox" checked={councilWeb} onChange={(e) => setCouncilWeb(e.target.checked)} /> Web scouting
              </label>
              <button type="button" disabled={runningCouncil || selectedSeats.length === 0} onClick={() => void runCouncil()} className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-1.5 font-bold text-white hover:bg-blue-500 disabled:opacity-50 cursor-pointer">
                <Wand2 className="h-3.5 w-3.5" /> {runningCouncil ? 'Running Council...' : 'Convene Council'}
              </button>
            </div>
            {councilError && (
              <div role="alert" className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 flex items-center justify-between gap-2 text-xs">
                <span className="text-ink"><strong>Council error:</strong> {councilError}</span>
                <button type="button" onClick={() => setCouncilError(null)} aria-label="Dismiss council error" className="text-ink-muted hover:text-ink cursor-pointer shrink-0">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            {state.councilSessions.slice(0, 2).map((session) => (
              <div key={session.id} className="rounded-xl surface-elevated p-3 space-y-2">
                <div className="font-bold text-ink">{session.focusTopic} <span className="font-normal text-ink-muted">({session.mode})</span></div>
                <p className="text-ink-secondary">{session.consensusSummary}</p>
                {session.seats.map((seat) => (
                  <div key={seat.seatId} className="text-[11px] text-ink space-y-0.5">
                    <div>
                      <strong>{seat.modelName}:</strong> {seat.headlineTake}
                    </div>
                    {seat.quotaSourceNote && (
                      <div className="text-[10px] font-mono-tabular text-ink-muted">
                        Quota source: {seat.quotaSourceNote}
                      </div>
                    )}
                  </div>
                ))}
                {session.proposals.map((proposal) => (
                  <div key={proposal.id} className="rounded-lg surface-card p-2 flex items-center justify-between gap-2">
                    <div><div className="font-semibold text-ink">{proposal.title}</div><div className="text-[11px] text-ink-muted">{proposal.rationale}</div></div>
                    <button type="button" disabled={proposal.applied} onClick={() => applyProposal(session.id, proposal.id)} className={`rounded-lg px-2.5 py-1 font-bold shrink-0 ${proposal.applied ? 'bg-emerald-500/20 text-emerald-500' : 'bg-blue-600 text-white cursor-pointer'}`}>
                      {proposal.applied ? 'Applied' : 'Apply'}
                    </button>
                  </div>
                ))}
              </div>
            ))}
          </section>
        </div>
      )}
    </div>
  );
}
