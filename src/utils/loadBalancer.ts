import { isPoolRetired } from '../data/plans';
import type { DashboardState, PoolState } from '../types/dashboard';
import { computeCreditSummary } from './creditLedger';

export interface PoolHeatSummary {
  poolId: string;
  poolName: string;
  usedPct: number;
  remainingPct: number;
  summaryText: string;
}

export interface OffloadRecommendation {
  id: string;
  severity: 'high' | 'medium' | 'low';
  fromPoolId: string;
  fromPoolName: string;
  toPoolId: string;
  toPoolName: string;
  title: string;
  detail: string;
}

export interface PoolBalanceAnalysis {
  balanceScore: number;
  scoreLabel: 'Well Balanced' | 'Mild Imbalance' | 'Bottlenecked';
  hotPools: PoolHeatSummary[];
  coldPools: PoolHeatSummary[];
  offloadRecommendations: OffloadRecommendation[];
}

export interface WorkflowSplitBlueprint {
  id: string;
  title: string;
  tagline: string;
  steps: Array<{ poolId: string; poolName: string; phase: string; action: string; remainingPct: number }>;
}

type BalanceInput = Pick<DashboardState, 'pools' | 'poolOrder' | 'poolFlags' | 'creditTranches'>;

/** Work can go to a pool the user shows and whose product still exists. */
const isInUse = (pool: PoolState | undefined, now: Date): pool is PoolState => pool !== undefined && pool.visible && !isPoolRetired(pool.id, now);

function poolRemainingPct(pool: PoolState, state: BalanceInput, now: Date): number {
  if (state.poolFlags?.[pool.id]?.depleted) return 0;
  if (pool.metering === 'dual_percent') return Math.min(pool.primaryRemainingPct, pool.weeklyRemainingPct);
  if (pool.metering === 'cloud_vault') {
    const v = computeCreditSummary(state.creditTranches, now);
    return v.activeBalanceUsd > 0 ? 90 : v.unclaimedUsd > 0 ? 50 : 0;
  }
  return pool.limit > 0 ? Math.max(0, Math.min(100, Math.round(((pool.limit - pool.used) / pool.limit) * 100))) : 100;
}

export function analyzePoolBalance(state: BalanceInput, now: Date = new Date()): PoolBalanceAnalysis {
  const vault = computeCreditSummary(state.creditTranches, now);
  const hotPools: PoolHeatSummary[] = [];
  const coldPools: PoolHeatSummary[] = [];
  const recs: OffloadRecommendation[] = [];

  for (const id of state.poolOrder) {
    const p = state.pools[id];
    if (!isInUse(p, now) || p.metering === 'storage_gb' || p.metering === 'entitlement') continue;
    const rem = poolRemainingPct(p, state, now);
    const used = 100 - rem;
    const summaryText = p.metering === 'dual_percent'
      ? (p.cadence === 'weekly_only' ? `${p.weeklyRemainingPct}% wk` : `${p.primaryRemainingPct}% 5h · ${p.weeklyRemainingPct}% wk`)
      : p.metering === 'cloud_vault'
        ? `$${vault.activeBalanceUsd.toFixed(0)} stacked`
        : `${Math.max(0, p.limit - p.used).toLocaleString()} ${p.unit} left`;
    if (rem <= 45) hotPools.push({ poolId: p.id, poolName: p.shortName, usedPct: used, remainingPct: rem, summaryText });
    else if (rem >= 80) coldPools.push({ poolId: p.id, poolName: p.shortName, usedPct: used, remainingPct: rem, summaryText });
  }

  const agy = state.pools['antigravity'];
  const agyP = state.pools['antigravity-partner'];
  const gem = state.pools['gemini-app'];
  const flow = state.pools['google-flow'];
  const jules = state.pools['jules'];
  const nlm = state.pools['notebooklm'];
  const agyHot = agy?.visible && poolRemainingPct(agy, state, now) <= 45;
  const gemHot = gem?.visible && poolRemainingPct(gem, state, now) <= 45;

  if (agyHot && agyP?.visible && poolRemainingPct(agyP, state, now) >= 70) {
    recs.push({ id: 'shift-agy-gemini-to-partner', severity: 'high', fromPoolId: 'antigravity', fromPoolName: 'AGY Gemini', toPoolId: 'antigravity-partner', toPoolName: 'AGY 3P', title: 'Shift reviews/coding to AGY Claude/GPT 3P bucket', detail: `AGY Gemini is at ${agy.primaryRemainingPct}% 5h while AGY 3P is ${agyP.primaryRemainingPct}% open.` });
  }
  if (agyHot && isInUse(jules, now) && poolRemainingPct(jules, state, now) >= 70) {
    recs.push({ id: 'shift-agy-to-jules', severity: 'medium', fromPoolId: 'antigravity', fromPoolName: 'AGY Gemini', toPoolId: 'jules', toPoolName: 'Jules', title: 'Offload unit tests & cleanup PRs to Jules', detail: `Jules has ${jules.limit - jules.used} daily tasks untouched.` });
  }
  if (agyHot && gem?.visible && poolRemainingPct(gem, state, now) >= 65) {
    recs.push({ id: 'shift-agy-to-gemini', severity: 'medium', fromPoolId: 'antigravity', fromPoolName: 'AGY Gemini', toPoolId: 'gemini-app', toPoolName: 'Gemini App', title: 'Move specs & Deep Research to Gemini App', detail: `Gemini App is ${gem.primaryRemainingPct}% open on its own separate 5h pool.` });
  }
  if (gemHot && flow?.visible && poolRemainingPct(flow, state, now) >= 70) {
    recs.push({ id: 'shift-gemini-to-flow', severity: 'high', fromPoolId: 'gemini-app', fromPoolName: 'Gemini App', toPoolId: 'google-flow', toPoolName: 'Google Flow', title: 'Move image/video generation to Google Flow', detail: `${(flow.limit - flow.used).toLocaleString()} monthly Flow credits open.` });
  }
  if (gemHot && nlm?.visible && poolRemainingPct(nlm, state, now) >= 70) {
    recs.push({ id: 'shift-gemini-to-nlm', severity: 'medium', fromPoolId: 'gemini-app', fromPoolName: 'Gemini App', toPoolId: 'notebooklm', toPoolName: 'NotebookLM', title: 'Run doc synthesis & podcasts in NotebookLM', detail: 'NotebookLM uses its own daily quota instead of Gemini App 5h.' });
  }
  if (vault.unclaimedUsd > 0 || vault.expiringSoonUsd > 0 || (agyHot && vault.activeBalanceUsd >= 20)) {
    recs.push({ id: 'shift-to-cloud-api', severity: vault.unclaimedUsd > 0 ? 'high' : 'medium', fromPoolId: 'antigravity', fromPoolName: 'Consumer 5h Caps', toPoolId: 'cloud-credits', toPoolName: 'Cloud Credits', title: vault.unclaimedUsd > 0 ? `Claim $${vault.unclaimedUsd.toFixed(0)} monthly Cloud credit grant` : `Put $${vault.activeBalanceUsd.toFixed(0)} stacked API credits to work`, detail: 'Run Gemini Batch API, TTS, or Vision QA off Cloud credits instead of 5h windows.' });
  }

  let score = 92;
  score -= hotPools.length * 10;
  score -= recs.filter((r) => r.severity === 'high').length * 8;
  score -= recs.filter((r) => r.severity === 'medium').length * 4;
  if (vault.unclaimedUsd > 0) score -= 12;
  const balanceScore = Math.max(15, Math.min(100, Math.round(score)));
  const scoreLabel = balanceScore >= 78 ? 'Well Balanced' : balanceScore >= 55 ? 'Mild Imbalance' : 'Bottlenecked';

  return { balanceScore, scoreLabel, hotPools, coldPools, offloadRecommendations: recs };
}

export function buildWorkflowSplitBlueprints(state: BalanceInput, now: Date = new Date()): WorkflowSplitBlueprint[] {
  const candidates = ['antigravity-partner', 'jules', 'openai-codex', 'claude-code', 'xai-grok', 'gemini-cli', 'gemini-app', 'notebooklm', 'google-flow', 'google-colab', 'antigravity']
    .map((id) => state.pools[id])
    .filter((p): p is PoolState => isInUse(p, now))
    .map((p) => ({ pool: p, rem: poolRemainingPct(p, state, now) }));

  const failoverSteps = candidates
    .filter((c) => c.rem >= 25)
    .sort((a, b) => (b.rem + (b.pool.id === 'antigravity-partner' ? 12 : 0)) - (a.rem + (a.pool.id === 'antigravity-partner' ? 12 : 0)))
    .slice(0, 4)
    .map((c, idx) => ({
      poolId: c.pool.id,
      poolName: c.pool.shortName,
      phase: `Step ${idx + 1}`,
      action: `Route work to ${c.pool.shortName} (${c.rem}% open)`,
      remainingPct: c.rem,
    }));

  return [
    {
      id: 'bp-emergency-failover',
      title: 'Emergency 5-Hour Cap Failover',
      tagline: 'Coolest open pools ranked live to keep shipping with zero downtime.',
      steps: failoverSteps,
    },
    {
      id: 'bp-cross-pool-ship',
      title: 'Zero-Bottleneck Feature Ship',
      tagline: 'Split Spec → Build → Audit → Media across independent quotas.',
      steps: [
        { poolId: 'gemini-app', poolName: 'Gemini App', phase: '1. Spec', action: 'Architecture & Deep Research (1M context)', remainingPct: state.pools['gemini-app'] ? poolRemainingPct(state.pools['gemini-app'], state, now) : 100 },
        { poolId: 'antigravity', poolName: 'AGY Gemini', phase: '2. Build', action: 'Multi-file edit & browser verification', remainingPct: state.pools['antigravity'] ? poolRemainingPct(state.pools['antigravity'], state, now) : 100 },
        { poolId: 'antigravity-partner', poolName: 'AGY 3P', phase: '3. Audit', action: 'Second-lab diff & edge-case review', remainingPct: state.pools['antigravity-partner'] ? poolRemainingPct(state.pools['antigravity-partner'], state, now) : 100 },
        { poolId: 'google-flow', poolName: 'Google Flow', phase: '4. Showcase', action: 'Veo 3.1 launch clip & thumbnails', remainingPct: state.pools['google-flow'] ? poolRemainingPct(state.pools['google-flow'], state, now) : 100 },
      ],
    },
  ];
}
