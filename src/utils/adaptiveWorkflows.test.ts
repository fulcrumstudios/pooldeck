import { describe, expect, it } from 'vitest';
import { buildDemoUltraState } from '../data/plans';
import { createDefaultLivingWorkflowsShared as createDefaultLivingWorkflows, createDefaultToolRadarShared as createDefaultToolRadar } from '../shared/pooldeckDefaults.mjs';
import { applyCouncilProposalToState } from '../store/councilProposals';
import {
  buildCouncilQuotaPreview,
  buildLocalSynthesisCouncilSession,
  resolveLivingWorkflowForSubscriptions,
  shouldNudgeCouncil,
} from './adaptiveWorkflows';

describe('adaptiveWorkflows & High-Effort Multi-Lab Council (PoolDeck v4.0)', () => {
  const now = new Date('2026-12-12T04:00:00Z');

  it('auto-adapts Living Workflows around disabled Codex/Claude pools and preserves preferred routing when enabled', () => {
    const state = buildDemoUltraState(now);
    const workflows = createDefaultLivingWorkflows(now.toISOString());
    const shipWf = workflows.find((w) => w.id === 'wf-cross-lab-ship')!;

    // Codex & Claude direct disabled -> Step 2 (codex_astra) & Step 3 (claude_code) fail over gracefully!
    const googleOnly = resolveLivingWorkflowForSubscriptions(shipWf, state, now);
    expect(googleOnly.reroutedCount).toBe(2);
    expect(googleOnly.steps[1].activeAgent).toBe('antigravity_claude');
    expect(googleOnly.steps[2].activeAgent).toBe('antigravity_claude');

    // Enable Codex & Claude with healthy headroom -> zero reroutes!
    state.externalSubscriptions = {
      codexEnabled: true,
      codexTier: 'plus',
      claudeEnabled: true,
      claudeTier: 'pro',
    };
    state.pools['openai-codex'].visible = true;
    state.pools['claude-code'].visible = true;
    const multiLab = resolveLivingWorkflowForSubscriptions(shipWf, state, now);
    expect(multiLab.reroutedCount).toBe(0);
    expect(multiLab.steps[1].activeAgent).toBe('codex_astra');
    expect(multiLab.steps[2].activeAgent).toBe('claude_code');

    // Council <30% weekly quota-inversion rule: if Antigravity Gemini drops to 21% wk,
    // Step 1 automatically inverts to Codex!
    state.pools['antigravity'].weeklyRemainingPct = 21;
    const inverted = resolveLivingWorkflowForSubscriptions(shipWf, state, now);
    expect(inverted.steps[0].rerouted).toBe(true);
    expect(inverted.steps[0].activeAgent).toBe('codex_astra');
    expect(inverted.steps[0].rerouteReason).toContain('under 30% weekly');
  });

  it('prioritizes Google Antigravity 3P Claude bucket before Claude Pro in Council quota preview', () => {
    const state = buildDemoUltraState(now);
    state.externalSubscriptions = {
      codexEnabled: true,
      codexTier: 'plus',
      claudeEnabled: true,
      claudeTier: 'pro',
    };
    state.pools['openai-codex'].visible = true;
    state.pools['claude-code'].visible = true;

    const preview = buildCouncilQuotaPreview(state, now);
    const claudeSeat = preview.find((s) => s.seatId === 'claude_opus')!;
    expect(claudeSeat.eligible).toBe(true);
    expect(claudeSeat.poolId).toBe('antigravity-partner');
    expect(claudeSeat.quotaCostNote).toContain('Google Antigravity 3P');
  });

  it('generates grounded council synthesis proposals and applies workflow updates cleanly', () => {
    const state = buildDemoUltraState(now);
    const workflows = createDefaultLivingWorkflows(now.toISOString());
    const radar = createDefaultToolRadar(now.toISOString());

    const session = buildLocalSynthesisCouncilSession(
      state,
      'Speed up releases and adopt new tools',
      ['gemini_neon', 'codex_astra', 'claude_opus'],
      now
    );
    expect(session.seats).toHaveLength(3);
    expect(session.proposals.length).toBeGreaterThan(0);

    const updateProp = session.proposals.find((p) => p.kind === 'update_workflow') ?? session.proposals[0];
    const applied = applyCouncilProposalToState(workflows, radar, updateProp, now);
    expect(applied.summary.length).toBeGreaterThan(5);

    if (updateProp.kind === 'update_workflow' && updateProp.targetWorkflowId) {
      const target = applied.nextWorkflows.find((w) => w.id === updateProp.targetWorkflowId)!;
      const before = workflows.find((w) => w.id === updateProp.targetWorkflowId)!;
      expect(target.version).toBe(before.version + 1);
      expect(target.changelog.length).toBe(before.changelog.length + 1);
    }
  });

  it('changes nothing for a proposal about a workflow that does not exist, and says so', () => {
    const workflows = createDefaultLivingWorkflows(now.toISOString());
    const radar = createDefaultToolRadar(now.toISOString());
    const proposal = { id: 'p1', kind: 'update_workflow' as const, targetWorkflowId: 'wf-gone', title: 'Tighten it', rationale: 'r', proposedBy: [] };
    const { nextWorkflows, nextRadar, summary } = applyCouncilProposalToState(workflows, radar, proposal, now);
    expect(nextWorkflows).toBe(workflows);
    expect(nextRadar).toBe(radar);
    expect(summary).toContain("a workflow you don't have");
  });

  it('triggers adaptive council nudge when >=5 new card outcomes accumulate', () => {
    const state = buildDemoUltraState(now);
    state.councilSessions = [
      {
        id: 'old-session',
        ranAt: new Date(now.getTime() - 2 * 24 * 3600 * 1000).toISOString(),
        focusTopic: 'Old',
        mode: 'local_synthesis',
        includedWebResearch: false,
        seats: [],
        consensusSummary: 'Old',
        proposals: [],
      },
    ];
    state.promptOutcomes = Array.from({ length: 5 }, (_, i) => ({
      v: 1,
      eventId: `e-${i}`,
      cardId: `c-${i}`,
      fingerprint: `fp-${i}`,
      projectId: 'demo_pooldeck',
      projectName: 'PoolDeck',
      at: new Date(now.getTime() - 1000 * (i + 1)).toISOString(),
      event: 'completed',
      archetype: 'regression_tests',
      targetAgent: 'codex_astra',
      targetPoolId: 'openai-codex',
      policyVersion: 1,
      rank: 1,
      exploration: false,
    }));

    const nudge = shouldNudgeCouncil(state, now);
    expect(nudge.nudge).toBe(true);
    expect(nudge.reason).toContain('5 new card outcomes');
  });
});
