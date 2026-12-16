import { PLAN_TIERS, TIER_ORDER, buildExpiryIsoForMonth, isTierAtLeast } from '../data/plans';
import type { CreditTranche, DashboardState, PlanTierId } from '../types/dashboard';

export const roundUsd = (v: number): number => Math.round(Math.max(0, v) * 100) / 100;

export function createMonthlyTranche(
  grantMonth: string,
  grantedUsd: number,
  source: CreditTranche['source'] = 'monthly_grant',
  note?: string,
  claimed = true
): CreditTranche {
  return {
    id: `tranche-${grantMonth}-${Math.random().toString(36).slice(2, 6)}`,
    grantMonth,
    grantedUsd: roundUsd(grantedUsd),
    spentUsd: 0,
    expiresAt: buildExpiryIsoForMonth(grantMonth),
    claimed,
    source,
    note,
  };
}

export interface CreditVaultSummary {
  activeBalanceUsd: number;
  unclaimedUsd: number;
  totalExpiredUnusedUsd: number;
  expiringSoonUsd: number;
  expiringSoonCount: number;
  nextExpiryIso: string | null;
  sortedTranches: CreditTranche[];
}

export function computeCreditSummary(tranches: CreditTranche[], now: Date = new Date()): CreditVaultSummary {
  const nowMs = now.getTime();
  const soonMs = nowMs + 60 * 24 * 3600_000;
  let activeBalanceUsd = 0, unclaimedUsd = 0, totalExpiredUnusedUsd = 0, expiringSoonUsd = 0, expiringSoonCount = 0;
  let nextExpiryIso: string | null = null;
  let earliestMs = Infinity;

  const sortedTranches = [...tranches].sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
  for (const t of sortedTranches) {
    const rem = roundUsd(t.grantedUsd - t.spentUsd);
    if (rem <= 0) continue;
    const expMs = Date.parse(t.expiresAt);
    if (expMs <= nowMs) {
      if (t.claimed) totalExpiredUnusedUsd += rem;
      continue;
    }
    if (!t.claimed) {
      unclaimedUsd += rem;
      continue;
    }
    activeBalanceUsd += rem;
    if (expMs < earliestMs) { earliestMs = expMs; nextExpiryIso = t.expiresAt; }
    if (expMs <= soonMs) { expiringSoonUsd += rem; expiringSoonCount += 1; }
  }

  return {
    activeBalanceUsd: roundUsd(activeBalanceUsd),
    unclaimedUsd: roundUsd(unclaimedUsd),
    totalExpiredUnusedUsd: roundUsd(totalExpiredUnusedUsd),
    expiringSoonUsd: roundUsd(expiringSoonUsd),
    expiringSoonCount,
    nextExpiryIso,
    sortedTranches,
  };
}

export function applySpendFifo(
  tranches: CreditTranche[],
  spendUsd: number,
  now: Date = new Date()
): { tranches: CreditTranche[]; appliedFromCreditsUsd: number; outOfPocketUsd: number } {
  let remaining = roundUsd(spendUsd);
  let applied = 0;
  const nowMs = now.getTime();
  const order = [...tranches]
    .map((t, idx) => ({ t, idx, expMs: Date.parse(t.expiresAt) }))
    .filter(({ t, expMs }) => t.claimed && expMs > nowMs && t.grantedUsd > t.spentUsd)
    .sort((a, b) => a.expMs - b.expMs);

  const next = tranches.map((t) => ({ ...t }));
  for (const { idx } of order) {
    if (remaining <= 0) break;
    const avail = roundUsd(next[idx].grantedUsd - next[idx].spentUsd);
    const take = Math.min(avail, remaining);
    next[idx].spentUsd = roundUsd(next[idx].spentUsd + take);
    applied = roundUsd(applied + take);
    remaining = roundUsd(remaining - take);
  }
  return { tranches: next, appliedFromCreditsUsd: applied, outOfPocketUsd: remaining };
}

export interface PlanRoiSummary {
  effectiveMonthlyCostUsd: number;
  cloudCreditsMonthlyValueUsd: number;
  storageMonthlyValueUsd: number;
  activatedPerksValueUsd: number;
  flowAndComputeValueUsd: number;
  totalRealizedMonthlyValueUsd: number;
  coveragePct: number;
  recommendedTier: PlanTierId;
}

export function calculatePlanRoi(state: DashboardState, now: Date = new Date()): PlanRoiSummary {
  const spec = PLAN_TIERS[state.selectedTier];
  const effectiveMonthlyCostUsd =
    state.customMonthlyPriceUsd !== null && state.customMonthlyPriceUsd >= 0
      ? state.customMonthlyPriceUsd
      : state.billingCycle === 'annual' && spec.annualPriceUsd !== null
        ? roundUsd(spec.annualPriceUsd / 12)
        : spec.monthlyPriceUsd;

  const vault = computeCreditSummary(state.creditTranches, now);
  const cloudCreditsMonthlyValueUsd = spec.cloudMonthlyCreditUsd > 0 && (vault.activeBalanceUsd > 0 || vault.unclaimedUsd > 0)
    ? spec.cloudMonthlyCreditUsd
    : 0;

  const storageUsedGb = state.pools['google-one-storage']?.used ?? 0;
  const storageMonthlyValueUsd = roundUsd(Math.min(45, (storageUsedGb / 1024) * 5));

  const activatedPerksValueUsd = roundUsd(
    state.perks
      .filter((p) => isTierAtLeast(state.selectedTier, p.minTier) && p.completed && p.id !== 'perk-claim-cloud')
      .reduce((sum, p) => sum + p.estimatedMonthlyValueUsd, 0)
  );

  const flow = state.pools['google-flow'];
  const flowUtil = flow && flow.limit > 0 ? Math.min(1, flow.used / flow.limit) : 0;
  const agyUtil = (100 - (state.pools['antigravity']?.weeklyRemainingPct ?? 100)) / 100;
  const gemUtil = (100 - (state.pools['gemini-app']?.weeklyRemainingPct ?? 100)) / 100;
  const flowAndComputeValueUsd = roundUsd(
    Math.max(spec.monthlyPriceUsd * 0.2, flowUtil * (spec.flowMonthlyCredits * 0.004) + (agyUtil + gemUtil) * spec.monthlyPriceUsd * 0.35)
  );

  const totalRealizedMonthlyValueUsd = roundUsd(
    cloudCreditsMonthlyValueUsd + storageMonthlyValueUsd + activatedPerksValueUsd + flowAndComputeValueUsd
  );
  const coveragePct = effectiveMonthlyCostUsd > 0 ? Math.round((totalRealizedMonthlyValueUsd / effectiveMonthlyCostUsd) * 100) : 100;

  let recommendedTier: PlanTierId = state.selectedTier;
  if (coveragePct < 55 && TIER_ORDER.indexOf(state.selectedTier) > 1) {
    recommendedTier = TIER_ORDER[TIER_ORDER.indexOf(state.selectedTier) - 1];
  } else if (agyUtil >= 0.85 && TIER_ORDER.indexOf(state.selectedTier) < TIER_ORDER.length - 1) {
    recommendedTier = TIER_ORDER[TIER_ORDER.indexOf(state.selectedTier) + 1];
  }

  return {
    effectiveMonthlyCostUsd,
    cloudCreditsMonthlyValueUsd,
    storageMonthlyValueUsd,
    activatedPerksValueUsd,
    flowAndComputeValueUsd,
    totalRealizedMonthlyValueUsd,
    coveragePct,
    recommendedTier,
  };
}

export interface CreditHealthDiagnostic {
  status: 'healthy' | 'prepay_gate' | 'unclaimed' | 'expiring';
  headline: string;
  detail: string;
  actionLabel: string;
  actionUrl: string;
}

export function diagnoseCloudCreditHealth(state: DashboardState, now: Date = new Date()): CreditHealthDiagnostic {
  const vault = computeCreditSummary(state.creditTranches, now);
  const flag = state.poolFlags?.['cloud-credits'];
  if ((flag?.depleted || (state.apiBillingMode === 'prepay' && (state.prepayBalanceUsd ?? 1) <= 0)) && vault.activeBalanceUsd > 0) {
    return {
      status: 'prepay_gate',
      headline: '402 Prepay Gate blocking promo credits',
      detail: `You have $${vault.activeBalanceUsd.toFixed(0)} in active promo credits, but Prepay balance hit <= $0. Add a $5 Prepay buffer (promo burns first) or switch to Postpay GCP/Vertex.`,
      actionLabel: 'Fix Billing in AI Studio',
      actionUrl: 'https://aistudio.google.com/billing',
    };
  }
  if (vault.unclaimedUsd > 0) {
    return {
      status: 'unclaimed',
      headline: `$${vault.unclaimedUsd.toFixed(0)} monthly credit waiting to claim`,
      detail: 'Activate your monthly grant so it stacks for 12 months (FIFO).',
      actionLabel: 'Claim Credits Now',
      actionUrl: 'https://aistudio.google.com/billing',
    };
  }
  if (vault.expiringSoonUsd > 0) {
    return {
      status: 'expiring',
      headline: `$${vault.expiringSoonUsd.toFixed(0)} expiring within 60 days`,
      detail: 'Prioritize Gemini Batch API, TTS/Lyria audio, or Vision QA runs to burn FIFO tranches first.',
      actionLabel: 'Open AI Studio',
      actionUrl: 'https://aistudio.google.com/',
    };
  }
  return {
    status: 'healthy',
    headline: vault.activeBalanceUsd > 0 ? `$${vault.activeBalanceUsd.toFixed(0)} active FIFO credit stack ready` : 'No active Cloud credit issues',
    detail: 'Promo credits burn automatically before any out-of-pocket spend.',
    actionLabel: 'Open Billing',
    actionUrl: 'https://aistudio.google.com/billing',
  };
}
