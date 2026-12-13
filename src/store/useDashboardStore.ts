import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  PLAN_TIERS,
  POOL_ORDER_DEFAULT,
  buildDemoUltraState,
  buildExpiryIsoForMonth,
  buildFreshState,
  buildInitialPerks,
  buildInitialPoolsForTier,
  getMonthString,
} from '../data/plans';
import type {
  AdvisorConfig,
  ApiBillingMode,
  CouncilSessionRecord,
  CouncilWorkflowProposal,
  CreditTranche,
  DashboardState,
  EmergingToolEntry,
  ExternalSubscriptionConfig,
  FamilySeatTracker,
  GitHubRepoSummary,
  LiveCloudMonitoringSnapshot,
  MetaCoachPatchProposal,
  PlanTierId,
  PoolDepletionFlag,
  PoolState,
  ProjectSignalBundle,
  PromptOutcomeEvent,
  StructuredOptimizationReport,
  ToolRadarStatus,
  UsageLogEntry,
  ValueDisplayMode,
} from '../types/dashboard';
import type { MultiProviderBridgeResponse } from '../utils/multiProviderBridge';
import {
  applyCouncilProposalToState,
  createDefaultLivingWorkflows,
  createDefaultToolRadar,
} from '../utils/adaptiveWorkflows';
import { applyBoundedPolicyPatch, createDefaultPlaybookPolicy } from '../utils/metaCoach';
import type { ValidatedExtensionTelemetry } from '../utils/extensionBridge';
import { isFlagClearedLocally, type LocalBridgeTelemetryState } from '../utils/bridgeTelemetry';
import type { SelfAuditProposalItem } from '../utils/geminiSelfAudit';
import { applySpendFifo, createMonthlyTranche, roundUsd } from '../utils/creditLedger';
import {
  DEFAULT_AGY_BRIDGE_URL,
  isAllowedLocalBridgeUrl,
  type ParsedAgyUsageSnapshot,
} from '../utils/agyUsageParser';
import type { ParsedDriveQuota } from '../utils/importers';
import { evaluatePoolAutoResets } from '../utils/resetTimers';
import type { ScreenshotSyncResult } from '../utils/screenshotSync';
import { appendSnapshotThrottled, buildSnapshotPoint } from '../utils/usageHistory';

const MAX_LOGS = 60;

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

interface SelectTierOptions {
  preserveUsage?: boolean;
  completeOnboarding?: boolean;
  billingDayOfMonth?: number;
  familySharingEnabled?: boolean;
  familyMemberCount?: number;
}

interface PoolOverridesInput {
  limit?: number;
  visible?: boolean;
  customNotes?: string;
}

export interface DashboardActions {
  selectTier: (tierId: PlanTierId, options?: SelectTierOptions) => void;
  loadDemoProfile: (options?: { apiValueMode?: boolean }) => void;
  setTheme: (theme: 'dark' | 'light') => void;
  toggleTheme: () => void;
  setValueDisplayMode: (mode: ValueDisplayMode) => void;
  toggleValueDisplayMode: () => void;
  setBillingConfig: (config: {
    billingDayOfMonth?: number;
    billingCycle?: 'monthly' | 'annual';
    customMonthlyPriceUsd?: number | null;
  }) => void;
  setFamilyConfig: (config: {
    familySharingEnabled?: boolean;
    familyMemberCount?: number;
  }) => void;

  updatePoolPercent: (poolId: string, primaryRemainingPct: number, weeklyRemainingPct?: number) => void;
  updatePoolNumeric: (poolId: string, used: number, secondaryUsed?: number) => void;
  syncPoolRemainingTimer: (poolId: string, hoursRemaining: number, minutesRemaining: number) => void;
  restorePoolSnapshot: (poolId: string, snapshot: PoolState) => void;
  logQuickAction: (poolId: string, delta: number, label: string) => void;
  startRollingWindow: (poolId: string) => void;
  resetPoolNow: (poolId: string) => void;
  updatePoolOverrides: (poolId: string, overrides: PoolOverridesInput) => void;
  resetPoolToTierDefault: (poolId: string) => void;
  runAutoResets: (now?: Date) => number;

  claimMonthlyCloudCredit: (trancheId?: string) => void;
  addManualTranche: (input: {
    grantMonth: string;
    grantedUsd: number;
    source?: CreditTranche['source'];
    note?: string;
    claimed?: boolean;
  }) => void;
  logCloudSpend: (
    spendUsd: number,
    label: string,
    source?: UsageLogEntry['source']
  ) => { appliedFromCreditsUsd: number; outOfPocketUsd: number };
  deleteTranche: (trancheId: string) => void;

  togglePerk: (perkId: string) => void;
  markHubChecked: (hubId: string) => void;

  setDriveClientId: (clientId: string) => void;
  updateGoogleLiveSyncConfig: (patch: {
    oauthClientId?: string;
    gcpProjectId?: string;
    connectedEmail?: string | null;
  }) => void;
  applyDriveQuotaSync: (quota: ParsedDriveQuota) => void;
  applyCloudMonitoringSnapshot: (snapshot: LiveCloudMonitoringSnapshot) => void;
  updateAgyBridgeUrl: (bridgeUrl: string) => void;
  applyAgyUsageSync: (
    snapshot: ParsedAgyUsageSnapshot,
    source: 'agy_cli_live' | 'agy_cli_paste'
  ) => void;
  applyScreenshotSync: (result: ScreenshotSyncResult) => void;
  setCloudSyncTimestamp: (syncedAt: string) => void;
  applyCloudSyncedState: (remote: Partial<DashboardState>, syncedAt: string) => void;
  setAutoSyncEnabled: (enabled: boolean) => void;
  setRefillAlertsEnabled: (enabled: boolean) => void;
  recordUsageSnapshot: (now?: Date) => void;
  applyExtensionTelemetrySync: (payload: ValidatedExtensionTelemetry) => number;
  applyBridgeTelemetryMerge: (remote: LocalBridgeTelemetryState) => number;
  applyGeminiSelfAuditProposals: (proposals: SelfAuditProposalItem[]) => number;
  setPoolDepletionFlag: (poolId: string, flag: PoolDepletionFlag | null) => void;
  setApiBillingDiagnostic: (patch: {
    apiBillingMode?: ApiBillingMode;
    prepayBalanceUsd?: number | null;
  }) => void;
  dismissPlanNotice: (noticeId: string) => void;
  restorePlanNotices: () => void;
  setFamilySeatTracker: (patch: Partial<FamilySeatTracker>) => void;
  toggleRecipeStep: (recipeId: string, stepId: string) => void;
  resetRecipeProgress: (recipeId: string) => void;

  setExternalSubscriptions: (patch: Partial<ExternalSubscriptionConfig>) => void;
  applyMultiProviderTelemetry: (res: MultiProviderBridgeResponse) => number;
  setLocalProjectSignals: (projects: ProjectSignalBundle[]) => void;
  updateProjectDecisionNote: (
    projectId: string,
    decisionId: string,
    patch: { resolved?: boolean; note?: string }
  ) => void;
  recordPromptOutcome: (event: PromptOutcomeEvent) => void;
  applyMetaCoachPatch: (proposal: MetaCoachPatchProposal) => void;
  rollbackPlaybookPolicy: (version?: number) => boolean;
  toggleMuteProject: (projectId: string) => void;
  recordCouncilSession: (session: CouncilSessionRecord) => void;
  applyCouncilWorkflowProposal: (sessionId: string, proposalId: string) => string | null;
  rollbackLivingWorkflows: () => boolean;
  addEmergingTool: (tool: Omit<EmergingToolEntry, 'id' | 'discoveredAt' | 'discoveredBy' | 'status'>) => void;
  updateEmergingToolStatus: (toolId: string, status: ToolRadarStatus) => void;

  saveGitHubContext: (username: string, repos: GitHubRepoSummary[]) => void;
  addManualGitHubProject: (repo: GitHubRepoSummary) => void;
  toggleGitHubRepoIncluded: (repoId: number) => void;
  removeGitHubRepo: (repoId: number) => void;
  updateAdvisorConfig: (patch: Partial<AdvisorConfig>) => void;

  saveOptimizationReport: (report: StructuredOptimizationReport) => void;
  toggleReportActionItem: (reportId: string, actionId: string) => void;
  deleteOptimizationReport: (reportId: string) => void;

  deleteUsageLog: (logId: string) => void;
  clearUsageLogs: () => void;

  importBackupState: (next: DashboardState) => void;
  resetAllData: () => void;
}

export type DashboardStore = DashboardState & DashboardActions;

function appendLog(logs: UsageLogEntry[], entry: UsageLogEntry): UsageLogEntry[] {
  return [entry, ...logs].slice(0, MAX_LOGS);
}

/**
 * Safely normalizes and upgrades persisted state or imported JSON backups from any schema version (v1..v5)
 * so new pools (like `antigravity-partner`) and config blocks are always present.
 */
export function normalizeDashboardState(input: Partial<DashboardState> | undefined): DashboardState {
  if (!input || !input.selectedTier || !PLAN_TIERS[input.selectedTier]) {
    return buildFreshState('ai_pro', 15, false);
  }
  const freshPools = buildInitialPoolsForTier(input.selectedTier, new Date());
  const mergedPools: Record<string, PoolState> = {};
  for (const [id, fp] of Object.entries(freshPools)) {
    const prev = input.pools?.[id];
    mergedPools[id] = prev
      ? {
          ...fp,
          ...prev,
          name: id === 'antigravity' ? fp.name : prev.name,
          shortName: id === 'antigravity' ? fp.shortName : prev.shortName,
          includedModels:
            id === 'antigravity'
              ? fp.includedModels
              : (prev.includedModels ?? fp.includedModels),
          liveCheckPath:
            id === 'antigravity' ? fp.liveCheckPath : (prev.liveCheckPath ?? fp.liveCheckPath),
          liveSyncSupport: fp.liveSyncSupport,
        }
      : fp;
  }
  const existingOrder = Array.isArray(input.poolOrder)
    ? [...input.poolOrder]
    : [...POOL_ORDER_DEFAULT];
  if (!existingOrder.includes('antigravity-partner')) {
    const agyIdx = existingOrder.indexOf('antigravity');
    if (agyIdx >= 0) {
      existingOrder.splice(agyIdx + 1, 0, 'antigravity-partner');
    } else {
      existingOrder.push('antigravity-partner');
    }
  }
  for (const extPoolId of ['openai-codex', 'claude-code']) {
    if (!existingOrder.includes(extPoolId)) {
      const partnerIdx = existingOrder.indexOf('antigravity-partner');
      if (partnerIdx >= 0) {
        existingOrder.splice(partnerIdx + 1, 0, extPoolId);
      } else {
        existingOrder.push(extPoolId);
      }
    }
  }

  const extSubs: ExternalSubscriptionConfig = {
    claudeEnabled: Boolean(input.externalSubscriptions?.claudeEnabled),
    claudeTier: input.externalSubscriptions?.claudeTier ?? 'pro',
    codexEnabled: Boolean(input.externalSubscriptions?.codexEnabled),
    codexTier: input.externalSubscriptions?.codexTier ?? 'plus',
  };
  if (mergedPools['openai-codex']) {
    mergedPools['openai-codex'] = {
      ...mergedPools['openai-codex'],
      visible: extSubs.codexEnabled,
    };
  }
  if (mergedPools['claude-code']) {
    mergedPools['claude-code'] = {
      ...mergedPools['claude-code'],
      visible: extSubs.claudeEnabled,
    };
  }

  const defaultWorkflows = createDefaultLivingWorkflows();
  const mergedWorkflows =
    Array.isArray(input.livingWorkflows) && input.livingWorkflows.length > 0
      ? input.livingWorkflows.map((w) => {
          const upgraded = defaultWorkflows.find((dw) => dw.id === w.id);
          if (upgraded && w.origin === 'core' && w.version < upgraded.version) {
            return upgraded;
          }
          return w;
        })
      : defaultWorkflows;

  const defaultRadar = createDefaultToolRadar();
  const mergedRadar = (() => {
    if (!Array.isArray(input.toolRadar) || input.toolRadar.length === 0) return defaultRadar;
    const existingIds = new Set(input.toolRadar.map((t) => t.id));
    const missingCouncilDefaults = defaultRadar.filter(
      (t) => t.discoveredBy === 'meta_council' && !existingIds.has(t.id)
    );
    return [...missingCouncilDefaults, ...input.toolRadar].slice(0, 24);
  })();

  return {
    ...buildFreshState(
      input.selectedTier,
      input.billingDayOfMonth ?? 15,
      input.familySharingEnabled ?? false
    ),
    ...input,
    schemaVersion: 9,
    isDemoData: input.isDemoData ?? false,
    pools: mergedPools,
    poolOrder: existingOrder,
    poolFlags: input.poolFlags ?? {},
    clearedPoolFlags: input.clearedPoolFlags ?? {},
    recipeProgress: input.recipeProgress ?? {},
    extensionLastSyncedAt: input.extensionLastSyncedAt ?? null,
    apiBillingMode: input.apiBillingMode ?? 'unknown',
    prepayBalanceUsd:
      typeof input.prepayBalanceUsd === 'number' ? input.prepayBalanceUsd : null,
    dismissedNoticeIds: Array.isArray(input.dismissedNoticeIds)
      ? input.dismissedNoticeIds
      : [],
    familySeats: input.familySeats ?? {
      totalSeats: 6,
      filledSeats: Math.min(6, Math.max(1, input.familyMemberCount ?? 1)),
      youtubeSeatsFilled: Math.min(6, Math.max(1, input.familyMemberCount ?? 1)),
    },
    valueDisplayMode: input.valueDisplayMode === 'api_value' ? 'api_value' : 'usage',
    externalSubscriptions: extSubs,
    localProjectSignals: Array.isArray(input.localProjectSignals) ? input.localProjectSignals : [],
    projectDecisionNotes: input.projectDecisionNotes ?? {},
    promptOutcomes: Array.isArray(input.promptOutcomes) ? input.promptOutcomes.slice(-300) : [],
    playbookPolicy: input.playbookPolicy
      ? { ...createDefaultPlaybookPolicy(), ...input.playbookPolicy }
      : createDefaultPlaybookPolicy(),
    playbookSnapshots: Array.isArray(input.playbookSnapshots)
      ? input.playbookSnapshots.slice(0, 10)
      : [],
    livingWorkflows: mergedWorkflows,
    workflowSnapshots: Array.isArray(input.workflowSnapshots)
      ? input.workflowSnapshots.slice(0, 10)
      : [],
    toolRadar: mergedRadar,
    councilSessions: Array.isArray(input.councilSessions)
      ? input.councilSessions.slice(0, 5)
      : [],
    googleLiveSync: input.googleLiveSync ?? {
      oauthClientId: input.driveSyncConfig?.oauthClientId ?? '',
      gcpProjectId: '',
      connectedEmail: input.driveSyncConfig?.connectedEmail ?? null,
      lastDriveSyncAt: input.driveSyncConfig?.lastSyncedAt ?? null,
      lastMonitoringSyncAt: null,
      monitoringSnapshot: null,
    },
    agySyncConfig: input.agySyncConfig
      ? {
          ...input.agySyncConfig,
          bridgeUrl: isAllowedLocalBridgeUrl(input.agySyncConfig.bridgeUrl ?? '')
            ? input.agySyncConfig.bridgeUrl
            : DEFAULT_AGY_BRIDGE_URL,
        }
      : {
          bridgeUrl: DEFAULT_AGY_BRIDGE_URL,
          lastSyncedAt: null,
          lastSource: null,
        },
    githubContext: input.githubContext ?? {
      username: '',
      lastSyncedAt: null,
      repos: [],
    },
    advisorConfig: {
      engine: input.advisorConfig?.engine ?? 'gemini_api',
      model: input.advisorConfig?.model ?? 'gemini-4-hydrogen',
      agyModel: input.advisorConfig?.agyModel ?? 'gemini-4-hydrogen-medium',
      rememberApiKeyLocally: input.advisorConfig?.rememberApiKeyLocally ?? false,
      savedApiKey: input.advisorConfig?.savedApiKey ?? '',
    },
    savedOptimizationReports: input.savedOptimizationReports ?? [],
    usageHistory: Array.isArray(input.usageHistory) ? input.usageHistory : [],
    autoSyncEnabled: input.autoSyncEnabled ?? false,
    refillAlertsEnabled: input.refillAlertsEnabled ?? false,
    stateUpdatedAt: input.stateUpdatedAt ?? new Date().toISOString(),
  };
}

export const useDashboardStore = create<DashboardStore>()(
  persist(
    (set, get) => ({
      ...buildFreshState('ai_pro', 15, false),

      selectTier: (tierId, options = {}) => {
        const state = get();
        const now = new Date();
        const nowIso = now.toISOString();
        const preserveUsage = options.preserveUsage ?? true;
        const freshPools = buildInitialPoolsForTier(tierId, now);
        const freshPerks = buildInitialPerks(tierId);
        const spec = PLAN_TIERS[tierId];

        const mergedPools: Record<string, PoolState> = {};
        for (const [id, nextPool] of Object.entries(freshPools)) {
          const prev = state.pools[id];
          if (preserveUsage && prev) {
            mergedPools[id] = {
              ...nextPool,
              primaryRemainingPct: prev.primaryRemainingPct,
              weeklyRemainingPct: prev.weeklyRemainingPct,
              windowStartedAt:
                nextPool.rollingWindowHours > 0 ? prev.windowStartedAt : null,
              weeklyAnchorAt: prev.weeklyAnchorAt,
              used: prev.metering === 'storage_gb' || prev.id === 'topup-credits'
                ? prev.used
                : Math.min(prev.used, nextPool.limit || prev.used),
              limit:
                prev.id === 'topup-credits'
                  ? prev.limit
                  : prev.customLimitOverride ?? nextPool.limit,
              customLimitOverride: prev.customLimitOverride,
              customNotes: prev.customNotes,
              storageBreakdownGb: prev.storageBreakdownGb ?? nextPool.storageBreakdownGb,
              visible: prev.id === 'topup-credits' ? nextPool.visible || prev.limit > 0 : prev.visible,
              lastUpdatedAt: nowIso,
            };
          } else {
            mergedPools[id] = nextPool;
          }
        }

        const prevPerkMap = new Map(state.perks.map((p) => [p.id, p]));
        const mergedPerks = freshPerks.map((p) => {
          const prev = prevPerkMap.get(p.id);
          return prev && preserveUsage
            ? { ...p, completed: prev.completed, lastCompletedMonth: prev.lastCompletedMonth }
            : p;
        });

        // Ensure current month has an unclaimed tranche if tier grants cloud credits & none exists for this month
        const curMonth = getMonthString(now);
        let creditTranches = preserveUsage ? [...state.creditTranches] : [];
        if (spec.cloudMonthlyCreditUsd > 0) {
          const hasCurrentMonth = creditTranches.some(
            (t) => t.grantMonth === curMonth && t.source === 'monthly_grant'
          );
          if (!hasCurrentMonth) {
            creditTranches = [
              ...creditTranches,
              {
                id: `tranche-${curMonth}`,
                grantMonth: curMonth,
                grantedUsd: spec.cloudMonthlyCreditUsd,
                spentUsd: 0,
                expiresAt: buildExpiryIsoForMonth(curMonth),
                claimed: false,
                source: 'monthly_grant',
                note: `${spec.shortName} monthly AI Studio / GCP grant`,
              },
            ];
          }
        }

        set({
          selectedTier: tierId,
          onboarded: options.completeOnboarding ?? state.onboarded,
          isDemoData: false,
          stateUpdatedAt: nowIso,
          billingDayOfMonth: options.billingDayOfMonth ?? state.billingDayOfMonth,
          familySharingEnabled: options.familySharingEnabled ?? state.familySharingEnabled,
          familyMemberCount: options.familyMemberCount ?? state.familyMemberCount,
          pools: mergedPools,
          poolOrder: [...POOL_ORDER_DEFAULT],
          perks: mergedPerks,
          creditTranches,
        });
      },

      loadDemoProfile: (options) => {
        const currentTheme = get().theme;
        const demo = buildDemoUltraState(new Date());
        set({
          ...demo,
          theme: currentTheme,
          valueDisplayMode: options?.apiValueMode ? 'api_value' : get().valueDisplayMode ?? 'usage',
        });
      },

      setTheme: (theme) => set({ theme }),
      toggleTheme: () => set((s) => ({ theme: s.theme === 'dark' ? 'light' : 'dark' })),
      setValueDisplayMode: (mode) => set({ valueDisplayMode: mode }),
      toggleValueDisplayMode: () =>
        set((s) => ({
          valueDisplayMode: s.valueDisplayMode === 'api_value' ? 'usage' : 'api_value',
        })),

      setBillingConfig: (config) =>
        set((s) => ({
          billingDayOfMonth:
            config.billingDayOfMonth !== undefined
              ? Math.min(31, Math.max(1, Math.round(config.billingDayOfMonth)))
              : s.billingDayOfMonth,
          billingCycle: config.billingCycle ?? s.billingCycle,
          customMonthlyPriceUsd:
            config.customMonthlyPriceUsd !== undefined
              ? config.customMonthlyPriceUsd
              : s.customMonthlyPriceUsd,
        })),

      setFamilyConfig: (config) =>
        set((s) => ({
          familySharingEnabled: config.familySharingEnabled ?? s.familySharingEnabled,
          familyMemberCount:
            config.familyMemberCount !== undefined
              ? Math.min(6, Math.max(1, Math.round(config.familyMemberCount)))
              : s.familyMemberCount,
        })),

      updatePoolPercent: (poolId, primaryRemainingPct, weeklyRemainingPct) =>
        set((s) => {
          const pool = s.pools[poolId];
          if (!pool) return s;
          const nowIso = new Date().toISOString();
          const clampedPrimary = Math.min(100, Math.max(0, Math.round(primaryRemainingPct)));
          const clampedWeekly =
            weeklyRemainingPct !== undefined
              ? Math.min(100, Math.max(0, Math.round(weeklyRemainingPct)))
              : Math.min(pool.weeklyRemainingPct, Math.max(clampedPrimary, pool.weeklyRemainingPct));

          const startWindow =
            pool.rollingWindowHours > 0 && clampedPrimary < 100 && !pool.windowStartedAt
              ? nowIso
              : clampedPrimary === 100
                ? null
                : pool.windowStartedAt;

          return {
            isDemoData: false,
            stateUpdatedAt: nowIso,
            pools: {
              ...s.pools,
              [poolId]: {
                ...pool,
                primaryRemainingPct: clampedPrimary,
                weeklyRemainingPct:
                  pool.cadence === 'weekly_only' ? clampedPrimary : clampedWeekly,
                windowStartedAt: startWindow,
                exactPrimaryResetAt: clampedPrimary === 100 ? null : pool.exactPrimaryResetAt,
                verifiedSource: null,
                lastUpdatedAt: nowIso,
              },
            },
          };
        }),

      updatePoolNumeric: (poolId, used, secondaryUsed) =>
        set((s) => {
          const pool = s.pools[poolId];
          if (!pool) return s;
          const nowIso = new Date().toISOString();
          const cleanUsed = Math.max(0, Math.round(used * 100) / 100);
          const nextSecondary =
            secondaryUsed !== undefined
              ? Math.max(0, Math.round(secondaryUsed))
              : pool.secondaryUsed;
          const startWindow =
            pool.cadence === 'rolling_24h' && cleanUsed > 0 && !pool.windowStartedAt
              ? nowIso
              : cleanUsed === 0 && pool.cadence === 'rolling_24h'
                ? null
                : pool.windowStartedAt;

          // Keep storage breakdown proportional when user manually drags storage slider
          let nextBreakdown = pool.storageBreakdownGb;
          if (pool.metering === 'storage_gb' && pool.storageBreakdownGb) {
            const prevSum =
              pool.storageBreakdownGb.drive +
              pool.storageBreakdownGb.photos +
              pool.storageBreakdownGb.gmail;
            if (cleanUsed === 0) {
              nextBreakdown = { drive: 0, photos: 0, gmail: 0 };
            } else if (prevSum > 0) {
              const ratio = cleanUsed / prevSum;
              nextBreakdown = {
                drive: Math.round(pool.storageBreakdownGb.drive * ratio * 10) / 10,
                photos: Math.round(pool.storageBreakdownGb.photos * ratio * 10) / 10,
                gmail: Math.round(pool.storageBreakdownGb.gmail * ratio * 10) / 10,
              };
            } else {
              nextBreakdown = undefined;
            }
          }

          return {
            isDemoData: false,
            stateUpdatedAt: nowIso,
            pools: {
              ...s.pools,
              [poolId]: {
                ...pool,
                used: cleanUsed,
                secondaryUsed: nextSecondary,
                storageBreakdownGb: nextBreakdown,
                windowStartedAt: startWindow,
                verifiedSource: null,
                lastUpdatedAt: nowIso,
              },
            },
          };
        }),

      syncPoolRemainingTimer: (poolId, hoursRemaining, minutesRemaining) =>
        set((s) => {
          const pool = s.pools[poolId];
          if (!pool || pool.rollingWindowHours <= 0) return s;
          const totalMins = Math.max(
            1,
            Math.min(
              pool.rollingWindowHours * 60,
              Math.round(hoursRemaining * 60 + minutesRemaining)
            )
          );
          const windowMs = pool.rollingWindowHours * 3600 * 1000;
          const remainingMs = totalMins * 60 * 1000;
          const startedAt = new Date(Date.now() - (windowMs - remainingMs)).toISOString();
          return {
            pools: {
              ...s.pools,
              [poolId]: {
                ...pool,
                windowStartedAt: startedAt,
                lastUpdatedAt: new Date().toISOString(),
              },
            },
          };
        }),

      restorePoolSnapshot: (poolId, snapshot) =>
        set((s) => ({
          pools: {
            ...s.pools,
            [poolId]: snapshot,
          },
        })),

      logQuickAction: (poolId, delta, label) => {
        const state = get();
        const pool = state.pools[poolId];
        if (!pool) return;

        if (pool.metering === 'cloud_vault') {
          state.logCloudSpend(delta, label, 'quick_action');
          return;
        }

        const nowIso = new Date().toISOString();
        let nextPool: PoolState = { ...pool, verifiedSource: null, lastUpdatedAt: nowIso };

        if (pool.metering === 'dual_percent') {
          const nextPrimary = Math.min(100, Math.max(0, pool.primaryRemainingPct - delta));
          // Weekly cap consumes a smaller fraction (~1/4 of a 5h window) unless weekly_only
          const weeklyDelta =
            pool.cadence === 'weekly_only' ? delta : Math.max(1, Math.round(delta * 0.25));
          const nextWeekly = Math.min(100, Math.max(0, pool.weeklyRemainingPct - weeklyDelta));
          nextPool = {
            ...nextPool,
            primaryRemainingPct: nextPrimary,
            weeklyRemainingPct: nextWeekly,
            windowStartedAt:
              pool.rollingWindowHours > 0 && nextPrimary < 100 && !pool.windowStartedAt
                ? nowIso
                : pool.windowStartedAt,
          };
        } else {
          const nextUsed = Math.max(0, roundUsd(pool.used + delta));
          nextPool = {
            ...nextPool,
            used: nextUsed,
            windowStartedAt:
              pool.cadence === 'rolling_24h' && nextUsed > 0 && !pool.windowStartedAt
                ? nowIso
                : pool.windowStartedAt,
          };
        }

        const logEntry: UsageLogEntry = {
          id: makeId('log'),
          timestamp: nowIso,
          poolId,
          poolName: pool.name,
          label,
          delta,
          unit: pool.unit,
          source: 'quick_action',
        };

        set({
          isDemoData: false,
          stateUpdatedAt: nowIso,
          pools: { ...state.pools, [poolId]: nextPool },
          usageLogs: appendLog(state.usageLogs, logEntry),
        });
      },

      startRollingWindow: (poolId) =>
        set((s) => {
          const pool = s.pools[poolId];
          if (!pool || pool.rollingWindowHours <= 0) return s;
          const nowIso = new Date().toISOString();
          return {
            pools: {
              ...s.pools,
              [poolId]: {
                ...pool,
                windowStartedAt: nowIso,
                lastUpdatedAt: nowIso,
              },
            },
          };
        }),

      resetPoolNow: (poolId) =>
        set((s) => {
          const pool = s.pools[poolId];
          if (!pool) return s;
          const nowIso = new Date().toISOString();
          const resetPool: PoolState =
            pool.metering === 'dual_percent'
              ? {
                  ...pool,
                  primaryRemainingPct: 100,
                  weeklyRemainingPct: 100,
                  windowStartedAt: null,
                  weeklyAnchorAt: nowIso,
                  lastResetAt: nowIso,
                  lastUpdatedAt: nowIso,
                }
              : {
                  ...pool,
                  used: 0,
                  secondaryUsed: pool.secondaryLimit !== undefined ? 0 : pool.secondaryUsed,
                  windowStartedAt: null,
                  lastResetAt: nowIso,
                  lastUpdatedAt: nowIso,
                };

          return {
            stateUpdatedAt: nowIso,
            pools: { ...s.pools, [poolId]: resetPool },
            usageLogs: appendLog(s.usageLogs, {
              id: makeId('log'),
              timestamp: nowIso,
              poolId,
              poolName: pool.name,
              label: 'Manual reset to full',
              delta: 0,
              unit: pool.unit,
              source: 'manual',
            }),
          };
        }),

      updatePoolOverrides: (poolId, overrides) =>
        set((s) => {
          const pool = s.pools[poolId];
          if (!pool) return s;
          const nextLimit =
            overrides.limit !== undefined
              ? Math.max(0, overrides.limit)
              : pool.limit;
          return {
            pools: {
              ...s.pools,
              [poolId]: {
                ...pool,
                limit: nextLimit,
                customLimitOverride:
                  overrides.limit !== undefined ? nextLimit : pool.customLimitOverride,
                visible: overrides.visible ?? pool.visible,
                customNotes:
                  overrides.customNotes !== undefined ? overrides.customNotes : pool.customNotes,
                lastUpdatedAt: new Date().toISOString(),
              },
            },
          };
        }),

      resetPoolToTierDefault: (poolId) =>
        set((s) => {
          const fresh = buildInitialPoolsForTier(s.selectedTier, new Date())[poolId];
          if (!fresh) return s;
          return {
            pools: {
              ...s.pools,
              [poolId]: fresh,
            },
          };
        }),

      runAutoResets: (now = new Date()) => {
        const state = get();
        const result = evaluatePoolAutoResets(state.pools, state.billingDayOfMonth, now);
        const curMonth = getMonthString(now);

        // Reset recurring monthly claim perks when a new calendar month begins
        let perksChanged = false;
        const nextPerks = state.perks.map((p) => {
          if (
            p.category === 'monthly_claim' &&
            p.completed &&
            p.lastCompletedMonth &&
            p.lastCompletedMonth !== curMonth
          ) {
            perksChanged = true;
            return { ...p, completed: false };
          }
          return p;
        });

        // Ensure current month has a monthly Cloud Credit tranche when tier grants one
        const spec = PLAN_TIERS[state.selectedTier];
        let tranchesChanged = false;
        let nextTranches = state.creditTranches;
        if (
          spec.cloudMonthlyCreditUsd > 0 &&
          !state.creditTranches.some(
            (t) => t.grantMonth === curMonth && t.source === 'monthly_grant'
          )
        ) {
          tranchesChanged = true;
          nextTranches = [
            ...state.creditTranches,
            {
              id: `tranche-${curMonth}`,
              grantMonth: curMonth,
              grantedUsd: spec.cloudMonthlyCreditUsd,
              spentUsd: 0,
              expiresAt: buildExpiryIsoForMonth(curMonth),
              claimed: false,
              source: 'monthly_grant',
              note: `${spec.shortName} monthly AI Studio / GCP grant (unclaimed)`,
            },
          ];
        }

        if (!result.changed && !perksChanged && !tranchesChanged) return 0;

        const nowIso = now.toISOString();
        let nextLogs = state.usageLogs;
        for (const ev of result.resetEvents) {
          nextLogs = appendLog(nextLogs, {
            id: makeId('auto'),
            timestamp: nowIso,
            poolId: ev.poolId,
            poolName: ev.poolName,
            label: ev.reason,
            delta: 0,
            unit: '',
            source: 'auto_reset',
          });
        }

        set({
          pools: result.pools,
          perks: nextPerks,
          creditTranches: nextTranches,
          usageLogs: nextLogs,
        });
        return result.resetEvents.length;
      },

      claimMonthlyCloudCredit: (trancheId) =>
        set((s) => {
          const now = new Date();
          const curMonth = getMonthString(now);
          const spec = PLAN_TIERS[s.selectedTier];
          let updatedTranches: CreditTranche[];

          const updateNoteAfterClaim = (note?: string) =>
            note && /ready to claim|unclaimed/i.test(note)
              ? `${spec.shortName} monthly grant (claimed in AI Studio)`
              : note;

          if (trancheId) {
            updatedTranches = s.creditTranches.map((t) =>
              t.id === trancheId
                ? { ...t, claimed: true, note: updateNoteAfterClaim(t.note) }
                : t
            );
          } else {
            const existingUnclaimed = s.creditTranches.find(
              (t) => t.grantMonth === curMonth && !t.claimed
            );
            if (existingUnclaimed) {
              updatedTranches = s.creditTranches.map((t) =>
                t.id === existingUnclaimed.id
                  ? { ...t, claimed: true, note: updateNoteAfterClaim(t.note) }
                  : t
              );
            } else {
              const grantUsd = spec.cloudMonthlyCreditUsd || 10;
              updatedTranches = [
                ...s.creditTranches,
                createMonthlyTranche(
                  curMonth,
                  grantUsd,
                  'monthly_grant',
                  `${spec.shortName} monthly AI Studio / GCP grant`,
                  true
                ),
              ];
            }
          }

          const updatedPerks = s.perks.map((p) =>
            p.id === 'perk-claim-cloud'
              ? { ...p, completed: true, lastCompletedMonth: curMonth }
              : p
          );

          return {
            stateUpdatedAt: now.toISOString(),
            creditTranches: updatedTranches,
            perks: updatedPerks,
            usageLogs: appendLog(s.usageLogs, {
              id: makeId('claim'),
              timestamp: now.toISOString(),
              poolId: 'cloud-credits',
              poolName: 'Cloud / AI Studio Credits',
              label: `Claimed ${curMonth} credit grant`,
              delta: -spec.cloudMonthlyCreditUsd,
              unit: 'USD',
              source: 'manual',
            }),
          };
        }),

      addManualTranche: ({ grantMonth, grantedUsd, source = 'manual', note, claimed = true }) =>
        set((s) => ({
          creditTranches: [
            ...s.creditTranches,
            createMonthlyTranche(grantMonth, grantedUsd, source, note, claimed),
          ],
        })),

      logCloudSpend: (spendUsd, label, source = 'manual') => {
        const state = get();
        const now = new Date();
        const result = applySpendFifo(state.creditTranches, spendUsd, now);
        const nowIso = now.toISOString();
        const curMonth = getMonthString(now);
        const nextPerks =
          source === 'csv_import'
            ? state.perks.map((p) =>
                p.id === 'perk-claim-cloud'
                  ? {
                      ...p,
                      completed: true,
                      lastCompletedMonth: curMonth,
                      verifiedVia: 'billing_csv' as const,
                      verifiedAt: nowIso,
                    }
                  : p
              )
            : state.perks;

        set({
          stateUpdatedAt: nowIso,
          creditTranches: result.tranches,
          perks: nextPerks,
          pools: {
            ...state.pools,
            'cloud-credits': state.pools['cloud-credits']
              ? {
                  ...state.pools['cloud-credits'],
                  used: roundUsd(state.pools['cloud-credits'].used + spendUsd),
                  lastUpdatedAt: nowIso,
                }
              : state.pools['cloud-credits'],
          },
          usageLogs: appendLog(state.usageLogs, {
            id: makeId('spend'),
            timestamp: nowIso,
            poolId: 'cloud-credits',
            poolName: 'Cloud / AI Studio Credits',
            label,
            delta: roundUsd(spendUsd),
            unit: 'USD',
            source,
          }),
        });

        return {
          appliedFromCreditsUsd: result.appliedFromCreditsUsd,
          outOfPocketUsd: result.outOfPocketUsd,
        };
      },

      deleteTranche: (trancheId) =>
        set((s) => ({
          creditTranches: s.creditTranches.filter((t) => t.id !== trancheId),
        })),

      togglePerk: (perkId) =>
        set((s) => {
          const nowIso = new Date().toISOString();
          const curMonth = getMonthString(new Date());
          return {
            stateUpdatedAt: nowIso,
            perks: s.perks.map((p) => {
              if (p.id !== perkId) return p;
              const nextCompleted = !p.completed;
              return {
                ...p,
                completed: nextCompleted,
                verifiedVia: nextCompleted ? 'self_confirmed' : undefined,
                verifiedAt: nextCompleted ? nowIso : undefined,
                lastCompletedMonth:
                  p.category === 'monthly_claim' && nextCompleted
                    ? curMonth
                    : p.lastCompletedMonth,
              };
            }),
          };
        }),

      markHubChecked: (hubId) =>
        set((s) => ({
          hubLastChecked: {
            ...s.hubLastChecked,
            [hubId]: new Date().toISOString(),
          },
        })),

      setDriveClientId: (clientId) =>
        set((s) => ({
          driveSyncConfig: {
            ...s.driveSyncConfig,
            oauthClientId: clientId,
          },
          googleLiveSync: {
            ...s.googleLiveSync,
            oauthClientId: clientId,
          },
        })),

      updateGoogleLiveSyncConfig: (patch) =>
        set((s) => ({
          driveSyncConfig: {
            ...s.driveSyncConfig,
            oauthClientId: patch.oauthClientId ?? s.driveSyncConfig.oauthClientId,
            connectedEmail:
              patch.connectedEmail !== undefined
                ? patch.connectedEmail
                : s.driveSyncConfig.connectedEmail,
          },
          googleLiveSync: {
            ...s.googleLiveSync,
            oauthClientId: patch.oauthClientId ?? s.googleLiveSync.oauthClientId,
            gcpProjectId: patch.gcpProjectId ?? s.googleLiveSync.gcpProjectId,
            connectedEmail:
              patch.connectedEmail !== undefined
                ? patch.connectedEmail
                : s.googleLiveSync.connectedEmail,
          },
        })),

      applyDriveQuotaSync: (quota) =>
        set((s) => {
          const nowIso = new Date().toISOString();
          const prevStorage = s.pools['google-one-storage'];
          if (!prevStorage) return s;

          return {
            isDemoData: false,
            stateUpdatedAt: nowIso,
            pools: {
              ...s.pools,
              'google-one-storage': {
                ...prevStorage,
                used: quota.usedGb,
                limit: quota.limitGb > 0 ? quota.limitGb : prevStorage.limit,
                storageBreakdownGb: {
                  drive: quota.driveGb,
                  gmail: Math.round(quota.otherGb * 0.25 * 100) / 100,
                  photos: Math.round(quota.otherGb * 0.75 * 100) / 100,
                  trash: quota.trashGb,
                },
                verifiedSource: 'google_oauth',
                lastVerifiedAt: nowIso,
                lastUpdatedAt: nowIso,
              },
            },
            driveSyncConfig: {
              ...s.driveSyncConfig,
              lastSyncedAt: nowIso,
              connectedEmail: quota.email ?? s.driveSyncConfig.connectedEmail,
            },
            googleLiveSync: {
              ...s.googleLiveSync,
              lastDriveSyncAt: nowIso,
              connectedEmail: quota.email ?? s.googleLiveSync.connectedEmail,
            },
            usageLogs: appendLog(s.usageLogs, {
              id: makeId('drive'),
              timestamp: nowIso,
              poolId: 'google-one-storage',
              poolName: 'Google One Cloud Storage',
              label: `Synced Drive quota (${quota.usedGb} GB used)`,
              delta: quota.usedGb,
              unit: 'GB',
              source: 'drive_sync',
            }),
          };
        }),

      applyCloudMonitoringSnapshot: (snapshot) =>
        set((s) => ({
          isDemoData: false,
          stateUpdatedAt: snapshot.syncedAt,
          googleLiveSync: {
            ...s.googleLiveSync,
            gcpProjectId: snapshot.projectId,
            lastMonitoringSyncAt: snapshot.syncedAt,
            monitoringSnapshot: snapshot,
          },
          pools: s.pools['cloud-credits']
            ? {
                ...s.pools,
                'cloud-credits': {
                  ...s.pools['cloud-credits'],
                  verifiedSource: 'google_oauth',
                  lastVerifiedAt: snapshot.syncedAt,
                  lastUpdatedAt: snapshot.syncedAt,
                },
              }
            : s.pools,
          usageLogs: appendLog(s.usageLogs, {
            id: makeId('mon'),
            timestamp: snapshot.syncedAt,
            poolId: 'cloud-credits',
            poolName: 'Cloud / AI Studio Credits',
            label: `Synced Cloud Monitoring (${snapshot.geminiApiRequests24h} Gemini API reqs/24h)`,
            delta: snapshot.geminiApiRequests24h,
            unit: 'reqs',
            source: 'manual',
          }),
        })),

      updateAgyBridgeUrl: (bridgeUrl) => {
        // Only loopback bridge URLs are ever stored (and therefore ever fetched)
        const trimmed = bridgeUrl.trim();
        if (trimmed && !isAllowedLocalBridgeUrl(trimmed)) return;
        set((s) => ({
          agySyncConfig: {
            ...(s.agySyncConfig ?? {
              bridgeUrl: DEFAULT_AGY_BRIDGE_URL,
              lastSyncedAt: null,
              lastSource: null,
            }),
            bridgeUrl: trimmed || DEFAULT_AGY_BRIDGE_URL,
          },
        }));
      },

      applyAgyUsageSync: (snapshot, source) =>
        set((s) => {
          const nowIso = snapshot.syncedAt || new Date().toISOString();
          const nextPools = { ...s.pools };
          const freshFallback = buildInitialPoolsForTier(s.selectedTier, new Date(nowIso));

          for (const grp of snapshot.groups) {
            const existing = nextPools[grp.poolId] ?? freshFallback[grp.poolId];
            if (!existing) continue;

            const primaryResetMs = grp.fiveHourResetAt ? Date.parse(grp.fiveHourResetAt) : NaN;
            const derivedStartIso =
              !Number.isNaN(primaryResetMs) && existing.rollingWindowHours > 0
                ? new Date(primaryResetMs - existing.rollingWindowHours * 3600 * 1000).toISOString()
                : null;

            const weeklyResetMs = grp.weeklyResetAt ? Date.parse(grp.weeklyResetAt) : NaN;
            const derivedWeeklyAnchorIso = !Number.isNaN(weeklyResetMs)
              ? new Date(weeklyResetMs - 7 * 24 * 3600 * 1000).toISOString()
              : existing.weeklyAnchorAt;

            nextPools[grp.poolId] = {
              ...existing,
              primaryRemainingPct:
                existing.cadence === 'weekly_only'
                  ? grp.weeklyRemainingPct
                  : grp.fiveHourRemainingPct,
              weeklyRemainingPct: grp.weeklyRemainingPct,
              windowStartedAt: derivedStartIso,
              weeklyAnchorAt: derivedWeeklyAnchorIso,
              exactPrimaryResetAt: grp.fiveHourResetAt,
              exactWeeklyResetAt: grp.weeklyResetAt,
              includedModels:
                grp.models.length > 0 ? grp.models : existing.includedModels,
              verifiedSource: source,
              lastVerifiedAt: nowIso,
              lastUpdatedAt: nowIso,
              visible: true,
            };
          }

          const nextOrder = s.poolOrder.includes('antigravity-partner')
            ? s.poolOrder
            : [...POOL_ORDER_DEFAULT];

          return {
            isDemoData: false,
            stateUpdatedAt: nowIso,
            pools: nextPools,
            poolOrder: nextOrder,
            agySyncConfig: {
              bridgeUrl: s.agySyncConfig?.bridgeUrl || DEFAULT_AGY_BRIDGE_URL,
              lastSyncedAt: nowIso,
              lastSource: source,
            },
            usageHistory: appendSnapshotThrottled(
              s.usageHistory,
              buildSnapshotPoint({ ...s, pools: nextPools }, new Date(nowIso)),
              5
            ),
            usageLogs: appendLog(s.usageLogs, {
              id: makeId('agy'),
              timestamp: nowIso,
              poolId: 'antigravity',
              poolName: 'Antigravity (CLI Sync)',
              label: snapshot.rawSummary,
              delta: 0,
              unit: '%',
              source: 'agy_sync',
            }),
          };
        }),

      applyScreenshotSync: (result) =>
        set((s) => {
          const nowMs = Date.parse(result.syncedAt) || Date.now();
          const nowIso = new Date(nowMs).toISOString();
          const nextPools = { ...s.pools };
          const freshFallback = buildInitialPoolsForTier(s.selectedTier, new Date(nowMs));

          for (const upd of result.updates) {
            const existing = nextPools[upd.poolId] ?? freshFallback[upd.poolId];
            if (!existing) continue;

            if (existing.metering === 'dual_percent') {
              const primary = upd.primaryRemainingPct ?? existing.primaryRemainingPct;
              const weekly = upd.weeklyRemainingPct ?? existing.weeklyRemainingPct;
              const exactPrimary =
                upd.primaryResetMinutes !== undefined && upd.primaryResetMinutes > 0
                  ? new Date(nowMs + upd.primaryResetMinutes * 60_000).toISOString()
                  : existing.exactPrimaryResetAt ?? null;
              const exactWeekly =
                upd.weeklyResetHours !== undefined && upd.weeklyResetHours > 0
                  ? new Date(nowMs + upd.weeklyResetHours * 3600_000).toISOString()
                  : existing.exactWeeklyResetAt ?? null;
              const derivedStart =
                exactPrimary && existing.rollingWindowHours > 0
                  ? new Date(
                      Date.parse(exactPrimary) - existing.rollingWindowHours * 3600_000
                    ).toISOString()
                  : existing.windowStartedAt;

              nextPools[upd.poolId] = {
                ...existing,
                primaryRemainingPct: primary,
                weeklyRemainingPct: weekly,
                windowStartedAt: primary === 100 && !exactPrimary ? null : derivedStart,
                exactPrimaryResetAt: exactPrimary,
                exactWeeklyResetAt: exactWeekly,
                verifiedSource: 'screenshot_ocr',
                lastVerifiedAt: nowIso,
                lastUpdatedAt: nowIso,
                visible: true,
              };
            } else if (upd.used !== undefined) {
              nextPools[upd.poolId] = {
                ...existing,
                used: upd.used,
                limit: upd.limit && upd.limit > 0 ? upd.limit : existing.limit,
                verifiedSource: 'screenshot_ocr',
                lastVerifiedAt: nowIso,
                lastUpdatedAt: nowIso,
                visible: true,
              };
            }
          }

          return {
            isDemoData: false,
            stateUpdatedAt: nowIso,
            pools: nextPools,
            agySyncConfig: {
              bridgeUrl: s.agySyncConfig?.bridgeUrl || DEFAULT_AGY_BRIDGE_URL,
              lastSyncedAt: nowIso,
              lastSource: 'screenshot_ocr',
            },
            usageHistory: appendSnapshotThrottled(
              s.usageHistory,
              buildSnapshotPoint({ ...s, pools: nextPools }, new Date(nowIso)),
              5
            ),
            usageLogs: appendLog(s.usageLogs, {
              id: makeId('ocr'),
              timestamp: nowIso,
              poolId: result.updates[0]?.poolId ?? 'antigravity',
              poolName: result.detectedScreen,
              label: result.summary,
              delta: 0,
              unit: '',
              source: 'screenshot_sync',
            }),
          };
        }),

      setCloudSyncTimestamp: (syncedAt) =>
        set((s) => ({
          googleLiveSync: {
            ...s.googleLiveSync,
            lastCloudSyncAt: syncedAt,
          },
        })),

      applyCloudSyncedState: (remote, syncedAt) =>
        set((s) => {
          const normalized = normalizeDashboardState(remote);
          return {
            ...normalized,
            theme: s.theme,
            onboarded: true,
            isDemoData: false,
            // Preserve local OAuth/Advisor credentials & preferences safely
            googleLiveSync: {
              ...normalized.googleLiveSync,
              oauthClientId: normalized.googleLiveSync.oauthClientId || s.googleLiveSync.oauthClientId,
              gcpProjectId: normalized.googleLiveSync.gcpProjectId || s.googleLiveSync.gcpProjectId,
              connectedEmail: s.googleLiveSync.connectedEmail ?? normalized.googleLiveSync.connectedEmail,
              lastCloudSyncAt: syncedAt,
            },
            advisorConfig: {
              ...normalized.advisorConfig,
              rememberApiKeyLocally: s.advisorConfig.rememberApiKeyLocally,
              savedApiKey: s.advisorConfig.savedApiKey,
            },
            stateUpdatedAt: syncedAt,
          };
        }),

      setAutoSyncEnabled: (enabled) => set({ autoSyncEnabled: enabled }),
      setRefillAlertsEnabled: (enabled) => set({ refillAlertsEnabled: enabled }),

      recordUsageSnapshot: (now = new Date()) =>
        set((s) => ({
          usageHistory: appendSnapshotThrottled(s.usageHistory, buildSnapshotPoint(s, now)),
        })),

      applyExtensionTelemetrySync: (payload) => {
        const state = get();
        let appliedCount = 0;
        const freshPools = buildInitialPoolsForTier(state.selectedTier, new Date());
        const nextPools = { ...state.pools };
        const nextOrder = Array.isArray(state.poolOrder) ? [...state.poolOrder] : [...POOL_ORDER_DEFAULT];
        const nextExt: ExternalSubscriptionConfig = {
          claudeEnabled: Boolean(state.externalSubscriptions?.claudeEnabled),
          claudeTier: state.externalSubscriptions?.claudeTier ?? 'pro',
          codexEnabled: Boolean(state.externalSubscriptions?.codexEnabled),
          codexTier: state.externalSubscriptions?.codexTier ?? 'plus',
        };
        let nextLogs = state.usageLogs;
        let nextApiBillingMode = state.apiBillingMode;
        let nextPrepayBalanceUsd = state.prepayBalanceUsd;
        const nextPoolFlags = { ...(state.poolFlags ?? {}) };
        const nextClearedFlags = { ...(state.clearedPoolFlags ?? {}) };
        let nextTranches = [...state.creditTranches];
        const nowIso = new Date().toISOString();
        const curMonth = getMonthString(new Date(nowIso));

        for (const obs of payload.observations) {
          if (
            (obs.poolId === 'claude-code' || obs.poolId === 'openai-codex') &&
            !nextPools[obs.poolId] &&
            freshPools[obs.poolId]
          ) {
            nextPools[obs.poolId] = freshPools[obs.poolId];
            if (!nextOrder.includes(obs.poolId)) {
              const partnerIdx = nextOrder.indexOf('antigravity-partner');
              if (partnerIdx >= 0) nextOrder.splice(partnerIdx + 1, 0, obs.poolId);
              else nextOrder.push(obs.poolId);
            }
          }
          const existing = nextPools[obs.poolId];
          if (!existing) continue;

          // Freshness guard: never overwrite a newer manual or live edit with a stale cached capture
          const obsMs = Date.parse(obs.capturedAt) || 0;
          const existingVerifiedMs = existing.lastVerifiedAt
            ? Date.parse(existing.lastVerifiedAt)
            : 0;
          if (existingVerifiedMs > obsMs + 1000) continue;

          if (obs.poolId === 'cloud-credits') {
            if (obs.apiBillingMode) nextApiBillingMode = obs.apiBillingMode;
            if (obs.prepayBalanceUsd !== undefined) {
              nextPrepayBalanceUsd = obs.prepayBalanceUsd;
              if (obs.prepayBalanceUsd !== null && obs.prepayBalanceUsd <= 0) {
                nextPoolFlags['cloud-credits'] = {
                  depleted: true,
                  note: `AI Studio Prepay balance ${obs.prepayBalanceUsd < 0 ? '-' : ''}$${Math.abs(obs.prepayBalanceUsd).toFixed(2)} (paused)`,
                  flaggedAt: obs.capturedAt,
                  source: 'extension',
                };
              } else if (obs.prepayBalanceUsd !== null && obs.prepayBalanceUsd > 0) {
                delete nextPoolFlags['cloud-credits'];
                nextClearedFlags['cloud-credits'] = obs.capturedAt;
              }
            }
            if (typeof obs.activePromoUsd === 'number') {
              const grantLimit = obs.limit && obs.limit > 0 ? obs.limit : Math.max(obs.activePromoUsd, existing.limit || 100);
              const spentUsd = Math.max(0, roundUsd(grantLimit - obs.activePromoUsd));
              const curIdx = nextTranches.findIndex(
                (t) => t.grantMonth === curMonth && t.source === 'monthly_grant'
              );
              if (curIdx >= 0) {
                nextTranches[curIdx] = {
                  ...nextTranches[curIdx],
                  grantedUsd: grantLimit,
                  spentUsd,
                  claimed: true,
                };
              } else {
                nextTranches.push({
                  ...createMonthlyTranche(curMonth, grantLimit, 'monthly_grant', 'Verified via Extension', true),
                  spentUsd,
                });
              }
            }
            nextPools['cloud-credits'] = {
              ...existing,
              verifiedSource: 'extension_live',
              lastVerifiedAt: obs.capturedAt,
              lastUpdatedAt: obs.capturedAt,
            };
            appliedCount++;
          } else if (
            existing.metering === 'dual_percent' &&
            (typeof obs.primaryRemainingPct === 'number' || typeof obs.weeklyRemainingPct === 'number')
          ) {
            if (obs.poolId === 'claude-code') nextExt.claudeEnabled = true;
            if (obs.poolId === 'openai-codex') nextExt.codexEnabled = true;
            nextPools[obs.poolId] = {
              ...existing,
              primaryRemainingPct:
                typeof obs.primaryRemainingPct === 'number'
                  ? obs.primaryRemainingPct
                  : existing.primaryRemainingPct,
              weeklyRemainingPct:
                typeof obs.weeklyRemainingPct === 'number'
                  ? obs.weeklyRemainingPct
                  : existing.weeklyRemainingPct,
              exactPrimaryResetAt: obs.exactPrimaryResetAt ?? existing.exactPrimaryResetAt,
              exactWeeklyResetAt: obs.exactWeeklyResetAt ?? existing.exactWeeklyResetAt,
              freshnessState: 'live',
              verifiedSource: 'extension_live',
              lastVerifiedAt: obs.capturedAt,
              lastUpdatedAt: obs.capturedAt,
              visible: true,
            };
            appliedCount++;
          } else if (existing.metering !== 'dual_percent') {
            const nextLimit = obs.limit && obs.limit > 0 ? obs.limit : existing.limit;
            const nextUsed =
              typeof obs.used === 'number'
                ? obs.used
                : typeof obs.remaining === 'number'
                  ? Math.max(0, nextLimit - obs.remaining)
                  : existing.used;

            if (nextUsed !== existing.used || nextLimit !== existing.limit || existing.verifiedSource !== 'extension_live') {
              nextPools[obs.poolId] = {
                ...existing,
                used: nextUsed,
                limit: nextLimit,
                secondaryUsed:
                  typeof obs.secondaryUsed === 'number'
                    ? obs.secondaryUsed
                    : existing.secondaryUsed,
                verifiedSource: 'extension_live',
                lastVerifiedAt: obs.capturedAt,
                lastUpdatedAt: obs.capturedAt,
                visible: true,
              };
              appliedCount++;
            }
          }

          if (appliedCount > 0) {
            nextLogs = appendLog(nextLogs, {
              id: makeId('ext'),
              timestamp: obs.capturedAt,
              poolId: obs.poolId,
              poolName: existing.name,
              label: `[Extension] ${obs.summary}`,
              delta: 0,
              unit: existing.unit,
              source: 'extension_sync',
            });
          }
        }

        if (appliedCount > 0) {
          const updatedState = {
            ...state,
            pools: nextPools,
            creditTranches: nextTranches,
          };
          set({
            isDemoData: false,
            pools: nextPools,
            poolOrder: nextOrder,
            externalSubscriptions: nextExt,
            creditTranches: nextTranches,
            poolFlags: nextPoolFlags,
            clearedPoolFlags: nextClearedFlags,
            apiBillingMode: nextApiBillingMode,
            prepayBalanceUsd: nextPrepayBalanceUsd,
            usageLogs: nextLogs,
            extensionLastSyncedAt: nowIso,
            stateUpdatedAt: nowIso,
            usageHistory: appendSnapshotThrottled(
              state.usageHistory,
              buildSnapshotPoint(updatedState, new Date(nowIso)),
              5
            ),
          });
        }
        return appliedCount;
      },

      applyBridgeTelemetryMerge: (remote) => {
        const state = get();
        let updates = 0;
        const nextFlags: Record<string, PoolDepletionFlag> = { ...(state.poolFlags ?? {}) };
        if (remote.poolFlags) {
          for (const [poolId, flag] of Object.entries(remote.poolFlags)) {
            if (!flag || isFlagClearedLocally(flag, state.clearedPoolFlags?.[poolId])) continue;
            const existing = nextFlags[poolId];
            if (!existing || Date.parse(flag.flaggedAt) > Date.parse(existing.flaggedAt)) {
              nextFlags[poolId] = flag;
              updates++;
            }
          }
        }

        const nextPools = { ...state.pools };
        if (remote.pools) {
          for (const [poolId, rPool] of Object.entries(remote.pools)) {
            const local = nextPools[poolId];
            if (!local || !rPool.lastUpdatedAt) continue;
            const remoteMs = Date.parse(rPool.lastUpdatedAt) || 0;
            const localMs = Date.parse(local.lastUpdatedAt) || 0;
            if (remoteMs > localMs + 1500) {
              nextPools[poolId] = {
                ...local,
                ...(typeof rPool.primaryRemainingPct === 'number'
                  ? { primaryRemainingPct: Math.min(100, Math.max(0, Math.round(rPool.primaryRemainingPct))) }
                  : {}),
                ...(typeof rPool.weeklyRemainingPct === 'number'
                  ? { weeklyRemainingPct: Math.min(100, Math.max(0, Math.round(rPool.weeklyRemainingPct))) }
                  : {}),
                ...(typeof rPool.used === 'number' ? { used: Math.max(0, rPool.used) } : {}),
                verifiedSource: 'mcp_bridge',
                // Keep the bridge's original sample time so echoing it back never looks fresher than it is
                lastVerifiedAt: rPool.lastVerifiedAt ?? rPool.lastUpdatedAt,
                lastUpdatedAt: rPool.lastUpdatedAt,
              };
              updates++;
            }
          }
        }

        let nextLogs = state.usageLogs;
        const existingLogIds = new Set(nextLogs.map((l) => l.id));
        for (const entry of remote.agentLogs ?? []) {
          if (!entry.id || existingLogIds.has(entry.id)) continue;
          const pool = nextPools[entry.poolId];
          nextLogs = appendLog(nextLogs, {
            id: entry.id,
            timestamp: entry.timestamp,
            poolId: entry.poolId,
            poolName: pool?.name ?? entry.poolId,
            label: `[MCP] ${entry.label}`,
            delta: entry.delta ?? 0,
            unit: pool?.unit ?? '',
            source: 'mcp_agent',
          });
          existingLogIds.add(entry.id);
          updates++;
        }

        if (updates > 0) {
          set({
            pools: nextPools,
            poolFlags: nextFlags,
            usageLogs: nextLogs,
            stateUpdatedAt: new Date().toISOString(),
          });
        }
        return updates;
      },

      applyGeminiSelfAuditProposals: (proposals) => {
        if (!Array.isArray(proposals) || proposals.length === 0) return 0;
        const now = new Date();
        const nowIso = now.toISOString();
        const curMonth = getMonthString(now);
        let applied = 0;

        // Apply plan tier first if present so pool defaults align before applying specific overrides
        for (const prop of proposals) {
          if (prop.patch.kind === 'plan_tier') {
            get().selectTier(prop.patch.tierId, { preserveUsage: true, completeOnboarding: true });
            applied++;
          }
        }

        set((s) => {
          let billingDayOfMonth = s.billingDayOfMonth;
          let customMonthlyPriceUsd = s.customMonthlyPriceUsd;
          let creditTranches = [...s.creditTranches];
          let perks = [...s.perks];
          const pools = { ...s.pools };
          const appliedLabels: string[] = [];

          for (const prop of proposals) {
            const patch = prop.patch;
            if (patch.kind === 'plan_tier') {
              appliedLabels.push(`Tier -> ${PLAN_TIERS[patch.tierId].shortName}`);
              continue;
            }
            if (patch.kind === 'billing_day') {
              billingDayOfMonth = Math.min(31, Math.max(1, Math.round(patch.billingDayOfMonth)));
              appliedLabels.push(`Billing day ${billingDayOfMonth}`);
              applied++;
              continue;
            }
            if (patch.kind === 'monthly_price') {
              customMonthlyPriceUsd = Math.max(0, roundUsd(patch.customMonthlyPriceUsd));
              appliedLabels.push(`Price $${customMonthlyPriceUsd}/mo`);
              applied++;
              continue;
            }
            if (patch.kind === 'cloud_credit_claim') {
              const idx = creditTranches.findIndex(
                (t) => t.grantMonth === patch.grantMonth && t.source === 'monthly_grant'
              );
              if (idx >= 0) {
                creditTranches[idx] = {
                  ...creditTranches[idx],
                  grantedUsd: patch.grantedUsd,
                  claimed: patch.claimed,
                  note: `${patch.claimed ? 'Claimed' : 'Unclaimed'} (verified via My Gemini)`,
                };
              } else {
                creditTranches.push(
                  createMonthlyTranche(
                    patch.grantMonth,
                    patch.grantedUsd,
                    'monthly_grant',
                    `${patch.claimed ? 'Claimed' : 'Unclaimed'} (verified via My Gemini)`,
                    patch.claimed
                  )
                );
              }
              if (patch.grantMonth === curMonth && patch.claimed) {
                perks = perks.map((p) =>
                  p.id === 'perk-claim-cloud'
                    ? {
                        ...p,
                        completed: true,
                        lastCompletedMonth: curMonth,
                        verifiedVia: 'gemini_audit',
                        verifiedAt: nowIso,
                      }
                    : p
                );
              }
              appliedLabels.push(`Credit ${patch.grantMonth} (${patch.claimed ? 'claimed' : 'unclaimed'})`);
              applied++;
              continue;
            }
            if (patch.kind === 'perk_status') {
              perks = perks.map((p) =>
                p.id === patch.perkId
                  ? {
                      ...p,
                      completed: patch.active,
                      verifiedVia: patch.active ? 'gemini_audit' : undefined,
                      verifiedAt: patch.active ? nowIso : undefined,
                      lastCompletedMonth:
                        p.category === 'monthly_claim' && patch.active ? curMonth : p.lastCompletedMonth,
                    }
                  : p
              );
              appliedLabels.push(`${prop.fieldLabel}: ${patch.active ? 'active' : 'inactive'}`);
              applied++;
              continue;
            }
            if (patch.kind === 'pool_percent') {
              const existing = pools[patch.poolId];
              if (!existing) continue;
              pools[patch.poolId] = {
                ...existing,
                primaryRemainingPct: Math.min(100, Math.max(0, Math.round(patch.primaryRemainingPct))),
                weeklyRemainingPct:
                  patch.weeklyRemainingPct !== undefined
                    ? Math.min(100, Math.max(0, Math.round(patch.weeklyRemainingPct)))
                    : existing.weeklyRemainingPct,
                verifiedSource: 'gemini_self_audit',
                lastVerifiedAt: nowIso,
                lastUpdatedAt: nowIso,
              };
              appliedLabels.push(`${existing.shortName} ${patch.primaryRemainingPct}%`);
              applied++;
              continue;
            }
            if (patch.kind === 'pool_numeric') {
              const existing = pools[patch.poolId];
              if (!existing) continue;
              const nextLimit = patch.limit && patch.limit > 0 ? patch.limit : existing.limit;
              const nextUsed =
                patch.used !== undefined
                  ? Math.max(0, patch.used)
                  : patch.remaining !== undefined
                    ? Math.max(0, nextLimit - patch.remaining)
                    : existing.used;
              pools[patch.poolId] = {
                ...existing,
                used: nextUsed,
                limit: nextLimit,
                verifiedSource: 'gemini_self_audit',
                lastVerifiedAt: nowIso,
                lastUpdatedAt: nowIso,
                visible: true,
              };
              appliedLabels.push(`${existing.shortName} updated`);
              applied++;
            }
          }

          const nextState = {
            ...s,
            isDemoData: false,
            billingDayOfMonth,
            customMonthlyPriceUsd,
            creditTranches,
            perks,
            pools,
          };

          return {
            isDemoData: false,
            stateUpdatedAt: nowIso,
            billingDayOfMonth,
            customMonthlyPriceUsd,
            creditTranches,
            perks,
            pools,
            usageHistory: appendSnapshotThrottled(
              s.usageHistory,
              buildSnapshotPoint(nextState, now),
              5
            ),
            usageLogs: appendLog(s.usageLogs, {
              id: makeId('audit'),
              timestamp: nowIso,
              poolId: 'gemini-app',
              poolName: 'Ask My Gemini Audit',
              label: appliedLabels.slice(0, 4).join(' · ') || 'Applied verified account updates',
              delta: 0,
              unit: '',
              source: 'gemini_audit',
            }),
          };
        });

        return applied;
      },

      setPoolDepletionFlag: (poolId, flag) =>
        set((s) => {
          const nowIso = new Date().toISOString();
          const next = { ...(s.poolFlags ?? {}) };
          // Tombstone clears so the next bridge pull can't resurrect an older remote flag
          const cleared = { ...(s.clearedPoolFlags ?? {}) };
          if (!flag) {
            delete next[poolId];
            cleared[poolId] = nowIso;
          } else {
            next[poolId] = flag;
            delete cleared[poolId];
          }
          return {
            poolFlags: next,
            clearedPoolFlags: cleared,
            stateUpdatedAt: nowIso,
          };
        }),

      setApiBillingDiagnostic: (patch) =>
        set((s) => ({
          apiBillingMode: patch.apiBillingMode ?? s.apiBillingMode ?? 'unknown',
          prepayBalanceUsd:
            patch.prepayBalanceUsd !== undefined
              ? patch.prepayBalanceUsd === null
                ? null
                : Math.round(patch.prepayBalanceUsd * 100) / 100
              : (s.prepayBalanceUsd ?? null),
          stateUpdatedAt: new Date().toISOString(),
        })),

      dismissPlanNotice: (noticeId) =>
        set((s) => {
          const cur = s.dismissedNoticeIds ?? [];
          if (cur.includes(noticeId)) return s;
          return {
            dismissedNoticeIds: [...cur, noticeId],
            stateUpdatedAt: new Date().toISOString(),
          };
        }),

      restorePlanNotices: () =>
        set({
          dismissedNoticeIds: [],
          stateUpdatedAt: new Date().toISOString(),
        }),

      setFamilySeatTracker: (patch) =>
        set((s) => {
          const current = s.familySeats ?? {
            totalSeats: 6,
            filledSeats: Math.min(6, Math.max(1, s.familyMemberCount || 1)),
            youtubeSeatsFilled: Math.min(6, Math.max(1, s.familyMemberCount || 1)),
          };
          const totalSeats = Math.min(6, Math.max(2, Math.round(patch.totalSeats ?? current.totalSeats)));
          const filledSeats = Math.min(
            totalSeats,
            Math.max(1, Math.round(patch.filledSeats ?? current.filledSeats))
          );
          const youtubeSeatsFilled = Math.min(
            filledSeats,
            Math.max(0, Math.round(patch.youtubeSeatsFilled ?? current.youtubeSeatsFilled))
          );
          return {
            familySharingEnabled: filledSeats > 1 ? true : s.familySharingEnabled,
            familyMemberCount: filledSeats,
            familySeats: {
              totalSeats,
              filledSeats,
              youtubeSeatsFilled,
            },
            stateUpdatedAt: new Date().toISOString(),
          };
        }),

      toggleRecipeStep: (recipeId, stepId) =>
        set((s) => {
          const currentRecipe = s.recipeProgress?.[recipeId] ?? {};
          return {
            recipeProgress: {
              ...(s.recipeProgress ?? {}),
              [recipeId]: {
                ...currentRecipe,
                [stepId]: !currentRecipe[stepId],
              },
            },
            stateUpdatedAt: new Date().toISOString(),
          };
        }),

      resetRecipeProgress: (recipeId) =>
        set((s) => {
          const next = { ...(s.recipeProgress ?? {}) };
          delete next[recipeId];
          return {
            recipeProgress: next,
            stateUpdatedAt: new Date().toISOString(),
          };
        }),

      setExternalSubscriptions: (patch) =>
        set((s) => {
          const cur: ExternalSubscriptionConfig = s.externalSubscriptions ?? {
            claudeEnabled: false,
            claudeTier: 'pro',
            codexEnabled: false,
            codexTier: 'plus',
          };
          const next: ExternalSubscriptionConfig = { ...cur, ...patch };
          const freshPools = buildInitialPoolsForTier(s.selectedTier, new Date());
          const nextPools = { ...s.pools };
          const nextOrder = Array.isArray(s.poolOrder) ? [...s.poolOrder] : [...POOL_ORDER_DEFAULT];
          const ensureExternalPool = (poolId: 'openai-codex' | 'claude-code') => {
            if (!nextPools[poolId] && freshPools[poolId]) {
              nextPools[poolId] = freshPools[poolId];
            }
            if (!nextOrder.includes(poolId)) {
              const partnerIdx = nextOrder.indexOf('antigravity-partner');
              if (partnerIdx >= 0) {
                nextOrder.splice(partnerIdx + 1, 0, poolId);
              } else {
                nextOrder.push(poolId);
              }
            }
          };
          ensureExternalPool('openai-codex');
          ensureExternalPool('claude-code');

          const codexLabels = {
            plus: 'ChatGPT Plus ($20/mo)',
            pro: 'ChatGPT Pro ($200/mo)',
          };
          const claudeLabels = {
            pro: 'Claude Pro ($20/mo)',
            max_5x: 'Claude Max 5x ($100/mo)',
            max_20x: 'Claude Max 20x ($200/mo)',
          };
          if (nextPools['openai-codex']) {
            nextPools['openai-codex'] = {
              ...nextPools['openai-codex'],
              visible: next.codexEnabled,
              subscriptionLabel: codexLabels[next.codexTier],
            };
          }
          if (nextPools['claude-code']) {
            nextPools['claude-code'] = {
              ...nextPools['claude-code'],
              visible: next.claudeEnabled,
              subscriptionLabel: claudeLabels[next.claudeTier],
            };
          }
          return {
            externalSubscriptions: next,
            pools: nextPools,
            poolOrder: nextOrder,
            stateUpdatedAt: new Date().toISOString(),
          };
        }),

      applyMultiProviderTelemetry: (res) => {
        let updatedCount = 0;
        const nowIso = new Date().toISOString();
        set((s) => {
          const freshPools = buildInitialPoolsForTier(s.selectedTier, new Date(nowIso));
          const nextPools = { ...s.pools };
          const nextOrder = Array.isArray(s.poolOrder) ? [...s.poolOrder] : [...POOL_ORDER_DEFAULT];
          for (const extId of ['openai-codex', 'claude-code'] as const) {
            if (!nextPools[extId] && freshPools[extId]) {
              nextPools[extId] = freshPools[extId];
            }
            if (!nextOrder.includes(extId)) {
              const partnerIdx = nextOrder.indexOf('antigravity-partner');
              if (partnerIdx >= 0) {
                nextOrder.splice(partnerIdx + 1, 0, extId);
              } else {
                nextOrder.push(extId);
              }
            }
          }
          const nextExt: ExternalSubscriptionConfig = {
            claudeEnabled: Boolean(s.externalSubscriptions?.claudeEnabled),
            claudeTier: s.externalSubscriptions?.claudeTier ?? 'pro',
            codexEnabled: Boolean(s.externalSubscriptions?.codexEnabled),
            codexTier: s.externalSubscriptions?.codexTier ?? 'plus',
          };

          if (res.codex?.available && nextPools['openai-codex']) {
            const detectedTier = res.codex.planType === 'pro' ? 'pro' : 'plus';
            nextExt.codexEnabled = true;
            nextExt.codexTier = detectedTier;
            nextPools['openai-codex'] = {
              ...nextPools['openai-codex'],
              visible: true,
              subscriptionLabel:
                res.codex.subscriptionLabel ||
                (detectedTier === 'pro' ? 'ChatGPT Pro ($200/mo)' : 'ChatGPT Plus ($20/mo)'),
              primaryRemainingPct: res.codex.primaryRemainingPct ?? nextPools['openai-codex'].primaryRemainingPct,
              weeklyRemainingPct: res.codex.weeklyRemainingPct ?? nextPools['openai-codex'].weeklyRemainingPct,
              exactPrimaryResetAt: res.codex.exactPrimaryResetAt ?? null,
              exactWeeklyResetAt: res.codex.exactWeeklyResetAt ?? null,
              freshnessState: res.codex.freshnessState ?? 'live',
              verifiedSource: 'codex_local_live',
              lastVerifiedAt: res.codex.observedAt || nowIso,
              lastUpdatedAt: nowIso,
            };
            updatedCount += 1;
          }

          if (res.claude?.available && nextPools['claude-code']) {
            nextExt.claudeEnabled = true;
            nextPools['claude-code'] = {
              ...nextPools['claude-code'],
              visible: true,
              observedApiActivityUsd7d: res.claude.observedApiActivityUsd7d ?? 0,
              recentSessions24h: res.claude.recentSessions24h ?? 0,
              verifiedSource: 'claude_local_activity',
              lastVerifiedAt: res.claude.lastActivityAt || nowIso,
              lastUpdatedAt: nowIso,
            };
            updatedCount += 1;
          }

          if (updatedCount === 0) return s;
          return {
            externalSubscriptions: nextExt,
            pools: nextPools,
            poolOrder: nextOrder,
            isDemoData: false,
            stateUpdatedAt: nowIso,
          };
        });
        return updatedCount;
      },

      setLocalProjectSignals: (projects) =>
        set({
          localProjectSignals: Array.isArray(projects) ? projects.slice(0, 16) : [],
          stateUpdatedAt: new Date().toISOString(),
        }),

      updateProjectDecisionNote: (projectId, decisionId, patch) =>
        set((s) => {
          const key = `${projectId}:${decisionId}`;
          const prev = s.projectDecisionNotes?.[key] ?? { resolved: false, note: '', updatedAt: '' };
          return {
            projectDecisionNotes: {
              ...(s.projectDecisionNotes ?? {}),
              [key]: {
                resolved: patch.resolved !== undefined ? patch.resolved : prev.resolved,
                note: patch.note !== undefined ? patch.note.slice(0, 260) : prev.note,
                updatedAt: new Date().toISOString(),
              },
            },
            stateUpdatedAt: new Date().toISOString(),
          };
        }),

      recordPromptOutcome: (event) =>
        set((s) => {
          const prevOutcomes = Array.isArray(s.promptOutcomes) ? s.promptOutcomes : [];
          const nextOutcomes = [...prevOutcomes, event].slice(-300);
          const policy = {
            ...createDefaultPlaybookPolicy(),
            ...(s.playbookPolicy || {}),
            cooldownUntilByFingerprint: { ...(s.playbookPolicy?.cooldownUntilByFingerprint || {}) },
          };

          const nowMs = Date.now();
          if (event.event === 'snoozed') {
            policy.cooldownUntilByFingerprint[event.fingerprint] = new Date(
              nowMs + 3 * 24 * 3600 * 1000
            ).toISOString();
          } else if (event.event === 'completed') {
            policy.cooldownUntilByFingerprint[event.fingerprint] = new Date(
              nowMs + 7 * 24 * 3600 * 1000
            ).toISOString();
          } else if (event.event === 'dismissed') {
            const days = event.reason === 'bad_timing' ? 3 : 14;
            policy.cooldownUntilByFingerprint[event.fingerprint] = new Date(
              nowMs + days * 24 * 3600 * 1000
            ).toISOString();
          }

          return {
            promptOutcomes: nextOutcomes,
            playbookPolicy: policy,
            stateUpdatedAt: new Date().toISOString(),
          };
        }),

      applyMetaCoachPatch: (proposal) =>
        set((s) => {
          const currentPolicy = {
            ...createDefaultPlaybookPolicy(),
            ...(s.playbookPolicy || {}),
          };
          const nextPolicy = applyBoundedPolicyPatch(currentPolicy, proposal);
          const nextSnapshots = [
            {
              version: currentPolicy.version,
              savedAt: new Date().toISOString(),
              summary: proposal.reason.slice(0, 120),
              policy: currentPolicy,
            },
            ...(s.playbookSnapshots ?? []),
          ].slice(0, 10);

          return {
            playbookPolicy: nextPolicy,
            playbookSnapshots: nextSnapshots,
            stateUpdatedAt: new Date().toISOString(),
          };
        }),

      rollbackPlaybookPolicy: (version) => {
        const curSnaps = get().playbookSnapshots ?? [];
        const match =
          typeof version === 'number'
            ? curSnaps.find((sn) => sn.version === version)
            : curSnaps[0];
        if (!match) return false;
        set({
          playbookPolicy: {
            ...match.policy,
            updatedAt: new Date().toISOString(),
          },
          playbookSnapshots: curSnaps.filter((sn) => sn !== match),
          stateUpdatedAt: new Date().toISOString(),
        });
        return true;
      },

      toggleMuteProject: (projectId) =>
        set((s) => {
          const policy = {
            ...createDefaultPlaybookPolicy(),
            ...(s.playbookPolicy || {}),
          };
          const setMuted = new Set(policy.mutedProjectIds || []);
          if (setMuted.has(projectId)) setMuted.delete(projectId);
          else setMuted.add(projectId);
          return {
            playbookPolicy: {
              ...policy,
              mutedProjectIds: Array.from(setMuted),
              updatedAt: new Date().toISOString(),
            },
            stateUpdatedAt: new Date().toISOString(),
          };
        }),

      recordCouncilSession: (session) =>
        set((s) => ({
          councilSessions: [session, ...(s.councilSessions ?? []).filter((c) => c.id !== session.id)].slice(0, 5),
          stateUpdatedAt: new Date().toISOString(),
        })),

      applyCouncilWorkflowProposal: (sessionId, proposalId) => {
        let summaryMsg: string | null = null;
        set((s) => {
          const sessions = s.councilSessions ?? [];
          const session = sessions.find((c) => c.id === sessionId);
          const proposal: CouncilWorkflowProposal | undefined = session?.proposals.find(
            (p) => p.id === proposalId
          );
          if (!proposal) return s;

          const curWorkflows =
            s.livingWorkflows && s.livingWorkflows.length > 0
              ? s.livingWorkflows
              : createDefaultLivingWorkflows();
          const curRadar =
            s.toolRadar && s.toolRadar.length > 0 ? s.toolRadar : createDefaultToolRadar();

          const applied = applyCouncilProposalToState(curWorkflows, curRadar, proposal, new Date());
          summaryMsg = applied.summary;

          const nextSnapshots = [
            {
              savedAt: new Date().toISOString(),
              summary: proposal.title.slice(0, 120),
              workflows: curWorkflows,
            },
            ...(s.workflowSnapshots ?? []),
          ].slice(0, 10);

          const nextSessions = sessions.map((c) =>
            c.id === sessionId
              ? {
                  ...c,
                  proposals: c.proposals.map((p) =>
                    p.id === proposalId ? { ...p, applied: true } : p
                  ),
                }
              : c
          );

          return {
            livingWorkflows: applied.nextWorkflows,
            workflowSnapshots: nextSnapshots,
            toolRadar: applied.nextRadar,
            councilSessions: nextSessions,
            stateUpdatedAt: new Date().toISOString(),
          };
        });
        return summaryMsg;
      },

      rollbackLivingWorkflows: () => {
        const snaps = get().workflowSnapshots ?? [];
        if (snaps.length === 0) return false;
        const [latest, ...rest] = snaps;
        set({
          livingWorkflows: latest.workflows,
          workflowSnapshots: rest,
          stateUpdatedAt: new Date().toISOString(),
        });
        return true;
      },

      addEmergingTool: (tool) =>
        set((s) => {
          const cur = s.toolRadar && s.toolRadar.length > 0 ? s.toolRadar : createDefaultToolRadar();
          const entry: EmergingToolEntry = {
            ...tool,
            id: makeId('radar'),
            status: 'watching',
            discoveredAt: new Date().toISOString(),
            discoveredBy: 'user',
          };
          return {
            toolRadar: [entry, ...cur].slice(0, 24),
            stateUpdatedAt: new Date().toISOString(),
          };
        }),

      updateEmergingToolStatus: (toolId, status) =>
        set((s) => {
          const cur = s.toolRadar && s.toolRadar.length > 0 ? s.toolRadar : createDefaultToolRadar();
          return {
            toolRadar: cur.map((t) => (t.id === toolId ? { ...t, status } : t)),
            stateUpdatedAt: new Date().toISOString(),
          };
        }),

      saveGitHubContext: (username, repos) =>
        set((s) => {
          // Keep any manually added private projects (negative IDs) when re-syncing GitHub
          const manualRepos = (s.githubContext?.repos ?? []).filter((r) => r.id < 0);
          return {
            githubContext: {
              username,
              lastSyncedAt: new Date().toISOString(),
              repos: [...manualRepos, ...repos],
            },
          };
        }),

      addManualGitHubProject: (repo) =>
        set((s) => ({
          githubContext: {
            username: s.githubContext?.username ?? '',
            lastSyncedAt: s.githubContext?.lastSyncedAt ?? new Date().toISOString(),
            repos: [repo, ...(s.githubContext?.repos ?? [])],
          },
        })),

      toggleGitHubRepoIncluded: (repoId) =>
        set((s) => ({
          githubContext: {
            ...s.githubContext,
            repos: (s.githubContext?.repos ?? []).map((r) =>
              r.id === repoId ? { ...r, includedInContext: !r.includedInContext } : r
            ),
          },
        })),

      removeGitHubRepo: (repoId) =>
        set((s) => ({
          githubContext: {
            ...s.githubContext,
            repos: (s.githubContext?.repos ?? []).filter((r) => r.id !== repoId),
          },
        })),

      updateAdvisorConfig: (patch) =>
        set((s) => ({
          advisorConfig: {
            ...(s.advisorConfig ?? {
              engine: 'gemini_api',
              model: 'gemini-4-hydrogen',
              agyModel: 'gemini-4-hydrogen-medium',
              rememberApiKeyLocally: false,
              savedApiKey: '',
            }),
            ...patch,
          },
        })),

      saveOptimizationReport: (report) =>
        set((s) => ({
          savedOptimizationReports: [
            report,
            ...(s.savedOptimizationReports ?? []).filter((r) => r.id !== report.id),
          ].slice(0, 6),
        })),

      toggleReportActionItem: (reportId, actionId) =>
        set((s) => ({
          savedOptimizationReports: (s.savedOptimizationReports ?? []).map((r) =>
            r.id === reportId
              ? {
                  ...r,
                  weeklyActionPlan: r.weeklyActionPlan.map((item) =>
                    item.id === actionId
                      ? { ...item, completed: !item.completed }
                      : item
                  ),
                }
              : r
          ),
        })),

      deleteOptimizationReport: (reportId) =>
        set((s) => ({
          savedOptimizationReports: (s.savedOptimizationReports ?? []).filter(
            (r) => r.id !== reportId
          ),
        })),

      deleteUsageLog: (logId) =>
        set((s) => ({
          usageLogs: s.usageLogs.filter((l) => l.id !== logId),
        })),

      clearUsageLogs: () => set({ usageLogs: [] }),

      importBackupState: (next) =>
        set({
          ...normalizeDashboardState(next),
          onboarded: true,
        }),

      resetAllData: () => {
        const theme = get().theme;
        const fresh = buildFreshState('ai_pro', 15, false);
        set({ ...fresh, theme });
      },
    }),
    {
      name: 'pooldeck-google-ai-v1',
      version: 9,
      migrate: (persistedState: unknown) =>
        normalizeDashboardState(persistedState as Partial<DashboardState> | undefined),
      merge: (persistedState, currentState) => {
        if (!persistedState || typeof persistedState !== 'object') {
          return currentState;
        }
        return {
          ...currentState,
          ...normalizeDashboardState(persistedState as Partial<DashboardState>),
        };
      },
    }
  )
);
