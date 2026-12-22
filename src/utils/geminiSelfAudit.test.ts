import { beforeEach, describe, expect, it } from 'vitest';
import { buildFreshState } from '../data/plans';
import { useDashboardStore } from '../store/useDashboardStore';
import {
  buildGeminiSelfAuditPrompt,
  detectUnverifiedDashboardGaps,
  parseGeminiSelfAuditReply,
} from './geminiSelfAudit';

describe('Ask My Gemini missing-data auto-fill bridge', () => {
  const fixedNow = new Date('2026-12-10T18:00:00.000Z');

  beforeEach(() => {
    useDashboardStore.getState().resetAllData();
  });

  it('dynamically skips pools that are already live-verified within 24h', () => {
    const state = buildFreshState('ai_ultra_20x', 15, false);
    state.pools['antigravity'].verifiedSource = 'agy_cli_live';
    state.pools['antigravity'].lastVerifiedAt = fixedNow.toISOString();
    state.pools['google-one-storage'].verifiedSource = 'google_oauth';
    state.pools['google-one-storage'].lastVerifiedAt = fixedNow.toISOString();
    state.pools['google-flow'].verifiedSource = 'extension_live';
    state.pools['google-flow'].lastVerifiedAt = fixedNow.toISOString();

    const { gaps, skippedLiveLabels } = detectUnverifiedDashboardGaps(state, fixedNow);
    const gapIds = gaps.map((g) => g.id);

    expect(gapIds).not.toContain('pool:google-one-storage');
    expect(gapIds).not.toContain('pool:google-flow');
    expect(gapIds).toContain('plan_billing');
    expect(gapIds).toContain('cloud_credits');
    expect(skippedLiveLabels.length).toBeGreaterThanOrEqual(3);

    const prompt = buildGeminiSelfAuditPrompt(state, gapIds, { includeMarinerInstructions: true }, fixedNow);
    expect(prompt).toContain('NEVER guess');
    expect(prompt).toContain('Project Mariner');
    expect(prompt).not.toContain('"google-flow"');
  });

  it('parses markdown-wrapped Gemini JSON, ignores nulls, rejects out-of-range values, and applies cleanly to store', () => {
    useDashboardStore.getState().selectTier('ai_ultra_20x', { completeOnboarding: true });
    const state = useDashboardStore.getState();

    const reply = `Sure! I searched your Gmail and screenshots:
\`\`\`json
{
  "schema": "pooldeck_self_audit_v1",
  "plan": {
    "tierId": "ai_ultra_20x",
    "billingDayOfMonth": 22,
    "monthlyPriceUsd": 249.99,
    "evidence": "Gmail receipt Google One AI Ultra Nov 22"
  },
  "cloudCreditClaims": [
    {
      "grantMonth": "2026-12",
      "grantedUsd": 100,
      "claimed": true,
      "evidence": "Gmail email Cloud credit applied Dec 2"
    }
  ],
  "perks": {
    "perk-yt-premium": { "active": true, "evidence": "YouTube Premium Family receipt" }
  },
  "pools": {
    "google-flow": { "remaining": 24500, "limit": 25000, "evidence": "Attached Flow screenshot" },
    "jules": { "remaining": 999999, "evidence": "Bogus number should be rejected" },
    "gemini-app": { "primaryRemainingPct": null, "evidence": null }
  }
}
\`\`\`
Hope that helps!`;

    const parsed = parseGeminiSelfAuditReply(reply, state);
    expect(parsed.warnings.some((w) => w.includes('Jules'))).toBe(true);
    expect(parsed.proposals.some((p) => p.patch.kind === 'billing_day')).toBe(true);
    expect(parsed.proposals.some((p) => p.patch.kind === 'cloud_credit_claim')).toBe(true);
    expect(parsed.proposals.some((p) => p.patch.kind === 'perk_status')).toBe(true);
    expect(parsed.proposals.some((p) => p.patch.kind === 'pool_numeric')).toBe(true);
    // Null gemini-app should NOT create a proposal
    expect(parsed.proposals.some((p) => p.patch.kind === 'pool_percent')).toBe(false);

    const appliedCount = useDashboardStore.getState().applyGeminiSelfAuditProposals(parsed.proposals);
    expect(appliedCount).toBe(parsed.proposals.length);

    const next = useDashboardStore.getState();
    expect(next.billingDayOfMonth).toBe(22);
    expect(next.pools['google-flow'].used).toBe(500);
    expect(next.pools['google-flow'].verifiedSource).toBe('gemini_self_audit');
    expect(next.perks.find((p) => p.id === 'perk-yt-premium')?.verifiedVia).toBe('gemini_audit');
    expect(
      next.creditTranches.some((t) => t.grantMonth === '2026-12' && t.claimed)
    ).toBe(true);
  });
});

describe('the question Gemini is asked', () => {
  it('names the valid plans and every open perk of the plan, so the answer can be used', () => {
    const state = buildFreshState('ai_ultra_20x', 15, true);
    state.perks = state.perks.map((p) => (p.id === 'perk-yt-premium' ? { ...p, completed: true } : p));
    const prompt = buildGeminiSelfAuditPrompt(state, ['plan_billing', 'perks']);
    for (const id of ['free', 'ai_plus', 'ai_pro', 'ai_ultra_5x', 'ai_ultra_20x']) expect(prompt).toContain(`${id} (`);
    const schema = prompt.split('```json')[1];
    expect(schema).toContain('"perk-workspace-ai"');
    expect(schema).toContain('"perk-dev-program"');
    expect(schema).not.toContain('"perk-yt-premium"');
    expect(schema).not.toContain('"perk-claim-cloud"');
    expect(() => JSON.parse(schema.split('```')[0])).not.toThrow();
  });

  it('ignores plans, months and pools that do not exist', () => {
    const reply = JSON.stringify({
      plan: { tierId: 'constructor', billingDayOfMonth: 42 },
      cloudCreditClaims: [null, { grantMonth: '2026-13', grantedUsd: 100, claimed: true }],
      perks: { toString: { active: true }, 'perk-dev-program': null },
      pools: { __proto__: { used: 1 }, constructor: { used: 1 }, 'google-flow': { remaining: 24_000, limit: 0 } },
    });
    const { proposals } = parseGeminiSelfAuditReply(reply, buildFreshState('ai_ultra_20x', 15, true));
    expect(proposals.map((p) => p.patch)).toEqual([{ kind: 'pool_numeric', poolId: 'google-flow', used: 1000, limit: undefined }]);
  });
});
