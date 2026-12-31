import { describe, expect, it } from 'vitest';
import { buildDemoUltraState, buildFreshState, buildInitialPoolsForTier } from '../data/plans';
import { buildAdvisorSystemContext } from './aiAdvisor';
import { analyzePoolBalance, buildWorkflowSplitBlueprints } from './loadBalancer';

describe('loadBalancer', () => {
  const now = new Date('2026-12-09T18:00:00Z');

  it('detects hot Antigravity paired with idle Jules/Gemini App and expiring Cloud credits', () => {
    const state = buildDemoUltraState(now);
    state.pools['gemini-app'].primaryRemainingPct = 82;
    const analysis = analyzePoolBalance(state, now);

    expect(analysis.hotPools.some((p) => p.poolId === 'antigravity')).toBe(true);
    expect(analysis.coldPools.some((p) => p.poolId === 'antigravity-partner')).toBe(true);
    expect(analysis.coldPools.some((p) => p.poolId === 'jules')).toBe(true);
    expect(analysis.offloadRecommendations.some((r) => r.id === 'shift-agy-gemini-to-partner')).toBe(true);
    expect(analysis.offloadRecommendations.some((r) => r.id === 'shift-agy-to-jules')).toBe(true);
    expect(analysis.offloadRecommendations.some((r) => r.id === 'shift-agy-to-gemini')).toBe(true);
    expect(analysis.offloadRecommendations.some((r) => r.id === 'shift-to-cloud-api')).toBe(true);
    expect(analysis.balanceScore).toBeLessThan(78);
  });

  it('detects Gemini App hot -> Google Flow cold media offload recommendation', () => {
    const state = buildFreshState('ai_ultra_5x', 15, false, now);
    state.pools['gemini-app'].primaryRemainingPct = 15;
    state.pools['google-flow'].used = 0;

    const analysis = analyzePoolBalance(state, now);
    expect(analysis.offloadRecommendations.some((r) => r.id === 'shift-gemini-to-flow')).toBe(true);
    expect(analysis.offloadRecommendations.some((r) => r.id === 'shift-gemini-to-nlm')).toBe(true);
  });

  it('produces a higher Balance Score when pools are balanced and claims are completed', () => {
    const imbalanced = buildDemoUltraState(now);
    const balanced = buildFreshState('ai_pro', 28, false, now);
    // Moderate, balanced usage across pools + claimed monthly credit
    balanced.pools['gemini-app'].primaryRemainingPct = 65;
    balanced.pools['antigravity'].primaryRemainingPct = 70;
    balanced.pools['google-flow'].used = 400;
    balanced.pools['jules'].used = 35;
    balanced.pools['notebooklm'].primaryRemainingPct = 75;
    balanced.creditTranches[0].claimed = true;

    const imbRes = analyzePoolBalance(imbalanced, now);
    const balRes = analyzePoolBalance(balanced, now);

    expect(balRes.balanceScore).toBeGreaterThan(imbRes.balanceScore);
    expect(balRes.scoreLabel).toBe('Well Balanced');
  });

  it('dynamically ranks coolest pools first in Emergency 5-Hour Cap Failover blueprint', () => {
    const state = buildDemoUltraState(now);
    state.pools['antigravity'].primaryRemainingPct = 0; // 100% used
    state.pools['jules'].used = 0; // 0% used

    const blueprints = buildWorkflowSplitBlueprints(state, now);
    const failover = blueprints.find((b) => b.id === 'bp-emergency-failover');
    expect(failover).toBeDefined();
    expect(['antigravity-partner', 'jules']).toContain(failover!.steps[0].poolId);
    expect(failover!.steps.slice(0, 2).map((s) => s.poolId)).toEqual(['antigravity-partner', 'jules']);
    expect(failover!.steps.some((s) => s.poolId === 'antigravity')).toBe(false);
  });

  it('stops sending work to Jules once it has shut down, and does not count it as a used-up pool', () => {
    const state = buildDemoUltraState(now);
    const after = new Date('2027-01-02T12:00:00Z');
    const { offloadRecommendations, hotPools, coldPools } = analyzePoolBalance(state, after);

    expect(offloadRecommendations.map((r) => r.id)).toContain('shift-agy-gemini-to-partner');
    expect(JSON.stringify([offloadRecommendations, hotPools, coldPools, buildWorkflowSplitBlueprints(state, after)])).not.toMatch(/jules/i);
    expect(buildAdvisorSystemContext(state, now)).toContain('Jules');
    expect(buildAdvisorSystemContext(state, after)).not.toContain('Jules');
    expect(buildInitialPoolsForTier('ai_ultra_20x', now).jules.visible).toBe(true);
    expect(buildInitialPoolsForTier('ai_ultra_20x', after).jules.visible).toBe(false);
  });
});
