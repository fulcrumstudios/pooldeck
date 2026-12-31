import { describe, expect, it } from 'vitest';
import { buildDemoUltraState } from '../data/plans';
import { generateNextMoveCards } from './nextMovesEngine';

describe('nextMovesEngine (Skill #1 pooldeck-prompt-agent)', () => {
  const now = new Date('2026-12-11T18:00:00Z');

  it('generates 3 diverse, grounded prompt cards with an exploration slot and respects opt-in Codex routing', () => {
    const state = buildDemoUltraState(now);
    // Codex OFF initially -> must NOT assign codex_astra
    const withoutCodex = generateNextMoveCards(state, now);
    expect(withoutCodex.topCards).toHaveLength(3);
    expect(withoutCodex.cards.every((c) => c.targetAgent !== 'codex_astra')).toBe(true);
    expect(withoutCodex.topCards.some((c) => c.exploration)).toBe(true);

    // Enable Codex with high open capacity -> routes independent reviews/tests to Codex GPT-6.3-Astra!
    state.externalSubscriptions = {
      claudeEnabled: true,
      claudeTier: 'pro',
      codexEnabled: true,
      codexTier: 'plus',
      grokEnabled: false,
      grokTier: 'plus',
    };
    state.pools['openai-codex'].visible = true;
    state.pools['openai-codex'].primaryRemainingPct = 85;
    state.pools['openai-codex'].weeklyRemainingPct = 90;

    const withCodex = generateNextMoveCards(state, now);
    expect(withCodex.cards.some((c) => c.targetAgent === 'codex_astra')).toBe(true);
    // Safe launch command must be a fixed executable template with zero raw prompt interpolation
    const codexCard = withCodex.cards.find((c) => c.targetAgent === 'codex_astra');
    expect(codexCard?.safeLaunchCommand).toBe('codex -m gpt-6.3-astra');

    // Enable Grok Ultra with open weekly pool while Codex is disabled -> routes review/test cards to Grok Build!
    state.externalSubscriptions = {
      claudeEnabled: false,
      claudeTier: 'pro',
      codexEnabled: false,
      codexTier: 'plus',
      grokEnabled: true,
      grokTier: 'ultra',
    };
    state.pools['openai-codex'].visible = false;
    state.pools['antigravity-partner'].weeklyRemainingPct = 20;
    state.pools['antigravity-partner'].primaryRemainingPct = 20;
    state.pools['xai-grok'].visible = true;
    state.pools['xai-grok'].primaryRemainingPct = 95;
    state.pools['xai-grok'].weeklyRemainingPct = 95;

    const withGrok = generateNextMoveCards(state, now);
    const grokCard = withGrok.cards.find((c) => c.targetAgent === 'grok_build');
    expect(grokCard).toBeDefined();
    expect(grokCard?.safeLaunchCommand).toBe('grok');
    expect(grokCard?.targetPoolStatus).toBe('95% wk');
  });

  it('never shows a move twice, however few projects have one', () => {
    const state = buildDemoUltraState(now);
    const files = ['src/a.ts'];
    const project = { source: 'local_git' as const, language: 'TypeScript', isPublicFacing: true, lastCommitAt: null, recentCommitCount7d: 3, scannedAt: now.toISOString() };
    const signals = [
      { kind: 'subsystem_concentration' as const, summary: 's', confidence: 'high' as const, files },
      { kind: 'code_without_tests' as const, summary: 's', confidence: 'high' as const, files },
    ];
    for (const count of [1, 2]) {
      state.localProjectSignals = [
        { ...project, projectId: 'busy', name: 'Busy', signals: signals.slice(0, count) },
        { ...project, projectId: 'quiet', name: 'Quiet', signals: [] },
      ];
      const { cards, topCards } = generateNextMoveCards(state, now);
      expect(topCards).toHaveLength(count);
      expect(new Set(cards.map((c) => c.id)).size).toBe(cards.length);
      expect(topCards.at(-1)?.exploration).toBe(true);
    }
  });

  it('filters out dismissed fingerprints inside cooldown and excludes depleted pools', () => {
    const state = buildDemoUltraState(now);
    const firstRun = generateNextMoveCards(state, now);
    const firstCard = firstRun.topCards[0];

    state.playbookPolicy = {
      version: 2,
      updatedAt: now.toISOString(),
      explorationRate: 0.2,
      archetypeWeights: {},
      agentWeights: {},
      projectArchetypeMultipliers: {},
      mutedProjectIds: [],
      cooldownUntilByFingerprint: {
        [firstCard.fingerprint]: new Date(now.getTime() + 5 * 24 * 3600 * 1000).toISOString(),
      },
      activeMetaRules: [],
    };
    state.poolFlags = {
      'google-flow': {
        depleted: true,
        note: 'Flow empty',
        flaggedAt: now.toISOString(),
        source: 'manual',
      },
    };

    const nextRun = generateNextMoveCards(state, now);
    expect(nextRun.cards.some((c) => c.fingerprint === firstCard.fingerprint)).toBe(false);
    expect(nextRun.cards.some((c) => c.targetPoolId === 'google-flow')).toBe(false);
  });
});
