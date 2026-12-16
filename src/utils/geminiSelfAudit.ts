import { PLAN_TIERS, isTierAtLeast } from '../data/plans';
import type { DashboardState, PlanTierId } from '../types/dashboard';
import { computeCreditSummary } from './creditLedger';

export interface DashboardDataGap {
  id: string;
  label: string;
  poolId?: string;
  reason: string;
}

export type SelfAuditPatch =
  | { kind: 'tier'; tierId: PlanTierId }
  | { kind: 'billing_day'; billingDayOfMonth: number }
  | { kind: 'monthly_price'; priceUsd: number }
  | { kind: 'cloud_credit_claim'; grantMonth: string; grantedUsd: number; claimed: boolean }
  | { kind: 'perk_status'; perkId: string; completed: boolean }
  | { kind: 'pool_numeric'; poolId: string; used: number; limit?: number }
  | { kind: 'pool_percent'; poolId: string; primaryRemainingPct?: number; weeklyRemainingPct?: number };

export interface SelfAuditProposalItem {
  id: string;
  label: string;
  evidence: string;
  patch: SelfAuditPatch;
}

const FRESH_24H_MS = 24 * 3600_000;

export function detectUnverifiedDashboardGaps(state: DashboardState, now: Date = new Date()): { gaps: DashboardDataGap[]; skippedLiveLabels: string[] } {
  const nowMs = now.getTime();
  const gaps: DashboardDataGap[] = [];
  const skippedLiveLabels: string[] = [];

  gaps.push({ id: 'plan_billing', label: 'Google AI Plan Tier & Billing Day', reason: 'Confirm active tier & renewal date.' });
  const vault = computeCreditSummary(state.creditTranches, now);
  if (PLAN_TIERS[state.selectedTier].cloudMonthlyCreditUsd > 0 && (vault.unclaimedUsd > 0 || state.creditTranches.length === 0)) {
    gaps.push({ id: 'cloud_credits', label: 'Monthly Cloud / AI Studio Credit Claim', reason: 'Verify monthly credit claim status.' });
  }
  const unverifiedPerks = state.perks.filter((p) => isTierAtLeast(state.selectedTier, p.minTier) && !p.completed);
  if (unverifiedPerks.length > 0) gaps.push({ id: 'perks', label: `Unverified Perks (${unverifiedPerks.length})`, reason: 'Confirm bundled YouTube/Workspace perks.' });

  for (const id of state.poolOrder) {
    const p = state.pools[id];
    if (!p || !p.visible || p.metering === 'entitlement' || p.metering === 'cloud_vault') continue;
    const fresh = Boolean(p.verifiedSource && p.lastVerifiedAt && nowMs - Date.parse(p.lastVerifiedAt) < FRESH_24H_MS);
    if (fresh) { skippedLiveLabels.push(p.shortName); continue; }
    gaps.push({ id: `pool:${p.id}`, poolId: p.id, label: p.name, reason: 'No live sync in last 24h.' });
  }
  return { gaps, skippedLiveLabels };
}

export function buildGeminiSelfAuditPrompt(
  state: DashboardState,
  selectedGapIds: string[],
  options: { includeMarinerInstructions?: boolean } = {},
  now: Date = new Date()
): string {
  const selected = new Set(selectedGapIds);
  const poolKeys = selectedGapIds.filter((id) => id.startsWith('pool:')).map((id) => id.slice(5));
  const poolSchemaEntries = poolKeys.map((id) => {
    const p = state.pools[id];
    return p?.metering === 'dual_percent'
      ? `    "${id}": { "primaryRemainingPct": null, "weeklyRemainingPct": null, "evidence": null }`
      : `    "${id}": { "remaining": null, "limit": null, "evidence": null }`;
  }).join(',\n');

  return [
    `Inspect my Google account receipts (Gmail), attached screenshots${options.includeMarinerInstructions ? ', or live Google pages via Project Mariner' : ''} to fill missing PoolDeck telemetry as of ${now.toISOString().slice(0, 10)}.`,
    'RULES: NEVER guess or invent numbers. Return null for anything you cannot verify from real evidence.',
    'Respond ONLY with JSON matching this schema:',
    '```json',
    '{',
    '  "schema": "pooldeck_self_audit_v1",',
    ...(selected.has('plan_billing') ? ['  "plan": { "tierId": null, "billingDayOfMonth": null, "monthlyPriceUsd": null, "evidence": null },'] : []),
    ...(selected.has('cloud_credits') ? ['  "cloudCreditClaims": [{ "grantMonth": "YYYY-MM", "grantedUsd": null, "claimed": null, "evidence": null }],'] : []),
    ...(selected.has('perks') ? ['  "perks": { "perk-yt-premium": { "active": null, "evidence": null } },'] : []),
    `  "pools": {\n${poolSchemaEntries}\n  }`,
    '}',
    '```',
  ].join('\n');
}

export function parseGeminiSelfAuditReply(rawReply: string, state: DashboardState): { proposals: SelfAuditProposalItem[]; warnings: string[] } {
  const fence = rawReply.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = (fence ? fence[1] : rawReply).trim();
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const proposals: SelfAuditProposalItem[] = [];
  const warnings: string[] = [];

  const plan = parsed.plan as Record<string, unknown> | undefined;
  if (plan && typeof plan === 'object') {
    const ev = String(plan.evidence ?? 'Gemini self-audit');
    if (typeof plan.tierId === 'string' && plan.tierId in PLAN_TIERS && plan.tierId !== state.selectedTier) {
      proposals.push({ id: 'sa-tier', label: `Plan Tier → ${PLAN_TIERS[plan.tierId as PlanTierId].shortName}`, evidence: ev, patch: { kind: 'tier', tierId: plan.tierId as PlanTierId } });
    }
    if (typeof plan.billingDayOfMonth === 'number' && plan.billingDayOfMonth >= 1 && plan.billingDayOfMonth <= 31) {
      proposals.push({ id: 'sa-bday', label: `Billing Day → ${Math.round(plan.billingDayOfMonth)}`, evidence: ev, patch: { kind: 'billing_day', billingDayOfMonth: Math.round(plan.billingDayOfMonth) } });
    }
    if (typeof plan.monthlyPriceUsd === 'number' && plan.monthlyPriceUsd >= 0 && plan.monthlyPriceUsd <= 1000) {
      proposals.push({ id: 'sa-price', label: `Monthly Price → $${plan.monthlyPriceUsd}`, evidence: ev, patch: { kind: 'monthly_price', priceUsd: plan.monthlyPriceUsd } });
    }
  }

  for (const c of (Array.isArray(parsed.cloudCreditClaims) ? parsed.cloudCreditClaims : []) as Array<Record<string, unknown>>) {
    if (typeof c?.grantMonth === 'string' && /^\d{4}-\d{2}$/.test(c.grantMonth) && typeof c.grantedUsd === 'number' && c.grantedUsd > 0 && c.grantedUsd <= 500 && typeof c.claimed === 'boolean') {
      proposals.push({ id: `sa-cred-${c.grantMonth}`, label: `Cloud Credit ${c.grantMonth} ($${c.grantedUsd}) ${c.claimed ? 'Claimed' : 'Unclaimed'}`, evidence: String(c.evidence ?? 'Gemini self-audit'), patch: { kind: 'cloud_credit_claim', grantMonth: c.grantMonth, grantedUsd: c.grantedUsd, claimed: c.claimed } });
    }
  }

  const perksObj = parsed.perks as Record<string, Record<string, unknown>> | undefined;
  if (perksObj && typeof perksObj === 'object') {
    for (const [perkId, info] of Object.entries(perksObj)) {
      if (typeof info?.active === 'boolean' && state.perks.some((p) => p.id === perkId)) {
        proposals.push({ id: `sa-perk-${perkId}`, label: `Perk ${perkId} → ${info.active ? 'Active' : 'Inactive'}`, evidence: String(info.evidence ?? 'Gemini self-audit'), patch: { kind: 'perk_status', perkId, completed: info.active } });
      }
    }
  }

  const poolsObj = parsed.pools as Record<string, Record<string, unknown>> | undefined;
  if (poolsObj && typeof poolsObj === 'object') {
    for (const [poolId, info] of Object.entries(poolsObj)) {
      const pool = state.pools[poolId];
      if (!pool || !info || typeof info !== 'object') continue;
      const ev = String(info.evidence ?? 'Gemini self-audit');
      if (pool.metering === 'dual_percent') {
        const p5 = typeof info.primaryRemainingPct === 'number' ? info.primaryRemainingPct : undefined;
        const wk = typeof info.weeklyRemainingPct === 'number' ? info.weeklyRemainingPct : undefined;
        if ((p5 !== undefined && (p5 < 0 || p5 > 100)) || (wk !== undefined && (wk < 0 || wk > 100))) { warnings.push(`Rejected out-of-range % for ${pool.shortName}.`); continue; }
        if (p5 !== undefined || wk !== undefined) {
          proposals.push({ id: `sa-pool-${poolId}`, label: `${pool.shortName} → ${p5 ?? pool.primaryRemainingPct}% 5h / ${wk ?? pool.weeklyRemainingPct}% wk`, evidence: ev, patch: { kind: 'pool_percent', poolId, primaryRemainingPct: p5, weeklyRemainingPct: wk } });
        }
      } else {
        const lim = typeof info.limit === 'number' && info.limit > 0 ? info.limit : pool.limit;
        const maxBound = Math.max(lim * 2, 100_000);
        const rem = typeof info.remaining === 'number' ? info.remaining : undefined;
        const usedVal = typeof info.used === 'number' ? info.used : rem !== undefined ? Math.max(0, lim - rem) : undefined;
        if ((rem !== undefined && (rem < 0 || rem > maxBound)) || (usedVal !== undefined && (usedVal < 0 || usedVal > maxBound))) {
          warnings.push(`Rejected out-of-range value for ${pool.shortName}.`);
          continue;
        }
        if (usedVal !== undefined) {
          proposals.push({ id: `sa-pool-${poolId}`, label: `${pool.shortName} → ${Math.round(lim - usedVal).toLocaleString()} left`, evidence: ev, patch: { kind: 'pool_numeric', poolId, used: usedVal, limit: typeof info.limit === 'number' ? info.limit : undefined } });
        }
      }
    }
  }
  return { proposals, warnings };
}
