import { NEVER_EDITED, PROVIDER_POOLS, buildInitialCreditTranches, buildInitialPerks, buildInitialPoolsForTier, getMonthString } from '../data/plans';
import type { CreditTranche, DashboardState, PerkItem, PlanTierId, PoolState } from '../types/dashboard';
import { restorePerks, restorePool } from './normalizeState';

export interface PlanChange {
  preserveUsage?: boolean;
  completeOnboarding?: boolean;
  billingDayOfMonth?: number;
  familySharingEnabled?: boolean;
  familyMemberCount?: number;
}

/** Adds this month's grant, waiting to be claimed, unless the ledger already has it. */
export function withCurrentGrant(tranches: CreditTranche[], tierId: PlanTierId, now: Date): CreditTranche[] {
  const missing = buildInitialCreditTranches(tierId, now).filter(
    (grant) => !tranches.some((t) => t.source === 'monthly_grant' && t.grantMonth === grant.grantMonth)
  );
  return missing.length > 0 ? [...tranches, ...missing] : tranches;
}

/** Ticks off the monthly credit claim. It comes back on its own next month. */
export const withClaimDone = (perks: PerkItem[], month: string, proof?: Pick<PerkItem, 'verifiedVia' | 'verifiedAt'>): PerkItem[] =>
  perks.map((p) => (p.id === 'perk-claim-cloud' ? { ...p, completed: true, lastCompletedMonth: month, ...proof } : p));

/** What a new calendar month brings: monthly perks to claim again and a new grant. Unchanged lists keep their identity. */
export function rollMonthlyItems(s: DashboardState, now: Date): Pick<DashboardState, 'perks' | 'creditTranches'> {
  const month = getMonthString(now);
  const isDue = (p: PerkItem) => p.category === 'monthly_claim' && p.completed && Boolean(p.lastCompletedMonth) && p.lastCompletedMonth !== month;
  return {
    perks: s.perks.some(isDue) ? s.perks.map((p) => (isDue(p) ? { ...p, completed: false } : p)) : s.perks,
    creditTranches: withCurrentGrant(s.creditTranches, s.selectedTier, now),
  };
}

/**
 * Ends demo mode. Everything the demo made up goes, including the choice of its Ultra plan, while numbers that were
 * entered or synced on top of it stay.
 */
export function leaveDemo(s: DashboardState, now: Date): DashboardState {
  if (!s.isDemoData) return s;
  const fresh = buildInitialPoolsForTier(s.selectedTier, now);
  const pools = Object.entries(s.pools).map(([id, pool]): [string, PoolState] =>
    pool.quotaObservedAt || !fresh[id] ? [id, pool] : [id, { ...fresh[id], visible: pool.visible }]
  );
  return {
    ...s,
    stateUpdatedAt: NEVER_EDITED,
    isDemoData: false,
    onboarded: false,
    familySharingEnabled: false,
    familyMemberCount: 1,
    pools: Object.fromEntries(pools),
    creditTranches: withCurrentGrant(s.creditTranches.filter((t) => t.source === 'manual'), s.selectedTier, now),
    perks: restorePerks(buildInitialPerks(s.selectedTier), s.perks.filter((p) => p.verifiedAt)),
    usageLogs: [],
    usageHistory: [],
  };
}

/** Moves the user's usage onto the new plan's pools. */
function carryOverPools(s: DashboardState, tierId: PlanTierId, now: Date): Record<string, PoolState> {
  const planned = buildInitialPoolsForTier(tierId, now);
  const previous = buildInitialPoolsForTier(s.selectedTier, now);
  const carried = Object.entries(planned).map(([id, plan]): [string, PoolState] => {
    const old = s.pools[id];
    if (!old) return [id, plan];
    // A pool the previous plan did not include was hidden for that reason; any other hidden pool was hidden by the user.
    const wasHiddenByPlan = !previous[id]?.visible;
    return [
      id,
      {
        ...restorePool(plan, old, false),
        limit: tierId === s.selectedTier ? old.limit : (old.customLimitOverride ?? plan.limit),
        visible: id in PROVIDER_POOLS ? old.visible : plan.visible && (old.visible || wasHiddenByPlan),
      },
    ];
  });
  return { ...s.pools, ...Object.fromEntries(carried) };
}

/** Switches to a plan. Without `preserveUsage` the pools, perks and credits start over. */
export function changeTier(state: DashboardState, tierId: PlanTierId, opts: PlanChange, now: Date): DashboardState {
  const s = leaveDemo(state, now);
  const month = getMonthString(now);
  // The grant nobody has claimed yet follows the plan. Claimed or spent money stays on the books.
  const followsPlan = (t: CreditTranche) => t.source === 'monthly_grant' && t.grantMonth === month && !t.claimed && t.spentUsd === 0;
  const keptTranches = opts.preserveUsage ? s.creditTranches.filter((t) => tierId === s.selectedTier || !followsPlan(t)) : [];

  const pools = opts.preserveUsage ? carryOverPools(s, tierId, now) : buildInitialPoolsForTier(tierId, now);
  for (const [id, key] of Object.entries(PROVIDER_POOLS)) {
    const shown = s.externalSubscriptions[key] && (!opts.preserveUsage || pools[id].visible);
    pools[id] = { ...pools[id], visible: shown };
  }

  return {
    ...s,
    selectedTier: tierId,
    onboarded: opts.completeOnboarding ?? s.onboarded,
    billingDayOfMonth: opts.billingDayOfMonth ?? s.billingDayOfMonth,
    familySharingEnabled: opts.familySharingEnabled ?? s.familySharingEnabled,
    familyMemberCount: opts.familyMemberCount ?? s.familyMemberCount,
    pools,
    perks: opts.preserveUsage ? restorePerks(buildInitialPerks(tierId), s.perks) : buildInitialPerks(tierId),
    creditTranches: withCurrentGrant(keptTranches, tierId, now),
  };
}
