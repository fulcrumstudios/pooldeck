import { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, ExternalLink, RefreshCw, RotateCcw, Sparkles, Wand2, X } from 'lucide-react';
import { useDashboardStore } from '../store/useDashboardStore';
import type { CouncilSeatId, CouncilSessionRecord, DismissReason, EmergingToolEntry, MetaCoachPatchProposal, NextMoveCard, PromptOutcomeEvent, ToolRadarStatus } from '../types/dashboard';
import { buildCouncilContextSummary, buildCouncilQuotaPreview, buildLocalSynthesisCouncilSession, resolveLivingWorkflowForSubscriptions, shouldNudgeCouncil } from '../utils/adaptiveWorkflows';
import { polishTopNextMoveCards } from '../utils/aiAdvisor';
import { runHighEffortCouncilViaBridge } from '../utils/localBridge';
import { runBrowserMetaCoachAnalysis } from '../utils/metaCoach';
import { generateNextMoveCards } from '../utils/nextMovesEngine';

interface NextMovesViewProps {
  now: Date;
  syncingProjects: boolean;
  onSyncLocalBridge: () => void;
  onRecordOutcome: (event: PromptOutcomeEvent) => void;
  onUpdateDecisionNote: (projectId: string, decisionId: string, patch: { resolved?: boolean; note?: string }) => void;
  onApplyMetaPatch: (proposal: MetaCoachPatchProposal) => void;
  onRollbackPolicy: (version?: number) => void;
  onRecordCouncilSession: (session: CouncilSessionRecord) => void;
  onApplyCouncilProposal: (sessionId: string, proposalId: string) => void;
  onRollbackWorkflows: () => void;
  onAddEmergingTool: (tool: Omit<EmergingToolEntry, 'id' | 'status' | 'discoveredAt' | 'discoveredBy'>) => void;
  onUpdateToolStatus: (toolId: string, status: ToolRadarStatus) => void;
  onNotify: (msg: string) => void;
}

const DISMISS_REASONS: Array<[DismissReason, string]> = [
  ['too_generic', 'Too generic'], ['wrong_agent', 'Wrong agent'], ['already_done', 'Already done'], ['bad_timing', 'Bad timing'], ['not_relevant', 'Not relevant'],
];

export function NextMovesView(props: NextMovesViewProps) {
  const state = useDashboardStore();
  const { now, syncingProjects } = props;
  const [subTab, setSubTab] = useState<'moves' | 'workflows' | 'council'>('moves');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [dismissOpenId, setDismissOpenId] = useState<string | null>(null);
  const [polishedMap, setPolishedMap] = useState<Record<string, { title?: string; promptText?: string; whyNow?: string }>>({});
  const [polishing, setPolishing] = useState(false);
  const [councilTopic, setCouncilTopic] = useState('');
  const [councilWeb, setCouncilWeb] = useState(false);
  const [selectedSeats, setSelectedSeats] = useState<CouncilSeatId[]>(['gemini_neon', 'codex_astra', 'claude_opus']);
  const [runningCouncil, setRunningCouncil] = useState(false);
  const [newToolName, setNewToolName] = useState('');
  const [newToolSummary, setNewToolSummary] = useState('');

  const moves = useMemo(() => generateNextMoveCards(state, now), [state, now]);
  const metaReport = useMemo(() => runBrowserMetaCoachAnalysis(state.promptOutcomes, state.playbookPolicy, now), [state.promptOutcomes, state.playbookPolicy, now]);
  const seatPreviews = useMemo(() => buildCouncilQuotaPreview(state, now), [state, now]);
  const nudge = useMemo(() => shouldNudgeCouncil(state, now), [state, now]);
  const resolvedWfs = useMemo(() => state.livingWorkflows.map((wf) => resolveLivingWorkflowForSubscriptions(wf, state, now)), [state, now]);

  const emitOutcome = (card: NextMoveCard, event: PromptOutcomeEvent['event'], rank: number, reason?: DismissReason) => {
    props.onRecordOutcome({
      v: 1, eventId: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, cardId: card.id, fingerprint: card.fingerprint,
      projectId: card.projectId, projectName: card.projectName, at: new Date().toISOString(), event, reason,
      archetype: card.archetype, targetAgent: card.targetAgent, targetPoolId: card.targetPoolId,
      policyVersion: state.playbookPolicy.version, rank, exploration: card.exploration,
    });
  };

  const handlePolish = async () => {
    setPolishing(true);
    try {
      const res = await polishTopNextMoveCards(moves.topCards, state);
      setPolishedMap(res.updates);
      props.onNotify(`Polished top cards via ${res.engine === 'antigravity_bridge' ? 'Antigravity' : 'Gemini API'}.`);
    } catch (e) {
      props.onNotify(e instanceof Error ? e.message : 'Prompt polish failed.');
    } finally {
      setPolishing(false);
    }
  };

  const handleRunCouncil = async () => {
    setRunningCouncil(true);
    try {
      const live = await runHighEffortCouncilViaBridge(
        { focusTopic: councilTopic, includeWebResearch: councilWeb, seats: selectedSeats, contextSummary: buildCouncilContextSummary(state, now) },
        state.agySyncConfig.bridgeUrl
      );
      const session = live ?? buildLocalSynthesisCouncilSession(state, councilTopic, selectedSeats, new Date());
      props.onRecordCouncilSession(session);
      props.onNotify(live ? 'Live Multi-Lab Council completed.' : 'Local bridge offline — generated instant local council synthesis.');
    } finally {
      setRunningCouncil(false);
    }
  };

  const renderCard = (card: NextMoveCard, idx: number) => {
    const ov = polishedMap[card.id];
    const title = ov?.title || card.title;
    const prompt = ov?.promptText || card.promptText;
    const expanded = Boolean(expandedIds[card.id]);
    const notes = state.projectDecisionNotes[card.projectId] ?? {};

    return (
      <article key={card.id} className="surface-card rounded-2xl p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded-full bg-blue-500/12 border border-blue-500/25 px-2 py-0.5 font-bold text-blue-600 dark:text-blue-300">{card.projectName}</span>
              <span className="rounded-full surface-elevated px-2 py-0.5 font-semibold text-ink-secondary">{card.targetAgentLabel}</span>
              <span className="font-mono-tabular text-[11px] text-ink-muted">{card.targetPoolStatus}</span>
              {card.exploration && <span className="rounded-full bg-violet-500/12 px-2 py-0.5 text-[10px] font-bold text-violet-500">Explore</span>}
            </div>
            <h3 className="text-sm font-bold text-ink">{title}</h3>
            <p className="text-ink-secondary">{ov?.whyNow || card.whyNow}</p>
          </div>
          <span className="font-mono-tabular text-[11px] text-ink-muted shrink-0">~{card.estimatedMinutes}m</span>
        </div>

        <pre className="whitespace-pre-wrap rounded-xl surface-elevated p-3 font-mono-tabular text-[11px] text-ink leading-relaxed">{prompt}</pre>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" onClick={() => { navigator.clipboard?.writeText(prompt); emitOutcome(card, 'copied', idx + 1); props.onNotify(`Copied prompt for ${card.projectName}.`); }} className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 font-bold text-white hover:bg-blue-500 cursor-pointer">
              <Copy className="h-3.5 w-3.5" /> Copy Prompt
            </button>
            <button type="button" onClick={() => { emitOutcome(card, 'completed', idx + 1); props.onNotify(`Marked "${card.projectName}" move done.`); }} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600/15 border border-emerald-500/30 px-2.5 py-1.5 font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-600/25 cursor-pointer">
              <Check className="h-3.5 w-3.5" /> Done
            </button>
            <button type="button" onClick={() => { emitOutcome(card, 'snoozed', idx + 1); props.onNotify('Snoozed for 3 days.'); }} className="rounded-lg border border-hairline surface-elevated px-2.5 py-1.5 font-semibold text-ink-secondary hover:text-ink cursor-pointer">
              Snooze
            </button>
            <button type="button" onClick={() => setDismissOpenId(dismissOpenId === card.id ? null : card.id)} className="rounded-lg border border-hairline surface-elevated px-2 py-1.5 text-ink-muted hover:text-ink cursor-pointer">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex items-center gap-2">
            {card.handoffBrief && (
              <button type="button" onClick={() => setExpandedIds((p) => ({ ...p, [card.id]: !p[card.id] }))} className="inline-flex items-center gap-1 font-semibold text-blue-500 hover:underline cursor-pointer">
                Brief &amp; Decisions {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            )}
            {card.openUrl && (
              <a href={card.openUrl} target="_blank" rel="noreferrer" className="text-ink-muted hover:text-ink"><ExternalLink className="h-3.5 w-3.5" /></a>
            )}
          </div>
        </div>

        {dismissOpenId === card.id && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-hairline">
            <span className="text-[11px] text-ink-muted">Why dismiss?</span>
            {DISMISS_REASONS.map(([r, lbl]) => (
              <button key={r} type="button" onClick={() => { emitOutcome(card, 'dismissed', idx + 1, r); setDismissOpenId(null); props.onNotify(`Dismissed (${lbl}).`); }} className="rounded-lg surface-elevated px-2 py-0.5 text-[11px] hover:border-strong cursor-pointer">
                {lbl}
              </button>
            ))}
          </div>
        )}

        {expanded && card.handoffBrief && (
          <div className="rounded-xl surface-elevated p-3 space-y-2 border-t border-hairline">
            <div className="font-semibold text-ink">Where it left off: <span className="font-normal text-ink-secondary">{card.handoffBrief.whereLeftOff}</span></div>
            {card.handoffBrief.openDecisions.map((d) => {
              const saved = notes[d.id];
              return (
                <div key={d.id} className="rounded-lg surface-card p-2 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-ink">{d.question}</span>
                    <button type="button" onClick={() => props.onUpdateDecisionNote(card.projectId, d.id, { resolved: !saved?.resolved })} className={`rounded px-2 py-0.5 text-[10px] font-bold cursor-pointer ${saved?.resolved ? 'bg-emerald-600 text-white' : 'surface-elevated text-ink-secondary'}`}>
                      {saved?.resolved ? 'Resolved' : 'Mark Resolved'}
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
  };

  return (
    <div className="space-y-4">
      {/* Header & Sub-Nav */}
      <div className="surface-card rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2.5 text-xs">
        <div className="flex items-center gap-1.5">
          {([['moves', `Next Moves (${moves.topCards.length})`], ['workflows', `Living Workflows (${resolvedWfs.length})`], ['council', 'Meta Coach & Council']] as const).map(([id, lbl]) => (
            <button key={id} type="button" onClick={() => setSubTab(id)} className={`rounded-xl px-3 py-1.5 font-bold transition cursor-pointer ${subTab === id ? 'bg-blue-600 text-white' : 'surface-elevated text-ink-secondary hover:text-ink'}`}>
              {lbl}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={props.onSyncLocalBridge} disabled={syncingProjects} className="inline-flex items-center gap-1.5 rounded-xl border border-hairline surface-elevated px-3 py-1.5 font-semibold text-ink hover:border-strong cursor-pointer">
            <RefreshCw className={`h-3.5 w-3.5 ${syncingProjects ? 'animate-spin text-blue-500' : ''}`} /> Sync Local Repos
          </button>
          {subTab === 'moves' && (
            <button type="button" onClick={() => void handlePolish()} disabled={polishing} className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-3 py-1.5 font-bold text-white hover:bg-violet-500 cursor-pointer">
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
          {moves.topCards.map(renderCard)}
          {moves.moreCards.length > 0 && (
            <details className="surface-card rounded-2xl p-3 text-xs">
              <summary className="cursor-pointer font-bold text-ink-secondary">More candidates ({moves.moreCards.length})</summary>
              <div className="mt-3 space-y-3">{moves.moreCards.map((c, i) => renderCard(c, i + 3))}</div>
            </details>
          )}
        </div>
      )}

      {subTab === 'workflows' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between text-xs">
            <span className="text-ink-secondary">Workflows auto-adapt to your live multi-lab quotas (&lt;30% weekly inversion).</span>
            {state.workflowSnapshots.length > 0 && (
              <button type="button" onClick={props.onRollbackWorkflows} className="inline-flex items-center gap-1 font-semibold text-amber-500 hover:underline cursor-pointer">
                <RotateCcw className="h-3.5 w-3.5" /> Rollback Workflows
              </button>
            )}
          </div>
          {resolvedWfs.map(({ workflow: wf, steps, reroutedCount }) => (
            <section key={wf.id} className="surface-card rounded-2xl p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-ink">{wf.title} <span className="font-mono-tabular text-[11px] text-ink-muted">v{wf.version}</span></h3>
                  <p className="text-ink-secondary">{wf.goal}</p>
                </div>
                {reroutedCount > 0 && <span className="rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-bold text-amber-600 dark:text-amber-300 shrink-0">{reroutedCount} auto-rerouted</span>}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                {steps.map((st) => (
                  <div key={st.id} className="rounded-xl surface-elevated p-2.5 space-y-1">
                    <div className="font-bold text-ink">{st.phase}</div>
                    <div className="text-[11px] font-semibold text-blue-500">{st.activeAgentLabel} · <span className="font-mono-tabular text-ink-muted">{st.poolStatusBadge}</span></div>
                    <p className="text-[11px] text-ink-secondary">{st.action}</p>
                    {st.rerouted && st.rerouteReason && <div className="text-[10px] text-amber-500">{st.rerouteReason}</div>}
                  </div>
                ))}
              </div>
            </section>
          ))}

          {/* Emerging Tool Radar */}
          <section className="surface-card rounded-2xl p-4 space-y-3 text-xs">
            <h3 className="text-sm font-bold text-ink">Emerging Tool Radar ({state.toolRadar.length})</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {state.toolRadar.map((t) => (
                <div key={t.id} className="rounded-xl surface-elevated p-2.5 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-ink truncate">{t.name}</div>
                    <p className="text-[11px] text-ink-secondary">{t.summary}</p>
                  </div>
                  <select value={t.status} onChange={(e) => props.onUpdateToolStatus(t.id, e.target.value as ToolRadarStatus)} className="rounded-lg border border-hairline surface-card px-2 py-1 text-[11px] font-semibold text-ink">
                    {(['watching', 'testing', 'adopted', 'dismissed'] as const).map((st) => <option key={st} value={st}>{st}</option>)}
                  </select>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              <input value={newToolName} onChange={(e) => setNewToolName(e.target.value)} placeholder="Add tool/model name..." className="flex-1 min-w-40 rounded-lg border border-hairline surface-elevated px-2.5 py-1.5 text-xs text-ink" />
              <input value={newToolSummary} onChange={(e) => setNewToolSummary(e.target.value)} placeholder="1-line workflow impact..." className="flex-1 min-w-48 rounded-lg border border-hairline surface-elevated px-2.5 py-1.5 text-xs text-ink" />
              <button type="button" onClick={() => { if (!newToolName.trim()) return; props.onAddEmergingTool({ name: newToolName.trim(), provider: 'ecosystem', category: 'model', summary: newToolSummary.trim() || 'Tracked manually', suggestedWorkflowImpact: newToolSummary.trim() || 'Evaluate for workflows' }); setNewToolName(''); setNewToolSummary(''); }} className="rounded-lg bg-blue-600 px-3 py-1.5 font-bold text-white cursor-pointer">
                Track Tool
              </button>
            </div>
          </section>
        </div>
      )}

      {subTab === 'council' && (
        <div className="space-y-4 text-xs">
          {/* Meta Coach Metrics + Bounded Patches */}
          <section className="surface-card rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-ink">Meta-Analysis Coach (Policy v{metaReport.policyVersion})</h3>
                <p className="text-ink-secondary">{metaReport.headline}</p>
              </div>
              {state.playbookSnapshots.length > 0 && (
                <button type="button" onClick={() => props.onRollbackPolicy()} className="inline-flex items-center gap-1 rounded-lg border border-hairline surface-elevated px-2.5 py-1 font-semibold text-amber-500 cursor-pointer">
                  <RotateCcw className="h-3.5 w-3.5" /> Rollback Policy
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono-tabular">
              {[['Completed 7d', metaReport.completedLast7d], ['Copy→Done', `${metaReport.copyToDoneRatePct}%`], ['Events', metaReport.totalEvents], ['Sessions', metaReport.sessionsObserved]].map(([k, v]) => (
                <div key={String(k)} className="rounded-xl surface-elevated p-2.5"><div className="text-[11px] text-ink-muted">{k}</div><div className="text-base font-extrabold text-ink">{v}</div></div>
              ))}
            </div>
            {metaReport.proposals.map((p) => (
              <div key={p.id} className="rounded-xl surface-elevated p-3 flex items-center justify-between gap-2">
                <div><div className="font-bold text-ink">{p.key}: {p.fromValue} → {p.toValue}</div><div className="text-ink-secondary">{p.reason}</div></div>
                <button type="button" onClick={() => props.onApplyMetaPatch(p)} className="rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-500 shrink-0 cursor-pointer">Apply Patch</button>
              </div>
            ))}
          </section>

          {/* High-Effort Multi-Lab Council */}
          <section className="surface-card rounded-2xl p-4 space-y-3">
            <h3 className="text-sm font-bold text-ink">High-Effort Multi-Lab Council</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              {seatPreviews.map((s) => {
                const on = selectedSeats.includes(s.seatId);
                return (
                  <button key={s.seatId} type="button" onClick={() => setSelectedSeats((prev) => (on ? prev.filter((x) => x !== s.seatId) : [...prev, s.seatId]))} className={`rounded-xl p-2.5 text-left border transition cursor-pointer ${on ? 'border-blue-500 bg-blue-500/10' : 'border-hairline surface-elevated'}`}>
                    <div className="font-bold text-ink">{s.modelName}</div>
                    <div className="text-[11px] text-ink-muted font-mono-tabular">{s.headroomSummary}</div>
                    <div className="text-[10px] text-ink-secondary">{s.quotaCostNote}</div>
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input value={councilTopic} onChange={(e) => setCouncilTopic(e.target.value)} placeholder="Optional focus topic (e.g. optimize release pipeline)..." className="flex-1 min-w-52 rounded-xl border border-hairline surface-elevated px-3 py-1.5 text-ink" />
              <label className="inline-flex items-center gap-1.5 text-ink-secondary cursor-pointer">
                <input type="checkbox" checked={councilWeb} onChange={(e) => setCouncilWeb(e.target.checked)} /> Web scouting
              </label>
              <button type="button" disabled={runningCouncil || selectedSeats.length === 0} onClick={() => void handleRunCouncil()} className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-1.5 font-bold text-white hover:bg-blue-500 cursor-pointer">
                <Wand2 className="h-3.5 w-3.5" /> {runningCouncil ? 'Running Council...' : 'Convene Council'}
              </button>
            </div>
            {state.councilSessions.slice(0, 2).map((sess) => (
              <div key={sess.id} className="rounded-xl surface-elevated p-3 space-y-2">
                <div className="font-bold text-ink">{sess.focusTopic} <span className="font-normal text-ink-muted">({sess.mode})</span></div>
                <p className="text-ink-secondary">{sess.consensusSummary}</p>
                {sess.seats.map((st) => <div key={st.seatId} className="text-[11px] text-ink"><strong>{st.modelName}:</strong> {st.headlineTake}</div>)}
                {sess.proposals.map((prop) => (
                  <div key={prop.id} className="rounded-lg surface-card p-2 flex items-center justify-between gap-2">
                    <div><div className="font-semibold text-ink">{prop.title}</div><div className="text-[11px] text-ink-muted">{prop.rationale}</div></div>
                    <button type="button" disabled={prop.applied} onClick={() => props.onApplyCouncilProposal(sess.id, prop.id)} className={`rounded-lg px-2.5 py-1 font-bold shrink-0 cursor-pointer ${prop.applied ? 'bg-emerald-500/20 text-emerald-500' : 'bg-blue-600 text-white'}`}>
                      {prop.applied ? 'Applied' : 'Apply'}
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
