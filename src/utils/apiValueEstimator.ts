import { PLAN_TIERS } from '../data/plans';
import type { DashboardState, PlanTierId, PoolState } from '../types/dashboard';
import { computeCreditSummary } from './creditLedger';

export interface TierApiBenchmark {
  agyGeminiUsd: number;
  geminiAppUsd: number;
  agyPartnerUsd: number;
  flowUsd: number;
  colabUsd: number;
  cloudUsd: number;
  storageUsd: number;
  otherPoolsUsd: number;
}

export const TIER_API_VALUE_BENCHMARKS: Record<PlanTierId, TierApiBenchmark> = {
  free: { agyGeminiUsd: 18, geminiAppUsd: 12, agyPartnerUsd: 0, flowUsd: 0, colabUsd: 0, cloudUsd: 0, storageUsd: 0, otherPoolsUsd: 10 },
  ai_plus: { agyGeminiUsd: 60, geminiAppUsd: 40, agyPartnerUsd: 0, flowUsd: 8, colabUsd: 0, cloudUsd: 0, storageUsd: 3, otherPoolsUsd: 15 },
  ai_pro: { agyGeminiUsd: 313, geminiAppUsd: 209, agyPartnerUsd: 220, flowUsd: 40, colabUsd: 15, cloudUsd: 10, storageUsd: 25, otherPoolsUsd: 240 },
  ai_ultra_5x: { agyGeminiUsd: 1565, geminiAppUsd: 1044, agyPartnerUsd: 1100, flowUsd: 350, colabUsd: 75, cloudUsd: 40, storageUsd: 80, otherPoolsUsd: 620 },
  ai_ultra_20x: { agyGeminiUsd: 6260, geminiAppUsd: 4176, agyPartnerUsd: 3800, flowUsd: 850, colabUsd: 250, cloudUsd: 100, storageUsd: 120, otherPoolsUsd: 980 },
};

const WEEKS_PER_MONTH = 4.333;

export function getTierTotalMonthlyApiCeiling(tierId: PlanTierId): number {
  const b = TIER_API_VALUE_BENCHMARKS[tierId];
  return b.agyGeminiUsd + b.geminiAppUsd + b.agyPartnerUsd + b.flowUsd + b.colabUsd + b.cloudUsd + b.storageUsd + b.otherPoolsUsd;
}

export function formatUsdWhole(usd: number): string {
  return `$${Math.round(Math.max(0, usd)).toLocaleString()}`;
}

export function formatUsdCompact(usd: number): string {
  const v = Math.max(0, usd);
  return v >= 1000 ? `$${(v / 1000).toFixed(v >= 10000 ? 1 : 2).replace(/\.00$/, '')}K` : `$${Math.round(v)}`;
}

export interface PoolApiValueBreakdown {
  poolId: string;
  monthlyCeilingUsd: number;
  utilizationPct: number;
  usedCycleUsd: number;
  remainingCycleUsd: number;
  monthlyRunRateUsedUsd: number;
  cardHeadline: string;
}

const GROK_MONTHLY_API_CEILING_USD = {
  plus: 90,
  premium: 360,
  super: 1200,
  ultra: 3600,
} as const;

function poolMonthlyCeiling(poolId: string, tierId: PlanTierId, grokTier: keyof typeof GROK_MONTHLY_API_CEILING_USD = 'ultra'): number {
  const b = TIER_API_VALUE_BENCHMARKS[tierId];
  switch (poolId) {
    case 'antigravity': return b.agyGeminiUsd;
    case 'gemini-app': return b.geminiAppUsd;
    case 'antigravity-partner': return b.agyPartnerUsd;
    case 'google-flow': return b.flowUsd;
    case 'google-colab': return b.colabUsd;
    case 'cloud-credits': return b.cloudUsd;
    case 'google-one-storage': return b.storageUsd;
    case 'openai-codex': return 3538;
    case 'claude-code': return 2460;
    case 'xai-grok': return GROK_MONTHLY_API_CEILING_USD[grokTier] ?? GROK_MONTHLY_API_CEILING_USD.ultra;
    default: return Math.round(b.otherPoolsUsd / 3);
  }
}

export function computePoolApiValue(
  pool: PoolState,
  state: Pick<DashboardState, 'selectedTier' | 'creditTranches'> & Partial<Pick<DashboardState, 'externalSubscriptions'>>,
  now: Date = new Date()
): PoolApiValueBreakdown {
  const monthlyCeilingUsd = poolMonthlyCeiling(pool.id, state.selectedTier, state.externalSubscriptions?.grokTier);
  if (pool.metering === 'dual_percent') {
    const util = Math.max(0, Math.min(100, 100 - pool.weeklyRemainingPct));
    const wkCeiling = monthlyCeilingUsd / WEEKS_PER_MONTH;
    const usedCycleUsd = Math.round((wkCeiling * util) / 100);
    const remainingCycleUsd = Math.max(0, Math.round(wkCeiling - usedCycleUsd));
    const monthlyRunRateUsedUsd = Math.round((monthlyCeilingUsd * util) / 100);
    return {
      poolId: pool.id,
      monthlyCeilingUsd,
      utilizationPct: util,
      usedCycleUsd,
      remainingCycleUsd,
      monthlyRunRateUsedUsd,
      cardHeadline: util > 0 ? `~${formatUsdWhole(usedCycleUsd)} API used wk · ${formatUsdWhole(remainingCycleUsd)} open` : `~${formatUsdWhole(wkCeiling)}/wk API compute open`,
    };
  }
  if (pool.metering === 'cloud_vault') {
    const vault = computeCreditSummary(state.creditTranches, now);
    return {
      poolId: pool.id,
      monthlyCeilingUsd,
      utilizationPct: 0,
      usedCycleUsd: 0,
      remainingCycleUsd: vault.activeBalanceUsd,
      monthlyRunRateUsedUsd: 0,
      cardHeadline: `${formatUsdWhole(vault.activeBalanceUsd)} stacked API credits`,
    };
  }
  const util = pool.limit > 0 ? Math.min(100, Math.round((pool.used / pool.limit) * 100)) : 0;
  const usedCycleUsd = Math.round((monthlyCeilingUsd * util) / 100);
  const remainingCycleUsd = Math.max(0, monthlyCeilingUsd - usedCycleUsd);
  return {
    poolId: pool.id,
    monthlyCeilingUsd,
    utilizationPct: util,
    usedCycleUsd,
    remainingCycleUsd,
    monthlyRunRateUsedUsd: usedCycleUsd,
    cardHeadline: `${formatUsdWhole(remainingCycleUsd)}/mo value open`,
  };
}

export interface PlanApiValueSummary {
  semiAnalysisGeminiComputeUsd: number;
  semiAnalysisMultiplier: number;
  totalIncludedMonthlyCeilingUsd: number;
  totalCeilingMultiplier: number;
  totalMonthlyRunRateUsedUsd: number;
  effectiveMonthlyPriceUsd: number;
  byPoolId: Record<string, PoolApiValueBreakdown>;
}

type PlanValueInput = Pick<DashboardState, 'selectedTier' | 'customMonthlyPriceUsd' | 'billingCycle' | 'pools' | 'creditTranches'> & Partial<Pick<DashboardState, 'externalSubscriptions'>>;

export function computePlanApiValueSummary(state: PlanValueInput, now: Date = new Date()): PlanApiValueSummary {
  const b = TIER_API_VALUE_BENCHMARKS[state.selectedTier];
  const spec = PLAN_TIERS[state.selectedTier];
  const price = state.customMonthlyPriceUsd ?? (state.billingCycle === 'annual' && spec.annualPriceUsd ? spec.annualPriceUsd / 12 : spec.monthlyPriceUsd);
  const semiAnalysisGeminiComputeUsd = b.agyGeminiUsd + b.geminiAppUsd;
  const semiAnalysisMultiplier = price > 0 ? Math.round((semiAnalysisGeminiComputeUsd / price) * 10) / 10 : 0;
  const totalIncludedMonthlyCeilingUsd = getTierTotalMonthlyApiCeiling(state.selectedTier);
  const totalCeilingMultiplier = price > 0 ? Math.round((totalIncludedMonthlyCeilingUsd / price) * 10) / 10 : 0;

  const byPoolId: Record<string, PoolApiValueBreakdown> = {};
  let totalMonthlyRunRateUsedUsd = 0;
  for (const pool of Object.values(state.pools)) {
    if (!pool.visible) continue;
    const val = computePoolApiValue(pool, state, now);
    byPoolId[pool.id] = val;
    if (pool.provider === 'google' || !pool.provider) totalMonthlyRunRateUsedUsd += val.monthlyRunRateUsedUsd;
  }

  return {
    semiAnalysisGeminiComputeUsd,
    semiAnalysisMultiplier,
    totalIncludedMonthlyCeilingUsd,
    totalCeilingMultiplier,
    totalMonthlyRunRateUsedUsd,
    effectiveMonthlyPriceUsd: price,
    byPoolId,
  };
}
