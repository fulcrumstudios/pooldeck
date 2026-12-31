import type { DismissReason, MetaCoachPatchProposal, PlaybookPolicy, PromptOutcomeEvent } from '../types/dashboard';

const MIN_EXPLORATION_RATE = 0.2;
const MAX_STEP_DELTA = 0.1;
const clampWeight = (v: number): number => Math.round(Math.max(0.5, Math.min(1.5, v)) * 100) / 100;

export function createDefaultPlaybookPolicy(nowIso: string = new Date().toISOString()): PlaybookPolicy {
  return {
    version: 1,
    updatedAt: nowIso,
    explorationRate: MIN_EXPLORATION_RATE,
    archetypeWeights: {},
    agentWeights: {},
    projectArchetypeMultipliers: {},
    mutedProjectIds: [],
    cooldownUntilByFingerprint: {},
    activeMetaRules: [
      'Anchor prompts to concrete changed files, commits, or live URLs — never generic advice.',
      'Prefer cross-lab reviews when one subsystem has >=3 recent commits.',
      'Only pitch Flow visuals on public web/game repos with abundant Flow credits.',
      'Reserve >=20% of top cards for exploration (older projects or creative ideas).',
    ],
  };
}

export interface BrowserMetaCoachReport {
  generatedAt: string;
  policyVersion: number;
  totalEvents: number;
  sessionsObserved: number;
  completedLast7d: number;
  copiedCount: number;
  completedCount: number;
  dismissedCount: number;
  copyToDoneRatePct: number;
  expiringPoolMovesCompleted: number;
  dismissReasonCounts: Record<DismissReason, number>;
  proposals: MetaCoachPatchProposal[];
  headline: string;
  meetsMinimumEvidence: boolean;
}

export function runBrowserMetaCoachAnalysis(events: PromptOutcomeEvent[], currentPolicy: PlaybookPolicy, now: Date = new Date()): BrowserMetaCoachReport {
  const nowMs = now.getTime();
  const sevenDaysAgo = nowMs - 7 * 24 * 3600_000;
  const sessions = new Set<number>();
  const dismissReasonCounts: Record<DismissReason, number> = { too_generic: 0, wrong_agent: 0, already_done: 0, bad_timing: 0, not_relevant: 0 };
  let completedLast7d = 0, copiedCount = 0, completedCount = 0, dismissedCount = 0, expiringPoolMovesCompleted = 0;

  const byArch = new Map<string, { total: number; completed: number; dismissed: number; tooGeneric: number }>();
  const byAgent = new Map<string, { total: number; wrongAgent: number }>();

  for (const e of events) {
    const ts = Date.parse(e.at) || nowMs;
    sessions.add(Math.floor(ts / (30 * 60_000)));
    const a = byArch.get(e.archetype) ?? { total: 0, completed: 0, dismissed: 0, tooGeneric: 0 };
    const ag = byAgent.get(e.targetAgent) ?? { total: 0, wrongAgent: 0 };
    byArch.set(e.archetype, a);
    byAgent.set(e.targetAgent, ag);
    a.total += 1; ag.total += 1;

    if (e.event === 'copied' || e.event === 'launched') copiedCount += 1;
    else if (e.event === 'completed') {
      completedCount += 1; a.completed += 1;
      if (ts >= sevenDaysAgo) completedLast7d += 1;
      if (['google-flow', 'openai-codex', 'antigravity-partner', 'xai-grok'].includes(e.targetPoolId)) expiringPoolMovesCompleted += 1;
    } else if (e.event === 'dismissed') {
      dismissedCount += 1; a.dismissed += 1;
      if (e.reason && Object.hasOwn(dismissReasonCounts, e.reason)) dismissReasonCounts[e.reason] += 1;
      if (e.reason === 'too_generic') a.tooGeneric += 1;
      if (e.reason === 'wrong_agent') ag.wrongAgent += 1;
    }
  }

  const sessionsObserved = sessions.size;
  const proposals: MetaCoachPatchProposal[] = [];

  for (const [arch, st] of byArch.entries()) {
    const actionable = st.completed + st.dismissed;
    if (actionable < 2) continue;
    const curW = (currentPolicy.archetypeWeights as Record<string, number | undefined>)[arch] ?? 1.0;
    const gate = st.total >= 5 && sessionsObserved >= 3;
    if (st.completed / actionable >= 0.65 && curW < 1.45) {
      proposals.push({ id: `patch-arch-up-${arch}`, scope: 'global', scopeLabel: 'Global Playbook', kind: 'archetype_weight', key: arch, fromValue: curW, toValue: clampWeight(curW + MAX_STEP_DELTA), reason: `Strong completion (${st.completed}/${actionable}) — boost ${arch} +10%.`, sampleSize: st.total, meetsSampleGate: gate, confidence: gate ? 'high' : 'early' });
    } else if (st.dismissed / actionable >= 0.65 && curW > 0.55) {
      proposals.push({ id: `patch-arch-down-${arch}`, scope: 'global', scopeLabel: 'Global Playbook', kind: 'archetype_weight', key: arch, fromValue: curW, toValue: clampWeight(curW - MAX_STEP_DELTA), reason: st.tooGeneric >= 2 ? `Dismissed ${st.dismissed}/${actionable} (${st.tooGeneric} too generic) — -10%.` : `Dismissed ${st.dismissed}/${actionable} — lower ${arch} -10%.`, sampleSize: st.total, meetsSampleGate: gate, confidence: gate ? 'high' : 'early' });
    }
  }
  for (const [agent, st] of byAgent.entries()) {
    const curW = (currentPolicy.agentWeights as Record<string, number | undefined>)[agent] ?? 1.0;
    if (st.wrongAgent >= 2 && curW > 0.55) {
      const gate = st.total >= 5 && sessionsObserved >= 3;
      proposals.push({ id: `patch-agent-down-${agent}`, scope: 'global', scopeLabel: 'Agent Routing', kind: 'agent_weight', key: agent, fromValue: curW, toValue: clampWeight(curW - MAX_STEP_DELTA), reason: `Flagged wrong agent ${st.wrongAgent}x — shift ${agent} -10%.`, sampleSize: st.total, meetsSampleGate: gate, confidence: gate ? 'high' : 'early' });
    }
  }

  const copyToDoneRatePct = copiedCount > 0 ? Math.min(100, Math.round((completedCount / copiedCount) * 100)) : 0;
  const headline = completedCount > 0
    ? `${completedLast7d} completed this week (${copyToDoneRatePct}% copy→done) · ${proposals.length} patch(es).`
    : events.length > 0 ? `${events.length} card interaction(s) logged — mark Done/Dismiss to train Meta Coach.` : 'Act on Next Moves cards to train Meta Coach.';

  return { generatedAt: now.toISOString(), policyVersion: currentPolicy.version, totalEvents: events.length, sessionsObserved, completedLast7d, copiedCount, completedCount, dismissedCount, copyToDoneRatePct, expiringPoolMovesCompleted, dismissReasonCounts, proposals, headline, meetsMinimumEvidence: events.length >= 10 && sessionsObserved >= 3 };
}

export function applyBoundedPolicyPatch(currentPolicy: PlaybookPolicy, proposal: MetaCoachPatchProposal, now: Date = new Date()): PlaybookPolicy {
  const next: PlaybookPolicy = {
    ...createDefaultPlaybookPolicy(now.toISOString()),
    ...currentPolicy,
    version: (currentPolicy.version || 1) + 1,
    updatedAt: now.toISOString(),
    explorationRate: Math.max(MIN_EXPLORATION_RATE, Number(currentPolicy.explorationRate) || MIN_EXPLORATION_RATE),
    archetypeWeights: { ...currentPolicy.archetypeWeights },
    agentWeights: { ...currentPolicy.agentWeights },
    activeMetaRules: [...(currentPolicy.activeMetaRules || [])],
  };
  const stepBound = (prev: number, target: number) => clampWeight(prev + Math.max(-MAX_STEP_DELTA, Math.min(MAX_STEP_DELTA, target - prev)));
  if (proposal.kind === 'archetype_weight' && typeof proposal.toValue === 'number') {
    const k = proposal.key as keyof PlaybookPolicy['archetypeWeights'];
    next.archetypeWeights[k] = stepBound(next.archetypeWeights[k] ?? 1.0, proposal.toValue);
  } else if (proposal.kind === 'agent_weight' && typeof proposal.toValue === 'number') {
    const k = proposal.key as keyof PlaybookPolicy['agentWeights'];
    next.agentWeights[k] = stepBound(next.agentWeights[k] ?? 1.0, proposal.toValue);
  } else if (proposal.kind === 'meta_rule' && proposal.ruleText && !next.activeMetaRules.includes(proposal.ruleText)) {
    next.activeMetaRules = [...next.activeMetaRules.slice(-7), proposal.ruleText.slice(0, 220)];
  }
  return next;
}
