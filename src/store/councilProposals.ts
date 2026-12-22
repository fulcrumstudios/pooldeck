import type { CouncilWorkflowProposal, EmergingToolEntry, LivingWorkflowBlueprint } from '../types/dashboard';

/** Works a council's proposal into the user's workflows or tool radar. */
export function applyCouncilProposalToState(
  workflows: LivingWorkflowBlueprint[],
  radar: EmergingToolEntry[],
  proposal: CouncilWorkflowProposal,
  now: Date = new Date()
): { nextWorkflows: LivingWorkflowBlueprint[]; nextRadar: EmergingToolEntry[]; summary: string } {
  const nowIso = now.toISOString();
  if (proposal.kind === 'adopt_tool' && proposal.toolEntry) {
    const entry: EmergingToolEntry = { ...proposal.toolEntry, id: `radar-${now.getTime()}`, status: 'watching', discoveredAt: nowIso, discoveredBy: 'meta_council' };
    return { nextWorkflows: workflows, nextRadar: [entry, ...radar.filter((r) => r.name !== entry.name)].slice(0, 24), summary: `Added "${entry.name}" to Tool Radar.` };
  }
  if (proposal.kind === 'create_workflow' && proposal.workflowDraft) {
    const wf: LivingWorkflowBlueprint = { ...proposal.workflowDraft, version: 1, updatedAt: nowIso, changelog: [{ version: 1, at: nowIso, summary: proposal.title }] };
    return { nextWorkflows: [wf, ...workflows.filter((w) => w.id !== wf.id)].slice(0, 16), nextRadar: radar, summary: `Created living workflow "${wf.title}".` };
  }
  if (!workflows.some((w) => w.id === proposal.targetWorkflowId)) {
    return { nextWorkflows: workflows, nextRadar: radar, summary: `Nothing changed: "${proposal.title}" is about a workflow you don't have.` };
  }
  const nextWorkflows = workflows.map((w) => {
    if (w.id !== proposal.targetWorkflowId) return w;
    const nextVer = w.version + 1;
    const learnedNotes = proposal.learnedNote && !w.learnedNotes.includes(proposal.learnedNote) ? [proposal.learnedNote, ...w.learnedNotes].slice(0, 8) : w.learnedNotes;
    const steps = proposal.stepPatch && w.steps[0] ? [{ ...w.steps[0], ...proposal.stepPatch }, ...w.steps.slice(1)] : w.steps;
    return { ...w, version: nextVer, updatedAt: nowIso, learnedNotes, steps, changelog: [{ version: nextVer, at: nowIso, summary: proposal.title }, ...w.changelog].slice(0, 10) };
  });
  return { nextWorkflows, nextRadar: radar, summary: `Updated workflow "${proposal.title}".` };
}
