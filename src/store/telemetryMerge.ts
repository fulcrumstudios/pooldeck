import { PLAN_TIERS, buildInitialPoolsForTier, getMonthString, subscriptionOf } from '../data/plans';
import type { DashboardState, ExternalSubscriptionConfig, PoolDepletionFlag, PoolState, PoolVerifiedSource } from '../types/dashboard';
import type { ScreenshotSyncResult } from '../utils/aiAdvisor';
import { createMonthlyTranche, matchReportedBalance } from '../utils/creditLedger';
import type { ExtensionObservation, ValidatedExtensionTelemetry } from '../utils/extensionBridge';
import type { SelfAuditPatch, SelfAuditProposalItem } from '../utils/geminiSelfAudit';
import type { ParsedDriveQuota } from '../utils/importers';
import {
  isFlagClearedLocally,
  markFlagClearedLocally,
  type LocalBridgeTelemetryState,
  type MultiProviderBridgeResponse,
  type ParsedAgyUsageSnapshot,
} from '../utils/localBridge';
import { applyReading, isNewerReading, type PoolReading } from '../utils/poolReadings';
import { evaluatePoolAutoResets } from '../utils/resetTimers';
import { appendSnapshotThrottled, buildSnapshotPoint } from '../utils/usageHistory';
import { API_BILLING_MODES } from './normalizeState';
import { changeTier, leaveDemo, withClaimDone } from './planTransitions';

export interface MergeResult {
  state: DashboardState;
  /** How many pools were updated. */
  applied: number;
}

interface IncomingReading {
  poolId: string;
  reading: PoolReading;
  observedAt: string;
  source: PoolVerifiedSource;
  skipFlagClear?: boolean;
}

/** The first sign of Codex or Claude switches its pool on. After that, a user who switched it off is left alone. */
function acceptsReadings(s: DashboardState, poolId: string): boolean {
  const pool = s.pools[poolId];
  if (!pool) return false;
  const subscription = subscriptionOf(poolId);
  return !subscription || s.externalSubscriptions[subscription] || (!pool.quotaObservedAt && !pool.verifiedSource);
}

/** Shows a pool that just turned out to exist: a newly found subscription, or credits the plan does not include. */
const shownAfterReading = (pool: PoolState, subscriptions: ExternalSubscriptionConfig): boolean => {
  const subscription = subscriptionOf(pool.id);
  return pool.visible || (subscription ? !subscriptions[subscription] : pool.limit <= 0);
};

/**
 * Puts measured numbers on their pools. The one way in for every source, so all of them end demo mode, respect hidden
 * pools and refill windows that ended between the measurement and now.
 */
function applyReadings(state: DashboardState, incoming: IncomingReading[], now: Date): MergeResult {
  const accepted = incoming.filter(({ poolId }) => acceptsReadings(state, poolId));
  if (accepted.length === 0) return { state, applied: 0 };

  const s = leaveDemo(state, now);
  const pools = { ...s.pools };
  const externalSubscriptions = { ...s.externalSubscriptions };
  let poolFlags = s.poolFlags;
  for (const { poolId, reading, observedAt, source, skipFlagClear } of accepted) {
    const pool = pools[poolId];
    const observedMs = Date.parse(observedAt) || now.getTime();
    let normalizedReading = reading;
    let refilled = false;
    let resetWeeklyAnchor = false;

    if (pool.metering === 'dual_percent') {
      const nextPrimary =
        typeof reading.primaryRemainingPct === 'number' ? reading.primaryRemainingPct : pool.primaryRemainingPct;
      const nextWeekly =
        typeof reading.weeklyRemainingPct === 'number' ? reading.weeklyRemainingPct : pool.weeklyRemainingPct;
      const primaryRefilled = nextPrimary > pool.primaryRemainingPct;
      const weeklyRefilled = nextWeekly > pool.weeklyRemainingPct;
      refilled = primaryRefilled || weeklyRefilled;

      // Drop expired or stale pre-reset countdowns when a free/early reset refills quota with no future reset time.
      const resolveReset = (
        raw: string | null | undefined,
        nextPct: number,
        didRefill: boolean
      ): string | null | undefined => {
        if (typeof raw === 'string') {
          const ms = Date.parse(raw);
          if (Number.isFinite(ms) && nextPct >= 100 && ms <= observedMs) return null;
          return raw;
        }
        if (raw === null) return null;
        return nextPct >= 100 || didRefill ? null : undefined;
      };

      const exactPrimaryResetAt = resolveReset(reading.exactPrimaryResetAt, nextPrimary, primaryRefilled);
      const exactWeeklyResetAt = resolveReset(reading.exactWeeklyResetAt, nextWeekly, weeklyRefilled);
      resetWeeklyAnchor = nextWeekly >= 100 && exactWeeklyResetAt === null && weeklyRefilled;
      normalizedReading = { ...reading, exactPrimaryResetAt, exactWeeklyResetAt };
    } else if (typeof reading.used === 'number' && reading.used < pool.used) {
      refilled = true;
    }

    const updated = {
      ...applyReading(pool, normalizedReading, observedAt, source),
      visible: shownAfterReading(pool, externalSubscriptions),
      ...(refilled ? { lastResetAt: observedAt } : {}),
      ...(resetWeeklyAnchor ? { weeklyAnchorAt: observedAt } : {}),
    };
    pools[poolId] = updated;
    const subscription = subscriptionOf(poolId);
    if (subscription) externalSubscriptions[subscription] = true;

    const flag = poolFlags[poolId];
    const recovered =
      pool.metering === 'dual_percent'
        ? Math.min(updated.primaryRemainingPct, updated.weeklyRemainingPct) > 0
        : pool.metering !== 'cloud_vault' && (updated.limit === 0 || updated.used < updated.limit);
    if (!skipFlagClear && flag?.depleted && recovered && observedMs >= (Date.parse(flag.flaggedAt) || 0)) {
      const { [poolId]: _cleared, ...rest } = poolFlags;
      poolFlags = rest;
      markFlagClearedLocally(poolId);
    }
  }
  return {
    state: {
      ...s,
      externalSubscriptions,
      poolFlags,
      pools: evaluatePoolAutoResets(pools, s.billingDayOfMonth, now).pools,
    },
    applied: accepted.length,
  };
}

export function mergeAgyUsage(state: DashboardState, snap: ParsedAgyUsageSnapshot, source: 'agy_cli_live' | 'agy_cli_paste', now: Date): DashboardState {
  const incoming = snap.groups.map((g): IncomingReading => ({
    poolId: g.poolId,
    reading: {
      primaryRemainingPct: g.fiveHourRemainingPct,
      weeklyRemainingPct: g.weeklyRemainingPct,
      exactPrimaryResetAt: g.fiveHourResetAt,
      exactWeeklyResetAt: g.weeklyResetAt,
      freshnessState: 'live',
    },
    observedAt: snap.syncedAt,
    source,
  }));
  const next = applyReadings(state, incoming, now).state;
  return {
    ...next,
    agySyncConfig: { ...next.agySyncConfig, lastSyncedAt: snap.syncedAt, lastSyncSource: source, lastRawSummary: snap.rawSummary },
    usageHistory: appendSnapshotThrottled(next.usageHistory, buildSnapshotPoint(next, now)),
  };
}

export function mergeScreenshot(state: DashboardState, res: ScreenshotSyncResult, now: Date): DashboardState {
  const inMinutes = (minutes?: number) =>
    minutes !== undefined && minutes > 0 ? new Date(Date.parse(res.syncedAt) + minutes * 60_000).toISOString() : undefined;
  const incoming = res.updates.map(({ poolId, primaryResetMinutes, weeklyResetHours, ...numbers }): IncomingReading => ({
    poolId,
    reading: { ...numbers, exactPrimaryResetAt: inMinutes(primaryResetMinutes), exactWeeklyResetAt: inMinutes((weeklyResetHours ?? 0) * 60) },
    observedAt: res.syncedAt,
    source: 'screenshot_ocr',
  }));
  const next = applyReadings(state, incoming, now).state;
  return { ...next, agySyncConfig: { ...next.agySyncConfig, lastSyncedAt: res.syncedAt, lastSyncSource: 'screenshot_ocr', lastRawSummary: res.summary } };
}

export function mergeDriveQuota(state: DashboardState, quota: ParsedDriveQuota, now: Date): DashboardState {
  const nowIso = now.toISOString();
  const storage: IncomingReading = {
    poolId: 'google-one-storage',
    reading: { used: quota.usedGb, limit: quota.limitGb },
    observedAt: nowIso,
    source: 'google_oauth',
  };
  const next = applyReadings(state, [storage], now).state;
  return {
    ...next,
    googleLiveSync: { ...next.googleLiveSync, lastDriveSyncAt: nowIso, connectedEmail: quota.email ?? next.googleLiveSync.connectedEmail },
    driveSyncConfig: { ...next.driveSyncConfig, lastSyncedAt: nowIso, connectedEmail: quota.email ?? next.driveSyncConfig.connectedEmail },
  };
}

function applyAuditPatch(s: DashboardState, patch: SelfAuditPatch, now: Date): DashboardState {
  const nowIso = now.toISOString();
  const month = getMonthString(now);
  const proof = { verifiedVia: 'gemini_audit', verifiedAt: nowIso } as const;
  switch (patch.kind) {
    case 'tier':
      return changeTier(s, patch.tierId, { preserveUsage: true, completeOnboarding: true }, now);
    case 'billing_day':
      return { ...s, billingDayOfMonth: patch.billingDayOfMonth };
    case 'monthly_price':
      return { ...s, customMonthlyPriceUsd: patch.priceUsd };
    case 'perk_status':
      return {
        ...s,
        perks: s.perks.map((p) =>
          p.id === patch.perkId ? { ...p, ...proof, completed: patch.completed, lastCompletedMonth: patch.completed ? month : p.lastCompletedMonth } : p
        ),
      };
    case 'cloud_credit_claim': {
      const known = s.creditTranches.find((t) => t.source === 'monthly_grant' && t.grantMonth === patch.grantMonth);
      const grant = known ?? createMonthlyTranche(patch.grantMonth, patch.grantedUsd, 'monthly_grant', 'Verified by Gemini self-audit');
      return {
        ...s,
        creditTranches: [...s.creditTranches.filter((t) => t !== known), { ...grant, grantedUsd: patch.grantedUsd, claimed: patch.claimed }],
        perks: patch.claimed && patch.grantMonth === month ? withClaimDone(s.perks, month, proof) : s.perks,
      };
    }
    default: {
      const { kind, poolId, ...reading } = patch;
      return applyReadings(s, [{ poolId, reading, observedAt: nowIso, source: 'gemini_self_audit' }], now).state;
    }
  }
}

export function mergeSelfAudit(state: DashboardState, proposals: SelfAuditProposalItem[], now: Date): DashboardState {
  if (proposals.length === 0) return state;
  const next = proposals.reduce((s, item) => applyAuditPatch(s, item.patch, now), leaveDemo(state, now));
  return { ...next, stateUpdatedAt: now.toISOString() };
}

function readingFromPage(o: ExtensionObservation, pool: PoolState, planLimit: number): PoolReading {
  if (pool.metering === 'cloud_vault') return {}; // Its money goes into the credit ledger instead.
  // Purchased top-ups can leave more than the plan's own limit.
  const limit = Math.max(o.limit ?? pool.customLimitOverride ?? planLimit, o.remaining ?? 0);
  return {
    primaryRemainingPct: o.primaryRemainingPct,
    weeklyRemainingPct: o.weeklyRemainingPct,
    exactPrimaryResetAt: o.exactPrimaryResetAt ?? undefined,
    exactWeeklyResetAt: o.exactWeeklyResetAt ?? undefined,
    used: o.used ?? (o.remaining === undefined ? undefined : limit - o.remaining),
    secondaryUsed: o.secondaryUsed,
    limit,
    freshnessState: 'live',
  };
}

/** What the AI Studio billing page says about prepay and promo credits. */
function applyBillingPage(s: DashboardState, o: ExtensionObservation, now: Date): DashboardState {
  const capturedAt = new Date(o.capturedAt);
  const next = { ...s, apiBillingMode: API_BILLING_MODES[o.apiBillingMode ?? ''] ?? s.apiBillingMode };

  if (typeof o.prepayBalanceUsd === 'number') {
    const { 'cloud-credits': flag, ...otherFlags } = s.poolFlags;
    const amount = `${o.prepayBalanceUsd < 0 ? '-' : ''}$${Math.abs(o.prepayBalanceUsd).toFixed(2)}`;
    const paused: PoolDepletionFlag = { depleted: true, note: `AI Studio Prepay balance ${amount} (paused)`, flaggedAt: o.capturedAt, source: 'extension' };
    const stillRaised = flag && Date.parse(flag.flaggedAt) > capturedAt.getTime() ? flag : undefined;
    const current = o.prepayBalanceUsd <= 0 ? paused : stillRaised;
    next.prepayBalanceUsd = o.prepayBalanceUsd;
    next.poolFlags = current ? { ...otherFlags, 'cloud-credits': current } : otherFlags;
  }

  if (typeof o.activePromoUsd === 'number') {
    const planGrantUsd = PLAN_TIERS[s.selectedTier].cloudMonthlyCreditUsd;
    next.creditTranches = matchReportedBalance(s.creditTranches, { balanceUsd: o.activePromoUsd, grantedUsd: o.limit }, planGrantUsd, capturedAt);
    const month = getMonthString(now);
    if (next.creditTranches.some((t) => t.source === 'monthly_grant' && t.grantMonth === month && t.claimed)) {
      next.perks = withClaimDone(s.perks, month);
    }
  }
  return next;
}

/**
 * The extension sends everything it ever captured on each page load, so only captures from after a pool's own numbers
 * count. Otherwise a reload would undo what the user entered since.
 */
export function mergeExtensionTelemetry(state: DashboardState, payload: ValidatedExtensionTelemetry, now: Date): MergeResult {
  const plan = buildInitialPoolsForTier(state.selectedTier, now);
  const news = payload.observations.filter((o) => state.pools[o.poolId] && isNewerReading(state.pools[o.poolId], o.capturedAt));
  const merged = applyReadings(
    state,
    news.map((o): IncomingReading => {
      const pool = state.pools[o.poolId];
      return { poolId: o.poolId, reading: readingFromPage(o, pool, plan[o.poolId]?.limit ?? pool.limit), observedAt: o.capturedAt, source: 'extension_live' };
    }),
    now
  );
  const billingPage = news.find((o) => o.poolId === 'cloud-credits');
  return billingPage ? { ...merged, state: applyBillingPage(merged.state, billingPage, now) } : merged;
}

/** When the bridge's quota numbers were measured. Local Claude activity is not a quota measurement. */
function bridgeSampleTime(pool: Record<string, unknown>): string | null {
  const updated = pool.verifiedSource ? pool.lastVerifiedAt : pool.lastUpdatedAt;
  const iso = pool.quotaObservedAt ?? (pool.verifiedSource === 'claude_local_activity' ? null : updated);
  return typeof iso === 'string' && Number.isFinite(Date.parse(iso)) ? iso : null;
}

/** The bridge's flags, plus those only this browser knows of, minus those cleared here or disproved by a later payment. */
function mergeFlags(s: DashboardState, remote: LocalBridgeTelemetryState['poolFlags']): Record<string, PoolDepletionFlag> {
  if (!remote) return s.poolFlags;
  const paidUntilMs = (s.prepayBalanceUsd ?? 0) > 0 ? Date.parse(s.pools['cloud-credits']?.quotaObservedAt ?? '') : Number.NaN;
  const own = Object.entries(s.poolFlags).filter(([, flag]) => flag.source === 'extension');
  const theirs = Object.entries(remote).filter(
    ([id, flag]) =>
      flag?.depleted && !isFlagClearedLocally(id, flag.flaggedAt) && !(id === 'cloud-credits' && Date.parse(flag.flaggedAt) <= paidUntilMs)
  );
  const next = Object.fromEntries([...own, ...theirs]);
  return JSON.stringify(next) === JSON.stringify(s.poolFlags) ? s.poolFlags : next;
}

export function mergeBridgeTelemetry(state: DashboardState, remote: LocalBridgeTelemetryState, now: Date): MergeResult {
  const { pools } = leaveDemo(state, now);
  const incoming: IncomingReading[] = [];
  let claudeActivityPatch: { observedApiActivityUsd5h?: number; observedApiActivityUsd7d?: number; recentSessions24h?: number } | null = null;

  for (const [poolId, remotePool] of Object.entries(remote.pools ?? {})) {
    const pool = pools[poolId];
    if (!pool || !remotePool) continue;

    // Activity-only Claude telemetry never carries subscription % — sync activity counters without clobbering %/timestamps.
    const isClaudeActivityOnly =
      poolId === 'claude-code' &&
      remotePool.verifiedSource === 'claude_local_activity' &&
      typeof remotePool.primaryRemainingPct !== 'number' &&
      typeof remotePool.weeklyRemainingPct !== 'number';
    if (isClaudeActivityOnly) {
      const next5h = typeof remotePool.observedApiActivityUsd5h === 'number' ? remotePool.observedApiActivityUsd5h : pool.observedApiActivityUsd5h;
      const next7d = typeof remotePool.observedApiActivityUsd7d === 'number' ? remotePool.observedApiActivityUsd7d : pool.observedApiActivityUsd7d;
      const nextSess = typeof remotePool.recentSessions24h === 'number' ? remotePool.recentSessions24h : pool.recentSessions24h;
      if (next5h !== pool.observedApiActivityUsd5h || next7d !== pool.observedApiActivityUsd7d || nextSess !== pool.recentSessions24h) {
        claudeActivityPatch = { observedApiActivityUsd5h: next5h, observedApiActivityUsd7d: next7d, recentSessions24h: nextSess };
      }
      continue;
    }

    const observedAt = bridgeSampleTime(remotePool);
    if (!observedAt || !isNewerReading(pool, observedAt)) continue;

    const number = (key: string) => (typeof remotePool[key] === 'number' ? (remotePool[key] as number) : undefined);
    const resetTime = (key: string): string | null | undefined => {
      if (!Object.prototype.hasOwnProperty.call(remotePool, key)) return undefined;
      if (remotePool[key] === null) return null;
      return typeof remotePool[key] === 'string' ? (remotePool[key] as string) : undefined;
    };
    const numbers = { primaryRemainingPct: number('primaryRemainingPct'), weeklyRemainingPct: number('weeklyRemainingPct'), used: number('used') };
    // Older versions stored the starting numbers of pools nobody had measured. Those are not news.
    const saysSomething = Object.entries(numbers).some(([key, value]) => value !== undefined && value !== pool[key as keyof typeof numbers]);
    if (!saysSomething && !pool.quotaObservedAt) continue;

    const reading: PoolReading = { ...numbers, exactPrimaryResetAt: resetTime('exactPrimaryResetAt'), exactWeeklyResetAt: resetTime('exactWeeklyResetAt') };
    incoming.push({ poolId, reading, observedAt, source: 'mcp_bridge' });
  }

  let merged = applyReadings(state, incoming, now);
  if (claudeActivityPatch && merged.state.pools['claude-code']) {
    merged = {
      applied: merged.applied + 1,
      state: {
        ...merged.state,
        pools: {
          ...merged.state.pools,
          'claude-code': { ...merged.state.pools['claude-code'], ...claudeActivityPatch },
        },
      },
    };
  }
  const poolFlags = mergeFlags(merged.state, remote.poolFlags);
  return poolFlags === merged.state.poolFlags ? merged : { ...merged, state: { ...merged.state, poolFlags } };
}

function mergeCodex(state: DashboardState, codex: NonNullable<MultiProviderBridgeResponse['codex']>, observedAt: string, now: Date): MergeResult {
  const pool = state.pools['openai-codex'];
  // Codex's own log beats routine hand edits, but never reverts a newer reading from another source (extension)
  // or an explicit manual reset to 100%/100% until a newer Codex rollout turn is recorded.
  const measuredElsewhere = Boolean(pool?.verifiedSource) && pool.verifiedSource !== 'codex_local_live';
  if (measuredElsewhere && !isNewerReading(pool, observedAt)) return { state, applied: 0 };
  const observedMs = Date.parse(observedAt);
  const resetMs = pool?.lastResetAt ? Date.parse(pool.lastResetAt) : Number.NaN;
  const manuallyResetToFull =
    Boolean(pool?.quotaObservedAt) &&
    pool.verifiedSource === null &&
    pool.primaryRemainingPct === 100 &&
    pool.weeklyRemainingPct === 100 &&
    pool.lastResetAt === pool.quotaObservedAt;
  if (manuallyResetToFull && Number.isFinite(resetMs) && Number.isFinite(observedMs) && observedMs <= resetMs) {
    return { state, applied: 0 };
  }

  const reading: PoolReading = {
    primaryRemainingPct: codex.primaryRemainingPct,
    weeklyRemainingPct: codex.weeklyRemainingPct,
    exactPrimaryResetAt: codex.exactPrimaryResetAt ?? null,
    exactWeeklyResetAt: codex.exactWeeklyResetAt ?? null,
    freshnessState: codex.freshnessState ?? 'live',
  };
  const merged = applyReadings(
    state,
    [{ poolId: 'openai-codex', reading, observedAt, source: 'codex_local_live', skipFlagClear: Boolean(codex.rateLimitReached) }],
    now
  );
  if (merged.applied === 0) return merged;
  const { pools, externalSubscriptions } = merged.state;
  return {
    ...merged,
    state: {
      ...merged.state,
      pools: { ...pools, 'openai-codex': { ...pools['openai-codex'], subscriptionLabel: codex.subscriptionLabel } },
      externalSubscriptions: { ...externalSubscriptions, codexTier: codex.planType ?? externalSubscriptions.codexTier },
    },
  };
}

/** Local Claude logs show activity, not how much quota is left, so they never replace a measured percentage. */
function mergeClaudeActivity(state: DashboardState, claude: NonNullable<MultiProviderBridgeResponse['claude']>, now: Date): MergeResult {
  if (!acceptsReadings(state, 'claude-code')) return { state, applied: 0 };
  const s = leaveDemo(state, now);
  const nowIso = now.toISOString();
  const pool = s.pools['claude-code'];
  const ifAhead = (iso?: string | null) => (iso && Date.parse(iso) > now.getTime() ? iso : null);
  const next: PoolState = {
    ...pool,
    visible: shownAfterReading(pool, s.externalSubscriptions),
    observedApiActivityUsd5h: claude.observedApiActivityUsd5h,
    observedApiActivityUsd7d: claude.observedApiActivityUsd7d,
    recentSessions24h: claude.recentSessions24h,
    exactPrimaryResetAt: ifAhead(pool.exactPrimaryResetAt) ?? claude.estimatedPrimaryResetAt ?? null,
    exactWeeklyResetAt: ifAhead(pool.exactWeeklyResetAt) ?? claude.estimatedWeeklyResetAt ?? null,
    ...(pool.quotaObservedAt
      ? {}
      : { verifiedSource: 'claude_local_activity', lastVerifiedAt: claude.lastActivityAt ?? nowIso, lastUpdatedAt: nowIso }),
  };
  return {
    state: {
      ...s,
      pools: { ...s.pools, 'claude-code': next },
      externalSubscriptions: { ...s.externalSubscriptions, claudeEnabled: true },
    },
    applied: 1,
  };
}

export function mergeMultiProvider(state: DashboardState, res: MultiProviderBridgeResponse, now: Date): MergeResult {
  const codex = res.codex?.available ? mergeCodex(state, res.codex, res.codex.observedAt ?? res.collectedAt ?? now.toISOString(), now) : { state, applied: 0 };
  const claude = res.claude?.available ? mergeClaudeActivity(codex.state, res.claude, now) : { state: codex.state, applied: 0 };
  return { state: claude.state, applied: codex.applied + claude.applied };
}
