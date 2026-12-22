import type { DashboardState, UsageHistoryPoint } from '../types/dashboard';
import { computeCreditSummary } from './creditLedger';

export function buildSnapshotPoint(state: DashboardState, now: Date = new Date()): UsageHistoryPoint {
  const flow = state.pools['google-flow'];
  const stor = state.pools['google-one-storage'];
  const vault = computeCreditSummary(state.creditTranches, now);
  return {
    id: `hist-${now.getTime()}`,
    timestamp: now.toISOString(),
    agyGeminiPct: state.pools['antigravity']?.weeklyRemainingPct ?? 100,
    agyPartnerPct: state.pools['antigravity-partner']?.weeklyRemainingPct ?? 100,
    geminiAppPct: state.pools['gemini-app']?.primaryRemainingPct ?? 100,
    flowUsedPct: flow && flow.limit > 0 ? Math.min(100, Math.round((flow.used / flow.limit) * 100)) : 0,
    cloudActiveUsd: vault.activeBalanceUsd,
    storageUsedPct: stor && stor.limit > 0 ? Math.min(100, Math.round((stor.used / stor.limit) * 100)) : 0,
  };
}

export function appendSnapshotThrottled(history: UsageHistoryPoint[], next: UsageHistoryPoint, minGapMinutes = 25): UsageHistoryPoint[] {
  const prev = history[history.length - 1];
  if (prev) {
    const gapMin = (Date.parse(next.timestamp) - Date.parse(prev.timestamp)) / 60_000;
    const same =
      prev.agyGeminiPct === next.agyGeminiPct &&
      prev.agyPartnerPct === next.agyPartnerPct &&
      prev.geminiAppPct === next.geminiAppPct &&
      prev.flowUsedPct === next.flowUsedPct &&
      prev.cloudActiveUsd === next.cloudActiveUsd &&
      prev.storageUsedPct === next.storageUsedPct;
    if (same && gapMin < minGapMinutes) return history;
  }
  return [...history, next].slice(-90);
}

export interface BurnRateInsight {
  agyWeeklyStatus: 'watch' | 'on_track' | 'underused';
  agyWeeklyHeadline: string;
  agyWeeklyDetail: string;
}

export function analyzeBurnRatePace(state: Pick<DashboardState, 'pools'>, now: Date = new Date()): BurnRateInsight {
  const agy = state.pools['antigravity'];
  const agyP = state.pools['antigravity-partner'];
  const wkRem = agy?.weeklyRemainingPct ?? 100;
  const resetMs = agy?.exactWeeklyResetAt ? Date.parse(agy.exactWeeklyResetAt) : now.getTime() + 4 * 86400_000;
  const daysLeft = Math.max(0.25, Math.min(7, (resetMs - now.getTime()) / 86400_000));
  const expectedRemPct = Math.round((daysLeft / 7) * 100);
  const partnerOpen = agyP?.weeklyRemainingPct ?? 100;

  if (wkRem + 12 < expectedRemPct || wkRem <= 25) {
    return {
      agyWeeklyStatus: 'watch',
      agyWeeklyHeadline: `AGY Gemini (${wkRem}% wk left, ${daysLeft.toFixed(1)}d to reset) may hit 0% early`,
      agyWeeklyDetail: partnerOpen >= 50
        ? `Antigravity Claude & GPT pool is ${partnerOpen}% open — offload reviews and refactors there.`
        : 'Pace heavy coding sprints or offload to Codex / Gemini CLI.',
    };
  }
  if (wkRem >= expectedRemPct + 15) {
    return {
      agyWeeklyStatus: 'underused',
      agyWeeklyHeadline: `Healthy headroom (${wkRem}% wk left with ${daysLeft.toFixed(1)}d to reset)`,
      agyWeeklyDetail: 'Plenty of weekly room for deep Neon/Carbon sessions.',
    };
  }
  return {
    agyWeeklyStatus: 'on_track',
    agyWeeklyHeadline: `On pace (${wkRem}% wk left, ${daysLeft.toFixed(1)}d to reset)`,
    agyWeeklyDetail: 'Current burn matches your 7-day reset cadence.',
  };
}
