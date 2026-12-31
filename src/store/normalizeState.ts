import { PLAN_TIERS, POOL_ORDER_DEFAULT, buildExpiryIsoForMonth, buildFreshState } from '../data/plans';
import type {
  ApiBillingMode,
  CouncilSessionRecord,
  CreditTranche,
  DashboardState,
  GitHubRepoSummary,
  LivingWorkflowBlueprint,
  PerkItem,
  PlanTierId,
  PoolDepletionFlag,
  PoolState,
  ProjectSignalBundle,
  StructuredOptimizationReport,
} from '../types/dashboard';
import { isGrantMonth } from '../utils/creditLedger';
import { DEFAULT_AGY_BRIDGE_URL, resolveLocalBridgeBase } from '../utils/localBridge';
import { clampPct, withLaterReadings } from '../utils/poolReadings';

export const MAX_LOGS = 60;

type Saved = Record<string, unknown>;

const isObject = (v: unknown): v is Saved => typeof v === 'object' && v !== null && !Array.isArray(v);
const kindOf = (v: unknown): string => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
const numberOr = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : fallback);
const isoOrNull = (v: unknown): string | null => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);

/** Lays saved values over the defaults, for known keys only and only when the value has the kind the app expects. */
function overlay<T extends object>(defaults: T, saved: unknown): T {
  if (!isObject(saved)) return defaults;
  const next = { ...defaults } as Saved;
  for (const [key, fallback] of Object.entries(defaults)) {
    const value = saved[key];
    if (fallback === null ? value !== undefined : kindOf(value) === kindOf(fallback)) next[key] = value;
  }
  return next as T;
}

/** Keeps the entries that have every list a view maps over, so one damaged entry cannot take the whole view down. */
function entriesWith<T>(saved: unknown, ...lists: Array<keyof T & string>): T[] {
  return (Array.isArray(saved) ? saved : []).filter((item) => isObject(item) && lists.every((key) => Array.isArray(item[key]))) as T[];
}

/** Pools that older versions had. They only exist for people who still have one saved. */
const RETIRED_POOLS: Record<string, PoolState> = {
  'topup-credits': {
    id: 'topup-credits',
    name: 'Top-Up AI Credits',
    shortName: 'Top-Up Overflow',
    category: 'creative',
    provider: 'google',
    accent: 'amber',
    metering: 'numeric_credits',
    cadence: 'none',
    sharing: 'shared',
    visible: true,
    description: 'Purchased overflow AI credits that keep Gemini, Antigravity, and Flow running when base pools hit 0.',
    officialUrl: 'https://one.google.com/',
    unit: 'credits',
    used: 0,
    limit: 0,
    primaryRemainingPct: 100,
    weeklyRemainingPct: 100,
    windowStartedAt: null,
    weeklyAnchorAt: null,
    lastResetAt: new Date(0).toISOString(),
    lastUpdatedAt: new Date(0).toISOString(),
    quickActions: [
      { id: 'topup-use-50', label: 'Use 50', delta: 50 },
      { id: 'topup-use-250', label: 'Use 250', delta: 250 },
    ],
  },
};
const RENAMED_POOLS: Record<string, string> = { 'labs-frontier': 'labs-workspace' };
const FORMER_PERK_IDS: Record<string, string> = { 'perk-workspace-ai': 'perk-workspace', 'perk-mariner-genie': 'perk-genie-mariner' };

const OPTIONAL_POOL_FIELDS: Partial<Record<keyof PoolState, 'number' | 'string'>> = {
  secondaryUsed: 'number',
  customLimitOverride: 'number',
  observedApiActivityUsd5h: 'number',
  observedApiActivityUsd7d: 'number',
  recentSessions24h: 'number',
  customNotes: 'string',
  freshnessState: 'string',
  subscriptionLabel: 'string',
};

/** Saves from before readings were timed: work out when the numbers were measured, or that they never were. */
function inferObservedAt(base: PoolState, pool: PoolState, isDemo: boolean): string | undefined {
  if (pool.verifiedSource && pool.verifiedSource !== 'claude_local_activity') return pool.lastVerifiedAt ?? pool.lastUpdatedAt;
  const hasUsage = pool.used !== base.used || pool.primaryRemainingPct < 100 || pool.weeklyRemainingPct < 100;
  const touched = !isDemo || pool.lastUpdatedAt !== pool.lastResetAt;
  return hasUsage && touched ? pool.lastUpdatedAt : undefined;
}

/**
 * Puts saved usage back on a pool. What the pool is (name, metering, cadence, links, buttons) always comes from the
 * current plan data, because older saves still describe pools in ways the reset timers no longer understand.
 */
export function restorePool(base: PoolState, saved: unknown, isDemo: boolean): PoolState {
  if (!isObject(saved)) return base;
  const visible = typeof saved.visible === 'boolean' ? saved.visible : base.visible;
  const sameMeter = saved.metering === undefined || saved.metering === base.metering;
  if (!sameMeter || base.metering === 'entitlement') return { ...base, visible };

  const optional = Object.fromEntries(
    Object.entries(OPTIONAL_POOL_FIELDS).filter(([key, type]) => typeof saved[key] === type).map(([key]) => [key, saved[key]])
  ) as Partial<PoolState>;
  const breakdown = saved.storageBreakdownGb;
  const pool: PoolState = {
    ...base,
    ...optional,
    visible,
    used: numberOr(saved.used, base.used),
    limit: numberOr(saved.limit, base.limit),
    primaryRemainingPct: clampPct(numberOr(saved.primaryRemainingPct, base.primaryRemainingPct)),
    weeklyRemainingPct: clampPct(numberOr(saved.weeklyRemainingPct, base.weeklyRemainingPct)),
    windowStartedAt: isoOrNull(saved.windowStartedAt),
    weeklyAnchorAt: isoOrNull(saved.weeklyAnchorAt) ?? base.weeklyAnchorAt,
    exactPrimaryResetAt: isoOrNull(saved.exactPrimaryResetAt),
    exactWeeklyResetAt: isoOrNull(saved.exactWeeklyResetAt),
    lastResetAt: isoOrNull(saved.lastResetAt) ?? base.lastResetAt,
    lastUpdatedAt: isoOrNull(saved.lastUpdatedAt) ?? base.lastUpdatedAt,
    lastVerifiedAt: isoOrNull(saved.lastVerifiedAt),
    verifiedSource: typeof saved.verifiedSource === 'string' ? (saved.verifiedSource as PoolState['verifiedSource']) : null,
    ...(isObject(breakdown)
      ? { storageBreakdownGb: { drive: numberOr(breakdown.drive, 0), photos: numberOr(breakdown.photos, 0), gmail: numberOr(breakdown.gmail, 0) } }
      : {}),
  };
  const quotaObservedAt = isoOrNull(saved.quotaObservedAt) ?? inferObservedAt(base, pool, isDemo);
  return quotaObservedAt ? { ...pool, quotaObservedAt } : pool;
}

function restorePools(fresh: DashboardState, raw: Saved): Pick<DashboardState, 'pools' | 'poolOrder' | 'externalSubscriptions'> {
  const savedPools = isObject(raw.pools) ? raw.pools : {};
  const isDemo = raw.isDemoData === true;
  const pools: Record<string, PoolState> = {};
  for (const [id, base] of Object.entries(fresh.pools)) {
    const formerId = Object.keys(RENAMED_POOLS).find((old) => RENAMED_POOLS[old] === id);
    pools[id] = restorePool(base, savedPools[id] ?? (formerId && savedPools[formerId]), isDemo);
  }
  for (const [id, base] of Object.entries(RETIRED_POOLS)) {
    if (isObject(savedPools[id])) pools[id] = restorePool(base, savedPools[id], isDemo);
  }

  const externalSubscriptions = overlay(fresh.externalSubscriptions, raw.externalSubscriptions);
  // Saves older than schema 9 always showed an enabled provider; since then a hidden one was hidden by the user.
  const showProvider = (id: string, enabled: boolean) => {
    const saved = savedPools[id];
    const hiddenByUser = raw.schemaVersion === 9 && isObject(saved) && saved.visible === false;
    pools[id] = { ...pools[id], visible: enabled && !hiddenByUser };
  };
  showProvider('openai-codex', externalSubscriptions.codexEnabled);
  showProvider('claude-code', externalSubscriptions.claudeEnabled);
  showProvider('xai-grok', externalSubscriptions.grokEnabled);

  const savedOrder = (Array.isArray(raw.poolOrder) ? raw.poolOrder : []).map((id) => RENAMED_POOLS[id] ?? id);
  const poolOrder = [...new Set<string>([...savedOrder, ...POOL_ORDER_DEFAULT, ...Object.keys(pools)])].filter((id) => Object.hasOwn(pools, id));
  return { pools, poolOrder, externalSubscriptions };
}

function restoreTranche(saved: Saved): CreditTranche | null {
  const grantMonth = typeof saved.grantMonth === 'string' ? saved.grantMonth : '';
  const expiresAt = isoOrNull(saved.expiresAt) ?? (isGrantMonth(grantMonth) ? buildExpiryIsoForMonth(grantMonth) : null);
  if (!expiresAt) return null;
  return {
    id: typeof saved.id === 'string' ? saved.id : `tranche-${grantMonth}`,
    grantMonth,
    grantedUsd: numberOr(saved.grantedUsd, 0),
    spentUsd: numberOr(saved.spentUsd, 0),
    expiresAt,
    claimed: saved.claimed === true,
    source: saved.source === 'manual' || saved.source === 'gcp_bonus' ? saved.source : 'monthly_grant',
    ...(typeof saved.note === 'string' ? { note: saved.note } : {}),
  };
}

export function restorePerks(fresh: PerkItem[], saved: unknown): PerkItem[] {
  const byId = new Map(entriesWith<PerkItem>(saved).map((perk) => [perk.id, perk]));
  return fresh.map((perk) => {
    const prev = byId.get(perk.id) ?? byId.get(FORMER_PERK_IDS[perk.id]);
    if (!prev) return perk;
    return { ...perk, completed: Boolean(prev.completed), lastCompletedMonth: prev.lastCompletedMonth, verifiedVia: prev.verifiedVia, verifiedAt: prev.verifiedAt };
  });
}

function restoreFlags(saved: unknown, nowIso: string): Record<string, PoolDepletionFlag> {
  const flags = Object.entries(isObject(saved) ? saved : {}).filter((entry): entry is [string, Saved] => isObject(entry[1]) && entry[1].depleted === true);
  return Object.fromEntries(
    flags.map(([id, flag]) => [id, { depleted: true, note: String(flag.note ?? ''), flaggedAt: isoOrNull(flag.flaggedAt) ?? nowIso, source: String(flag.source ?? '') }])
  );
}

/** Built-in workflows follow the app's newer versions; anything the user or a council changed stays as saved. */
function restoreWorkflows(fresh: LivingWorkflowBlueprint[], saved: unknown): LivingWorkflowBlueprint[] {
  const workflows = entriesWith<LivingWorkflowBlueprint>(saved, 'steps', 'learnedNotes', 'changelog');
  if (workflows.length === 0) return fresh;
  return workflows.map((wf) => {
    const builtIn = wf.origin === 'core' ? fresh.find((d) => d.id === wf.id) : undefined;
    return builtIn && builtIn.version > wf.version ? builtIn : wf;
  });
}

export const API_BILLING_MODES: Record<string, ApiBillingMode> = {
  prepay: 'prepay',
  postpay: 'postpay',
  vertex: 'vertex',
  prepay_ai_studio: 'prepay',
  postpay_gcp: 'postpay',
};

/**
 * Turns saved data from this or any older version (localStorage, a backup file, Drive) into a complete state. Unknown
 * keys are dropped, so nothing in a file can replace one of the store's own actions.
 */
export function normalizeDashboardState(input?: unknown): DashboardState {
  const raw = isObject(input) ? input : {};
  const tier = typeof raw.selectedTier === 'string' && Object.hasOwn(PLAN_TIERS, raw.selectedTier) ? (raw.selectedTier as PlanTierId) : 'ai_pro';
  const billingDay = Math.min(31, Math.max(1, Math.round(numberOr(raw.billingDayOfMonth, 15))));
  const fresh = buildFreshState(tier, billingDay, false);
  const base = overlay(fresh, raw);
  const drive = overlay(fresh.driveSyncConfig, raw.driveSyncConfig);
  const google = overlay({ ...fresh.googleLiveSync, oauthClientId: drive.oauthClientId, connectedEmail: drive.connectedEmail }, raw.googleLiveSync);
  const agy = overlay(fresh.agySyncConfig, raw.agySyncConfig);
  const github = overlay(fresh.githubContext, raw.githubContext);
  const radar = entriesWith<DashboardState['toolRadar'][number]>(raw.toolRadar);

  return {
    ...base,
    ...restorePools(fresh, raw),
    schemaVersion: 9,
    stateUpdatedAt: isoOrNull(raw.stateUpdatedAt) ?? fresh.stateUpdatedAt,
    selectedTier: tier,
    billingDayOfMonth: billingDay,
    familyMemberCount: Math.min(6, Math.max(1, Math.round(base.familyMemberCount))),
    customMonthlyPriceUsd: typeof raw.customMonthlyPriceUsd === 'number' ? raw.customMonthlyPriceUsd : null,
    apiBillingMode: API_BILLING_MODES[String(raw.apiBillingMode)] ?? 'unknown',
    prepayBalanceUsd: typeof raw.prepayBalanceUsd === 'number' ? raw.prepayBalanceUsd : null,
    creditTranches: Array.isArray(raw.creditTranches)
      ? entriesWith<Saved>(raw.creditTranches).map(restoreTranche).filter((t): t is CreditTranche => t !== null)
      : fresh.creditTranches,
    perks: restorePerks(fresh.perks, raw.perks),
    usageLogs: entriesWith<DashboardState['usageLogs'][number]>(raw.usageLogs).slice(0, MAX_LOGS),
    usageHistory: entriesWith<DashboardState['usageHistory'][number]>(raw.usageHistory).slice(-90),
    poolFlags: restoreFlags(raw.poolFlags, new Date().toISOString()),
    localProjectSignals: entriesWith<ProjectSignalBundle>(raw.localProjectSignals, 'signals'),
    projectDecisionNotes: Object.fromEntries(Object.entries(base.projectDecisionNotes).filter(([, notes]) => isObject(notes))),
    promptOutcomes: entriesWith<DashboardState['promptOutcomes'][number]>(raw.promptOutcomes).slice(-300),
    playbookPolicy: overlay(fresh.playbookPolicy, raw.playbookPolicy),
    playbookSnapshots: entriesWith<DashboardState['playbookSnapshots'][number]>(raw.playbookSnapshots).filter((s) => isObject(s.policy)).slice(0, 10),
    livingWorkflows: restoreWorkflows(fresh.livingWorkflows, raw.livingWorkflows),
    workflowSnapshots: entriesWith<DashboardState['workflowSnapshots'][number]>(raw.workflowSnapshots, 'workflows').slice(0, 10),
    toolRadar: radar.length > 0 ? radar : fresh.toolRadar,
    councilSessions: entriesWith<CouncilSessionRecord>(raw.councilSessions, 'seats', 'proposals').slice(0, 5),
    googleLiveSync: { ...google, monitoringSnapshot: typeof google.monitoringSnapshot?.geminiApiRequests24h === 'number' ? google.monitoringSnapshot : null },
    driveSyncConfig: drive,
    agySyncConfig: { ...agy, bridgeUrl: resolveLocalBridgeBase(agy.bridgeUrl) ?? DEFAULT_AGY_BRIDGE_URL },
    githubContext: { ...github, repos: entriesWith<GitHubRepoSummary>(github.repos) },
    advisorConfig: overlay(fresh.advisorConfig, raw.advisorConfig),
    savedOptimizationReports: entriesWith<StructuredOptimizationReport>(raw.savedOptimizationReports, 'rebalanceMoves', 'splitWorkflow', 'weeklyActionPlan').slice(0, 6),
  };
}

/** False for a browser that was only opened, or only shows the demo: nothing on it is worth keeping or copying. */
export function hasOwnData(s: DashboardState): boolean {
  if (s.isDemoData) return false;
  return (
    s.onboarded ||
    s.usageLogs.length > 0 ||
    s.perks.some((p) => p.completed) ||
    s.creditTranches.some((t) => t.source === 'manual' || t.claimed || t.spentUsd > 0) ||
    Object.values(s.pools).some((p) => p.quotaObservedAt || p.verifiedSource)
  );
}

/**
 * Brings this browser and the copy on Drive together. The side the user edited last decides the plan, credits and lists,
 * but a browser where no plan was ever chosen does not overrule one where it was. Pool numbers go by when they were
 * measured, whichever side they are on. Keys, theme, bridge settings and private project data stay this browser's own.
 */
export function mergeCloudState(local: DashboardState, remote: unknown, syncedAt: string): { state: DashboardState; pulled: boolean } {
  const cloud = normalizeDashboardState(remote);
  const standing = (s: DashboardState) => (hasOwnData(s) ? (s.onboarded ? 2 : 1) : 0);
  const editedLater = Date.parse(cloud.stateUpdatedAt) > Date.parse(local.stateUpdatedAt);
  const pulled = standing(cloud) > standing(local) || (standing(cloud) > 0 && standing(cloud) === standing(local) && editedLater);

  const base = pulled ? takeCloudState(local, cloud) : local;
  const pools = standing(cloud) > 0 && standing(local) > 0 ? withLaterReadings(base, pulled ? local : cloud) : base.pools;
  return { state: { ...base, pools, driveSyncConfig: { ...local.driveSyncConfig, lastSyncedAt: syncedAt } }, pulled };
}

function takeCloudState(local: DashboardState, next: DashboardState): DashboardState {
  return {
    ...next,
    theme: local.theme,
    advisorConfig: local.advisorConfig,
    agySyncConfig: local.agySyncConfig,
    googleLiveSync: {
      ...next.googleLiveSync,
      oauthClientId: local.googleLiveSync.oauthClientId || next.googleLiveSync.oauthClientId,
      gcpProjectId: local.googleLiveSync.gcpProjectId || next.googleLiveSync.gcpProjectId,
    },
    localProjectSignals: local.localProjectSignals,
    localProjectsLastSyncedAt: local.localProjectsLastSyncedAt,
    promptOutcomes: local.promptOutcomes,
    playbookSnapshots: local.playbookSnapshots,
  };
}
