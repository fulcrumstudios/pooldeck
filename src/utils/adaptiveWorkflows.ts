import type {
  CouncilSeatId,
  CouncilSeatTake,
  CouncilSessionRecord,
  CouncilWorkflowProposal,
  DashboardState,
  ExecutionTargetId,
  LivingWorkflowBlueprint,
  LivingWorkflowStep,
  PoolProvider,
} from '../types/dashboard';
import { EXECUTION_TARGETS, evaluatePoolForPromptRouting } from './nextMovesEngine';
import { buildMergedProjectSignalBundles } from './projectsContext';

export interface ResolvedLivingStep extends LivingWorkflowStep {
  activeAgent: ExecutionTargetId | null;
  activeAgentLabel: string;
  activePoolId: string | null;
  poolStatusBadge: string;
  rerouted: boolean;
  rerouteReason?: string;
  unavailable: boolean;
  unavailableReason?: string;
}

export function resolveLivingWorkflowForSubscriptions(
  wf: LivingWorkflowBlueprint,
  state: DashboardState,
  now: Date = new Date()
): { workflow: LivingWorkflowBlueprint; steps: ResolvedLivingStep[]; reroutedCount: number; unavailableCount: number } {
  let reroutedCount = 0;
  let unavailableCount = 0;
  const steps: ResolvedLivingStep[] = wf.steps.map((step) => {
    const prefHealth = evaluatePoolForPromptRouting(step.preferredAgent, state, now);
    const prefSpec = EXECUTION_TARGETS[step.preferredAgent];
    const shouldInvertWeekly = prefHealth.eligible && step.preferredAgent === 'antigravity_gemini' && prefHealth.weeklyPct < 30;

    if (prefHealth.eligible && !shouldInvertWeekly) {
      return {
        ...step,
        activeAgent: step.preferredAgent,
        activeAgentLabel: prefSpec.label,
        activePoolId: prefSpec.poolId,
        poolStatusBadge: prefHealth.statusBadge,
        rerouted: false,
        unavailable: false,
      };
    }

    const fallbackOrder: ExecutionTargetId[] = [
      ...new Set<ExecutionTargetId>([
        ...(step.fallbackAgent ? [step.fallbackAgent] : []),
        'antigravity_claude',
        'codex_astra',
        'claude_code',
        'antigravity_gemini',
        'gemini_app',
      ]),
    ].filter((id) => id !== step.preferredAgent);

    for (const fb of fallbackOrder) {
      const h = evaluatePoolForPromptRouting(fb, state, now);
      if (h.eligible) {
        reroutedCount += 1;
        const spec = EXECUTION_TARGETS[fb];
        return {
          ...step,
          activeAgent: fb,
          activeAgentLabel: spec.label,
          activePoolId: spec.poolId,
          poolStatusBadge: h.statusBadge,
          rerouted: true,
          rerouteReason: shouldInvertWeekly
            ? `${prefSpec.label} is under 30% weekly (${prefHealth.weeklyPct}%) — inverted to ${spec.label}.`
            : `${prefSpec.label} unavailable (${prefHealth.reasonIfIneligible ?? 'low'}) — rerouted to ${spec.label}.`,
          unavailable: false,
        };
      }
    }

    // Preferred agent is still eligible (only triggered the <30% weekly inversion preference) and no fallback is open.
    if (prefHealth.eligible) {
      return {
        ...step,
        activeAgent: step.preferredAgent,
        activeAgentLabel: prefSpec.label,
        activePoolId: prefSpec.poolId,
        poolStatusBadge: prefHealth.statusBadge,
        rerouted: false,
        unavailable: false,
      };
    }

    unavailableCount += 1;
    return {
      ...step,
      activeAgent: null,
      activeAgentLabel: 'No eligible pool',
      activePoolId: null,
      poolStatusBadge: 'Unavailable',
      rerouted: false,
      unavailable: true,
      unavailableReason: `${prefSpec.label} unavailable (${prefHealth.reasonIfIneligible ?? 'ineligible'}) and no fallback pool is currently eligible.`,
    };
  });

  return { workflow: wf, steps, reroutedCount, unavailableCount };
}

export interface CouncilSeatPreview {
  seatId: CouncilSeatId;
  provider: PoolProvider;
  modelName: string;
  roleLabel: string;
  poolId: string;
  eligible: boolean;
  defaultSelected: boolean;
  headroomSummary: string;
  quotaCostNote: string;
  ineligibleReason?: string;
}

export function buildCouncilQuotaPreview(state: DashboardState, now: Date = new Date()): CouncilSeatPreview[] {
  const agyG = evaluatePoolForPromptRouting('antigravity_gemini', state, now);
  const codex = evaluatePoolForPromptRouting('codex_astra', state, now);
  const agy3p = evaluatePoolForPromptRouting('antigravity_claude', state, now);
  const claudeDir = evaluatePoolForPromptRouting('claude_code', state, now);
  const use3p = agy3p.eligible && agy3p.weeklyPct > 5;
  const claudeEligible = use3p || claudeDir.eligible;
  const claudeIneligibleReason = claudeEligible
    ? undefined
    : `AGY 3P (${agy3p.reasonIfIneligible ?? 'low headroom'}) & ${claudeDir.reasonIfIneligible ?? 'Claude unavailable'}`;

  return [
    { seatId: 'gemini_neon', provider: 'google', modelName: 'Gemini 4 Neon High', roleLabel: 'Ecosystem & Multimodal', poolId: 'antigravity', eligible: agyG.eligible, defaultSelected: agyG.eligible, headroomSummary: agyG.statusBadge, quotaCostNote: 'Google Antigravity Gemini pool', ineligibleReason: agyG.reasonIfIneligible },
    { seatId: 'codex_astra', provider: 'openai', modelName: 'GPT-6.3-Astra (High)', roleLabel: 'Systems & Edge Cases', poolId: 'openai-codex', eligible: codex.eligible, defaultSelected: codex.eligible, headroomSummary: codex.statusBadge, quotaCostNote: 'OpenAI Codex subscription', ineligibleReason: codex.reasonIfIneligible },
    {
      seatId: 'claude_opus', provider: 'anthropic', modelName: 'Claude Opus 5.5 (High)', roleLabel: 'Product & Architecture',
      poolId: use3p ? 'antigravity-partner' : 'claude-code',
      eligible: claudeEligible, defaultSelected: claudeEligible,
      headroomSummary: use3p ? agy3p.statusBadge : claudeDir.statusBadge,
      quotaCostNote: use3p ? 'Google Antigravity 3P bucket (priority)' : 'Claude Pro/Max direct fallback',
      ineligibleReason: claudeIneligibleReason,
    },
  ];
}

export function buildCouncilContextSummary(state: DashboardState, now: Date = new Date()): string {
  const projs = buildMergedProjectSignalBundles(state, now);
  const poolSummary = ['antigravity', 'antigravity-partner', 'openai-codex', 'claude-code', 'google-flow', 'google-colab']
    .map((id) => state.pools[id])
    .filter((p): p is NonNullable<typeof p> => Boolean(p && p.visible))
    .map((p) => `${p.shortName}: ${p.metering === 'dual_percent' ? `${p.primaryRemainingPct}% 5h / ${p.weeklyRemainingPct}% wk` : `${Math.max(0, p.limit - p.used)} ${p.unit} left`}`)
    .join(' | ');
  const projLines = projs.slice(0, 6).map((p) => `- ${p.name} (${p.language || 'code'}): ${p.handoffBrief?.whereLeftOff ?? p.signals[0]?.summary ?? 'active'}`).join('\n');
  return `Pools: ${poolSummary}\nProjects:\n${projLines}`;
}

export function buildLocalSynthesisCouncilSession(
  state: DashboardState,
  focusTopic: string,
  selectedSeats: CouncilSeatId[],
  now: Date = new Date()
): CouncilSessionRecord {
  const preview = buildCouncilQuotaPreview(state, now);
  const seats: CouncilSeatTake[] = selectedSeats.map((id) => {
    const p = preview.find((x) => x.seatId === id) ?? preview[0];
    return {
      seatId: id,
      provider: p.provider,
      modelName: p.modelName,
      roleLabel: p.roleLabel,
      status: 'ok',
      quotaSourceNote: `Local synthesis · ${p.quotaCostNote}`,
      headlineTake: id === 'gemini_neon'
        ? 'Shift media & heavy GPU tasks onto idle Flow/Colab credits while protecting AGY Gemini weekly headroom.'
        : id === 'codex_astra'
          ? 'Route concentrated subsystem audits and regression test suites to Codex/3P to avoid single-lab blind spots.'
          : 'Tighten UX clarity and enforce <=30% weekly quota-inversion before pushing new features.',
    };
  });

  const proposals: CouncilWorkflowProposal[] = [
    {
      id: `syn-upd-${now.getTime()}`,
      kind: 'update_workflow',
      targetWorkflowId: 'wf-cross-lab-ship',
      title: 'Tighten Cross-Lab Quota Inversion & Verification Gate',
      rationale: focusTopic || 'Keep shipping smoothly across Google AI, Codex, and Claude without hitting weekly walls.',
      proposedBy: selectedSeats,
      learnedNote: 'Auto-invert heavy coding away from any pool dropping under 30% weekly.',
    },
  ];

  return {
    id: `council-syn-${now.getTime()}`,
    ranAt: now.toISOString(),
    focusTopic: focusTopic || 'Cross-lab workflow optimization',
    mode: 'local_synthesis',
    includedWebResearch: false,
    seats,
    consensusSummary: `Synthesized ${seats.length} lab perspective(s) with ${proposals.length} reviewable workflow update(s).`,
    proposals,
  };
}

export function shouldNudgeCouncil(state: DashboardState, now: Date = new Date()): { nudge: boolean; reason: string } {
  const latestRanMs = state.councilSessions?.[0] ? Date.parse(state.councilSessions[0].ranAt) : 0;
  const newOutcomes = (state.promptOutcomes ?? []).filter((e) => Date.parse(e.at) > latestRanMs).length;
  if (newOutcomes >= 5) return { nudge: true, reason: `${newOutcomes} new card outcomes recorded since last council review.` };
  if (latestRanMs > 0 && now.getTime() - latestRanMs > 14 * 86400_000) return { nudge: true, reason: 'Over 14 days since your last Multi-Lab Council tune-up.' };
  return { nudge: false, reason: '' };
}
