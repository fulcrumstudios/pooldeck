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
// @ts-expect-error ESM script module without TS declaration
import { getMergedPool } from '../../scripts/lib/mcpRouter.mjs';
// @ts-expect-error ESM script module without TS declaration
import { evaluateCouncilPoolEligibility } from '../../scripts/lib/metaCouncilRunner.mjs';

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
      grokEnabled: false,
      grokTier: 'plus',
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
      grokEnabled: false,
      grokTier: 'plus',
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

  it('returns an explicit unavailable state instead of an ineligible preferred agent when all workflow pools are hidden or depleted (W2-PD-11)', () => {
    const state = buildDemoUltraState(now);
    const workflows = createDefaultLivingWorkflows(now.toISOString());
    const shipWf = workflows.find((w) => w.id === 'wf-cross-lab-ship')!;

    for (const pool of Object.values(state.pools)) {
      pool.visible = false;
    }

    const allHidden = resolveLivingWorkflowForSubscriptions(shipWf, state, now);
    expect(allHidden.reroutedCount).toBe(0);
    expect(allHidden.unavailableCount).toBe(shipWf.steps.length);
    for (const step of allHidden.steps) {
      expect(step.unavailable).toBe(true);
      expect(step.rerouted).toBe(false);
      expect(step.activeAgent).toBeNull();
      expect(step.activePoolId).toBeNull();
      expect(step.poolStatusBadge).toBe('Unavailable');
      expect(step.unavailableReason).toContain('no fallback pool is currently eligible');
    }

    // Re-enabling a single fallback pool (gemini-app) resolves cleanly to that eligible agent
    state.pools['gemini-app'].visible = true;
    const singleFallback = resolveLivingWorkflowForSubscriptions(shipWf, state, now);
    expect(singleFallback.unavailableCount).toBe(0);
    expect(singleFallback.reroutedCount).toBe(shipWf.steps.length);
    for (const step of singleFallback.steps) {
      expect(step.unavailable).toBe(false);
      expect(step.rerouted).toBe(true);
      expect(step.activeAgent).toBe('gemini_app');
      expect(step.activePoolId).toBe('gemini-app');
    }

    // Keeping a still-eligible <30% weekly preferred agent when every fallback is unavailable does NOT mark it unavailable
    state.pools['gemini-app'].visible = false;
    state.pools['antigravity'].visible = true;
    state.pools['antigravity'].weeklyRemainingPct = 21;
    const warmOnly = resolveLivingWorkflowForSubscriptions(shipWf, state, now);
    expect(warmOnly.unavailableCount).toBe(0);
    expect(warmOnly.steps[0]).toMatchObject({
      activeAgent: 'antigravity_gemini',
      activePoolId: 'antigravity',
      rerouted: false,
      unavailable: false,
    });
    expect(warmOnly.steps[1]).toMatchObject({
      activeAgent: 'antigravity_gemini',
      rerouted: true,
      unavailable: false,
    });
  });

  it('keeps enabled-but-hidden external providers excluded consistently across council preview, runner, and MCP router (W2-PD-10)', () => {
    const state = buildDemoUltraState(now);
    state.externalSubscriptions = {
      codexEnabled: true,
      codexTier: 'pro',
      claudeEnabled: true,
      claudeTier: 'pro',
      grokEnabled: false,
      grokTier: 'plus',
    };
    state.pools['openai-codex'].visible = false;
    state.pools['claude-code'].visible = false;
    state.pools['antigravity-partner'].visible = false;

    const preview = buildCouncilQuotaPreview(state, now);
    expect(preview.find((s) => s.seatId === 'codex_astra')?.eligible).toBe(false);
    expect(preview.find((s) => s.seatId === 'claude_opus')?.eligible).toBe(false);
    expect(evaluateCouncilPoolEligibility('openai-codex', state, now).eligible).toBe(false);
    expect(evaluateCouncilPoolEligibility('claude-code', state, now).eligible).toBe(false);
    expect(getMergedPool(state, 'openai-codex').visible).toBe(false);
    expect(getMergedPool(state, 'claude-code').visible).toBe(false);
  });

  it('aligns council quota preview with live bridge CLI availability when agy is missing and claude is installed (W2-PD-08)', () => {
    const state = buildDemoUltraState(now);
    state.externalSubscriptions = {
      codexEnabled: true,
      codexTier: 'pro',
      claudeEnabled: true,
      claudeTier: 'pro',
      grokEnabled: false,
      grokTier: 'plus',
    };
    state.pools['openai-codex'].visible = true;
    state.pools['claude-code'].visible = true;

    const preview = buildCouncilQuotaPreview(state, now, {
      agy: { installed: false },
      codex: { installed: true },
      claude: { installed: true },
    });

    const gemini = preview.find((s) => s.seatId === 'gemini_neon')!;
    const codex = preview.find((s) => s.seatId === 'codex_astra')!;
    const claude = preview.find((s) => s.seatId === 'claude_opus')!;

    expect(gemini.eligible).toBe(false);
    expect(gemini.ineligibleReason).toMatch(/Antigravity CLI.*not detected on PATH/);
    expect(codex.eligible).toBe(true);
    expect(claude).toMatchObject({
      eligible: true,
      defaultSelected: true,
      poolId: 'claude-code',
      modelName: 'Claude Opus (opus)',
      quotaCostNote: 'Claude Pro/Max direct fallback (Antigravity CLI missing)',
    });

    // Skipped CLI probes must NOT falsely mark eligible pools as missing.
    const skippedPreview = buildCouncilQuotaPreview(state, now, {
      agy: { installed: true },
      codex: { installed: false, skipped: true },
      claude: { installed: false, skipped: true },
    });
    expect(skippedPreview.find((s) => s.seatId === 'codex_astra')?.eligible).toBe(true);
    expect(skippedPreview.find((s) => s.seatId === 'claude_opus')?.poolId).toBe('antigravity-partner');
  });
});
