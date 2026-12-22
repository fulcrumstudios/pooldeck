import { PLAN_TIERS, isTierAtLeast } from '../data/plans';
import type { DashboardState, PerkItem } from '../types/dashboard';
import { computeCreditSummary } from './creditLedger';

export interface DashboardDataGap {
  id: string;
  label: string;
  poolId?: string;
  reason: string;
}

const FRESH_24H_MS = 24 * 3600_000;

/** Perks of the plan nobody has confirmed yet. The monthly credit claim is asked about separately. */
export const listUnconfirmedPerks = (state: DashboardState): PerkItem[] =>
  state.perks.filter((p) => !p.completed && p.category !== 'monthly_claim' && isTierAtLeast(state.selectedTier, p.minTier));

/** Lists what the dashboard only assumes, because no live source has confirmed it lately. */
export function detectUnverifiedDashboardGaps(state: DashboardState, now: Date = new Date()): { gaps: DashboardDataGap[]; skippedLiveLabels: string[] } {
  const nowMs = now.getTime();
  const gaps: DashboardDataGap[] = [];
  const skippedLiveLabels: string[] = [];

  gaps.push({ id: 'plan_billing', label: 'Google AI Plan Tier & Billing Day', reason: 'Confirm active tier & renewal date.' });
  const vault = computeCreditSummary(state.creditTranches, now);
  if (PLAN_TIERS[state.selectedTier].cloudMonthlyCreditUsd > 0 && (vault.unclaimedUsd > 0 || state.creditTranches.length === 0)) {
    gaps.push({ id: 'cloud_credits', label: 'Monthly Cloud / AI Studio Credit Claim', reason: 'Verify monthly credit claim status.' });
  }
  const unverifiedPerks = listUnconfirmedPerks(state);
  if (unverifiedPerks.length > 0) gaps.push({ id: 'perks', label: `Unverified Perks (${unverifiedPerks.length})`, reason: 'Confirm bundled YouTube/Workspace perks.' });

  for (const id of state.poolOrder) {
    const p = state.pools[id];
    if (!p || !p.visible || p.metering === 'entitlement' || p.metering === 'cloud_vault') continue;
    const fresh = Boolean(p.verifiedSource && p.lastVerifiedAt && nowMs - Date.parse(p.lastVerifiedAt) < FRESH_24H_MS);
    if (fresh) skippedLiveLabels.push(p.shortName);
    else gaps.push({ id: `pool:${p.id}`, poolId: p.id, label: p.name, reason: 'No live sync in last 24h.' });
  }
  return { gaps, skippedLiveLabels };
}
