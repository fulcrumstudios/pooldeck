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
  CreditTranche,
  DashboardState,
  EmergingToolEntry,
  ExternalSubscriptionConfig,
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
import { applyCouncilProposalToState, createDefaultLivingWorkflows, createDefaultToolRadar } from '../utils/adaptiveWorkflows';
import type { ScreenshotSyncResult } from '../utils/aiAdvisor';
import { applySpendFifo, createMonthlyTranche, roundUsd } from '../utils/creditLedger';
import type { ValidatedExtensionTelemetry } from '../utils/extensionBridge';
import type { SelfAuditProposalItem } from '../utils/geminiSelfAudit';
import type { ParsedDriveQuota } from '../utils/importers';
import {
  DEFAULT_AGY_BRIDGE_URL,
  isAllowedLocalBridgeUrl,
  isFlagClearedLocally,
  type LocalBridgeTelemetryState,
  type MultiProviderBridgeResponse,
  type ParsedAgyUsageSnapshot,
} from '../utils/localBridge';
import { applyBoundedPolicyPatch, createDefaultPlaybookPolicy } from '../utils/metaCoach';
import { evaluatePoolAutoResets } from '../utils/resetTimers';
import { appendSnapshotThrottled, buildSnapshotPoint } from '../utils/usageHistory';

const MAX_LOGS = 60;
const makeId = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const clampPct = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
const appendLog = (logs: UsageLogEntry[], entry: UsageLogEntry) => [entry, ...logs].slice(0, MAX_LOGS);

function normalizeDashboardState(raw?: Partial<DashboardState> | null): DashboardState {
  const tier: PlanTierId = raw?.selectedTier && raw.selectedTier in PLAN_TIERS ? raw.selectedTier : 'ai_pro';
  const fresh = buildFreshState(tier, raw?.billingDayOfMonth ?? 15, Boolean(raw?.onboarded));
  if (!raw || typeof raw !== 'object') return fresh;

  const pools: Record<string, PoolState> = { ...fresh.pools };
  for (const [id, p] of Object.entries(raw.pools ?? {})) {
    if (!p || typeof p !== 'object') continue;
    const base = fresh.pools[id];
    pools[id] = base ? { ...base, ...p, id } : (p as PoolState);
  }
  const poolOrder = Array.from(new Set([...(Array.isArray(raw.poolOrder) ? raw.poolOrder : []), ...POOL_ORDER_DEFAULT])).filter((id) => Boolean(pools[id]));
  const rawBridge = raw.agySyncConfig?.bridgeUrl;
  const safeBridgeUrl = isAllowedLocalBridgeUrl(rawBridge) ? rawBridge!.trim().replace(/\/+$/, '') : DEFAULT_AGY_BRIDGE_URL;

  const mergedPerks = fresh.perks.map((fp) => {
    const saved = Array.isArray(raw.perks) ? raw.perks.find((x) => x.id === fp.id) : undefined;
    return saved ? { ...fp, completed: Boolean(saved.completed), lastCompletedMonth: saved.lastCompletedMonth, verifiedVia: saved.verifiedVia, verifiedAt: saved.verifiedAt } : fp;
  });

  const extSubs: ExternalSubscriptionConfig = { ...fresh.externalSubscriptions, ...(raw.externalSubscriptions ?? {}) };
  if (pools['openai-codex']) pools['openai-codex'] = { ...pools['openai-codex'], visible: Boolean(extSubs.codexEnabled || pools['openai-codex'].visible) };
  if (pools['claude-code']) pools['claude-code'] = { ...pools['claude-code'], visible: Boolean(extSubs.claudeEnabled || pools['claude-code'].visible) };

  return {
    ...fresh,
    ...raw,
    schemaVersion: 9,
    selectedTier: tier,
    poolOrder,
    pools,
    perks: mergedPerks,
    creditTranches: Array.isArray(raw.creditTranches) ? raw.creditTranches : fresh.creditTranches,
    usageLogs: Array.isArray(raw.usageLogs) ? raw.usageLogs.slice(0, MAX_LOGS) : [],
    usageHistory: Array.isArray(raw.usageHistory) ? raw.usageHistory.slice(-90) : [],
    poolFlags: raw.poolFlags && typeof raw.poolFlags === 'object' ? raw.poolFlags : {},
    externalSubscriptions: extSubs,
    localProjectSignals: Array.isArray(raw.localProjectSignals) ? raw.localProjectSignals : [],
    projectDecisionNotes: raw.projectDecisionNotes && typeof raw.projectDecisionNotes === 'object' ? raw.projectDecisionNotes : {},
    promptOutcomes: Array.isArray(raw.promptOutcomes) ? raw.promptOutcomes.slice(-300) : [],
    playbookPolicy: { ...createDefaultPlaybookPolicy(), ...(raw.playbookPolicy ?? {}) },
    playbookSnapshots: Array.isArray(raw.playbookSnapshots) ? raw.playbookSnapshots.slice(0, 10) : [],
    livingWorkflows: Array.isArray(raw.livingWorkflows) && raw.livingWorkflows.length > 0 ? raw.livingWorkflows : createDefaultLivingWorkflows(),
    workflowSnapshots: Array.isArray(raw.workflowSnapshots) ? raw.workflowSnapshots.slice(0, 10) : [],
    toolRadar: Array.isArray(raw.toolRadar) && raw.toolRadar.length > 0 ? raw.toolRadar : createDefaultToolRadar(),
    councilSessions: Array.isArray(raw.councilSessions) ? raw.councilSessions.slice(0, 5) : [],
    googleLiveSync: { ...fresh.googleLiveSync, ...(raw.googleLiveSync ?? {}) },
    driveSyncConfig: { ...fresh.driveSyncConfig, ...(raw.driveSyncConfig ?? {}) },
    agySyncConfig: { ...fresh.agySyncConfig, ...(raw.agySyncConfig ?? {}), bridgeUrl: safeBridgeUrl },
    githubContext: { ...fresh.githubContext, ...(raw.githubContext ?? {}) },
    advisorConfig: { ...fresh.advisorConfig, ...(raw.advisorConfig ?? {}) },
    savedOptimizationReports: Array.isArray(raw.savedOptimizationReports) ? raw.savedOptimizationReports.slice(0, 6) : [],
  };
}

export interface DashboardActions {
  selectTier: (tierId: PlanTierId, opts?: { preserveUsage?: boolean; completeOnboarding?: boolean; billingDayOfMonth?: number; familySharingEnabled?: boolean; familyMemberCount?: number }) => void;
  loadDemoProfile: (opts?: { apiValueMode?: boolean }) => void;
  setTheme: (theme: 'dark' | 'light') => void;
  toggleTheme: () => void;
  setValueDisplayMode: (mode: ValueDisplayMode) => void;
  toggleValueDisplayMode: () => void;
  setBillingConfig: (cfg: { billingDayOfMonth?: number; billingCycle?: 'monthly' | 'annual'; customMonthlyPriceUsd?: number | null }) => void;
  setFamilyConfig: (cfg: { familySharingEnabled?: boolean; familyMemberCount?: number }) => void;
  updatePoolPercent: (poolId: string, primaryRemainingPct: number, weeklyRemainingPct?: number) => void;
  updatePoolNumeric: (poolId: string, used: number, secondaryUsed?: number) => void;
  syncPoolRemainingTimer: (poolId: string, hoursRemaining: number, minutesRemaining: number) => void;
  restorePoolSnapshot: (poolId: string, snapshot: PoolState) => void;
  logQuickAction: (poolId: string, delta: number, label: string) => void;
  startRollingWindow: (poolId: string) => void;
  resetPoolNow: (poolId: string) => void;
  updatePoolOverrides: (poolId: string, overrides: { limit?: number; visible?: boolean; customNotes?: string }) => void;
  resetPoolToTierDefault: (poolId: string) => void;
  runAutoResets: (now?: Date) => number;
  claimMonthlyCloudCredit: (trancheId?: string) => void;
  addManualTranche: (input: { grantMonth: string; grantedUsd: number; source?: CreditTranche['source']; note?: string; claimed?: boolean }) => void;
  logCloudSpend: (spendUsd: number, label: string, source?: UsageLogEntry['source']) => { appliedFromCreditsUsd: number; outOfPocketUsd: number };
  deleteTranche: (trancheId: string) => void;
  togglePerk: (perkId: string) => void;
  updateGoogleLiveSyncConfig: (patch: { oauthClientId?: string; gcpProjectId?: string; connectedEmail?: string | null }) => void;
  applyDriveQuotaSync: (quota: ParsedDriveQuota) => void;
  applyCloudMonitoringSnapshot: (snapshot: LiveCloudMonitoringSnapshot) => void;
  updateAgyBridgeUrl: (bridgeUrl: string) => void;
  applyAgyUsageSync: (snapshot: ParsedAgyUsageSnapshot, source: 'agy_cli_live' | 'agy_cli_paste') => void;
  applyScreenshotSync: (result: ScreenshotSyncResult) => void;
  setCloudSyncTimestamp: (syncedAt: string) => void;
  applyCloudSyncedState: (remote: Partial<DashboardState>, syncedAt: string) => void;
  setAutoSyncEnabled: (enabled: boolean) => void;
  recordUsageSnapshot: (now?: Date) => void;
  applyExtensionTelemetrySync: (payload: ValidatedExtensionTelemetry) => number;
  applyBridgeTelemetryMerge: (remote: LocalBridgeTelemetryState) => number;
  applyGeminiSelfAuditProposals: (proposals: SelfAuditProposalItem[]) => number;
  setPoolDepletionFlag: (poolId: string, flag: PoolDepletionFlag | null) => void;
  setApiBillingDiagnostic: (patch: { apiBillingMode?: ApiBillingMode; prepayBalanceUsd?: number | null }) => void;
  setExternalSubscriptions: (patch: Partial<ExternalSubscriptionConfig>) => void;
  applyMultiProviderTelemetry: (res: MultiProviderBridgeResponse) => number;
  setLocalProjectSignals: (projects: ProjectSignalBundle[]) => void;
  updateProjectDecisionNote: (projectId: string, decisionId: string, patch: { resolved?: boolean; note?: string }) => void;
  recordPromptOutcome: (event: PromptOutcomeEvent) => void;
  applyMetaCoachPatch: (proposal: MetaCoachPatchProposal) => void;
  rollbackPlaybookPolicy: (version?: number) => boolean;
  toggleMuteProject: (projectId: string) => void;
  recordCouncilSession: (session: CouncilSessionRecord) => void;
  applyCouncilWorkflowProposal: (sessionId: string, proposalId: string) => string | null;
  rollbackLivingWorkflows: () => boolean;
  addEmergingTool: (tool: Omit<EmergingToolEntry, 'id' | 'status' | 'discoveredAt' | 'discoveredBy'>) => void;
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
  importBackupState: (next: Partial<DashboardState>) => void;
  resetAllData: () => void;
}

export const useDashboardStore = create<DashboardState & DashboardActions>()(
  persist(
    (set, get) => {
      const patchPool = (poolId: string, fn: (pool: PoolState, nowIso: string) => PoolState, extra?: (s: DashboardState, nextPool: PoolState, nowIso: string) => Partial<DashboardState>) =>
        set((s) => {
          const cur = s.pools[poolId];
          if (!cur) return s;
          const nowIso = new Date().toISOString();
          const nextPool = fn(cur, nowIso);
          return {
            stateUpdatedAt: nowIso,
            pools: { ...s.pools, [poolId]: nextPool },
            ...(extra ? extra(s, nextPool, nowIso) : {}),
          };
        });

      return {
        ...buildFreshState('ai_pro', 15, false),

        selectTier: (tierId, opts = {}) =>
          set((s) => {
            const now = new Date();
            const freshPools = buildInitialPoolsForTier(tierId, now);
            const nextPools: Record<string, PoolState> = {};
            for (const [id, fp] of Object.entries(freshPools)) {
              const old = s.pools[id];
              if (opts.preserveUsage && old) {
                nextPools[id] = {
                  ...fp,
                  used: old.used,
                  primaryRemainingPct: old.primaryRemainingPct,
                  weeklyRemainingPct: old.weeklyRemainingPct,
                  windowStartedAt: old.windowStartedAt,
                  weeklyAnchorAt: old.weeklyAnchorAt,
                  exactPrimaryResetAt: old.exactPrimaryResetAt,
                  exactWeeklyResetAt: old.exactWeeklyResetAt,
                  verifiedSource: old.verifiedSource,
                  lastVerifiedAt: old.lastVerifiedAt,
                  visible: id === 'openai-codex' ? s.externalSubscriptions.codexEnabled : id === 'claude-code' ? s.externalSubscriptions.claudeEnabled : fp.visible,
                };
              } else {
                nextPools[id] = fp;
              }
            }
            const curMonth = getMonthString(now);
            const grant = PLAN_TIERS[tierId].cloudMonthlyCreditUsd;
            let creditTranches = opts.preserveUsage ? [...s.creditTranches] : [];
            if (grant > 0 && !creditTranches.some((t) => t.grantMonth === curMonth && t.source === 'monthly_grant')) {
              creditTranches.push({ id: `tranche-${curMonth}`, grantMonth: curMonth, grantedUsd: grant, spentUsd: 0, expiresAt: buildExpiryIsoForMonth(curMonth), claimed: false, source: 'monthly_grant', note: `${PLAN_TIERS[tierId].shortName} monthly grant` });
            }
            return {
              selectedTier: tierId,
              isDemoData: false,
              onboarded: opts.completeOnboarding ?? s.onboarded,
              billingDayOfMonth: opts.billingDayOfMonth ?? s.billingDayOfMonth,
              familySharingEnabled: opts.familySharingEnabled ?? s.familySharingEnabled,
              familyMemberCount: opts.familyMemberCount ?? s.familyMemberCount,
              pools: nextPools,
              perks: buildInitialPerks(tierId),
              creditTranches,
              stateUpdatedAt: now.toISOString(),
            };
          }),

        loadDemoProfile: (opts) => set((s) => ({ ...buildDemoUltraState(new Date()), theme: s.theme, valueDisplayMode: opts?.apiValueMode ? 'api_value' : s.valueDisplayMode })),
        setTheme: (theme) => set({ theme }),
        toggleTheme: () => set((s) => ({ theme: s.theme === 'dark' ? 'light' : 'dark' })),
        setValueDisplayMode: (valueDisplayMode) => set({ valueDisplayMode }),
        toggleValueDisplayMode: () => set((s) => ({ valueDisplayMode: s.valueDisplayMode === 'api_value' ? 'usage' : 'api_value' })),
        setBillingConfig: (cfg) => set((s) => ({ billingDayOfMonth: cfg.billingDayOfMonth ?? s.billingDayOfMonth, billingCycle: cfg.billingCycle ?? s.billingCycle, customMonthlyPriceUsd: cfg.customMonthlyPriceUsd !== undefined ? cfg.customMonthlyPriceUsd : s.customMonthlyPriceUsd, stateUpdatedAt: new Date().toISOString() })),
        setFamilyConfig: (cfg) => set((s) => ({ familySharingEnabled: cfg.familySharingEnabled ?? s.familySharingEnabled, familyMemberCount: cfg.familyMemberCount ?? s.familyMemberCount, stateUpdatedAt: new Date().toISOString() })),

        updatePoolPercent: (poolId, primary, weekly) =>
          patchPool(poolId, (p, nowIso) => ({
            ...p,
            primaryRemainingPct: clampPct(primary),
            weeklyRemainingPct: weekly !== undefined ? clampPct(weekly) : p.weeklyRemainingPct,
            windowStartedAt: primary < 100 && !p.windowStartedAt && p.cadence === 'rolling_5h_weekly' ? nowIso : p.windowStartedAt,
            verifiedSource: null,
            lastUpdatedAt: nowIso,
          })),

        updatePoolNumeric: (poolId, used, secondaryUsed) =>
          patchPool(poolId, (p, nowIso) => {
            const safeUsed = Math.max(0, Math.round(used * 100) / 100);
            let storageBreakdownGb = p.storageBreakdownGb;
            if (p.metering === 'storage_gb' && storageBreakdownGb) {
              const prevSum = storageBreakdownGb.drive + storageBreakdownGb.photos + storageBreakdownGb.gmail;
              const ratio = prevSum > 0 ? safeUsed / prevSum : 0;
              storageBreakdownGb = prevSum > 0
                ? { drive: Math.round(storageBreakdownGb.drive * ratio * 10) / 10, photos: Math.round(storageBreakdownGb.photos * ratio * 10) / 10, gmail: Math.round(storageBreakdownGb.gmail * ratio * 10) / 10 }
                : { drive: Math.round(safeUsed * 0.55 * 10) / 10, photos: Math.round(safeUsed * 0.35 * 10) / 10, gmail: Math.round(safeUsed * 0.1 * 10) / 10 };
            }
            return { ...p, used: safeUsed, secondaryUsed: secondaryUsed !== undefined ? Math.max(0, secondaryUsed) : p.secondaryUsed, storageBreakdownGb, verifiedSource: null, lastUpdatedAt: nowIso };
          }),

        syncPoolRemainingTimer: (poolId, h, m) =>
          patchPool(poolId, (p, nowIso) => {
            const hrs = p.rollingWindowHours ?? 5;
            const remMs = Math.max(0, (h * 60 + m) * 60_000);
            const resetMs = Date.now() + remMs;
            const startedMs = resetMs - hrs * 3600_000;
            return { ...p, windowStartedAt: new Date(startedMs).toISOString(), exactPrimaryResetAt: new Date(resetMs).toISOString(), lastUpdatedAt: nowIso };
          }),

        restorePoolSnapshot: (poolId, snapshot) => set((s) => ({ pools: { ...s.pools, [poolId]: snapshot }, stateUpdatedAt: new Date().toISOString() })),

        logQuickAction: (poolId, delta, label) => {
          const cur = get().pools[poolId];
          if (!cur) return;
          if (cur.metering === 'cloud_vault') {
            get().logCloudSpend(delta, label, 'quick_action');
            return;
          }
          patchPool(
            poolId,
            (p, nowIso) => {
              if (p.metering === 'dual_percent') {
                const nextP = clampPct(p.primaryRemainingPct - delta);
                const nextW = clampPct(p.weeklyRemainingPct - Math.round(delta * 0.35));
                return { ...p, primaryRemainingPct: nextP, weeklyRemainingPct: nextW, windowStartedAt: p.windowStartedAt ?? nowIso, verifiedSource: null, lastUpdatedAt: nowIso };
              }
              return { ...p, used: Math.max(0, Math.round((p.used + delta) * 100) / 100), windowStartedAt: p.id === 'jules' && !p.windowStartedAt ? nowIso : p.windowStartedAt, verifiedSource: null, lastUpdatedAt: nowIso };
            },
            (s, p, nowIso) => ({ usageLogs: appendLog(s.usageLogs, { id: makeId('log'), timestamp: nowIso, poolId, poolName: p.shortName, label, delta, unit: p.unit, source: 'quick_action' }) })
          );
        },

        startRollingWindow: (poolId) => patchPool(poolId, (p, nowIso) => ({ ...p, windowStartedAt: nowIso, lastUpdatedAt: nowIso })),

        resetPoolNow: (poolId) =>
          patchPool(poolId, (p, nowIso) => ({ ...p, used: 0, secondaryUsed: p.secondaryUsed !== undefined ? 0 : undefined, primaryRemainingPct: 100, weeklyRemainingPct: 100, windowStartedAt: null, exactPrimaryResetAt: null, exactWeeklyResetAt: null, lastResetAt: nowIso, lastUpdatedAt: nowIso })),

        updatePoolOverrides: (poolId, ov) =>
          patchPool(poolId, (p, nowIso) => ({ ...p, limit: ov.limit !== undefined ? Math.max(0, ov.limit) : p.limit, customLimitOverride: ov.limit !== undefined ? Math.max(0, ov.limit) : p.customLimitOverride, visible: ov.visible ?? p.visible, customNotes: ov.customNotes !== undefined ? ov.customNotes : p.customNotes, lastUpdatedAt: nowIso })),

        resetPoolToTierDefault: (poolId) => set((s) => { const fresh = buildInitialPoolsForTier(s.selectedTier, new Date())[poolId]; return fresh ? { pools: { ...s.pools, [poolId]: fresh } } : s; }),

        runAutoResets: (now = new Date()) => {
          const s = get();
          const res = evaluatePoolAutoResets(s.pools, s.billingDayOfMonth, now);
          const curMonth = getMonthString(now);
          let perksChanged = false;
          const nextPerks = s.perks.map((p) => {
            if (p.category === 'monthly_claim' && p.completed && p.lastCompletedMonth && p.lastCompletedMonth !== curMonth) {
              perksChanged = true;
              return { ...p, completed: false };
            }
            return p;
          });
          const grant = PLAN_TIERS[s.selectedTier].cloudMonthlyCreditUsd;
          let tranchesChanged = false;
          let nextTranches = s.creditTranches;
          if (grant > 0 && !s.creditTranches.some((t) => t.grantMonth === curMonth && t.source === 'monthly_grant')) {
            tranchesChanged = true;
            nextTranches = [...s.creditTranches, { id: `tranche-${curMonth}`, grantMonth: curMonth, grantedUsd: grant, spentUsd: 0, expiresAt: buildExpiryIsoForMonth(curMonth), claimed: false, source: 'monthly_grant', note: `${PLAN_TIERS[s.selectedTier].shortName} monthly grant (unclaimed)` }];
          }
          if (!res.changed && !perksChanged && !tranchesChanged) return 0;
          const nowIso = now.toISOString();
          let nextLogs = s.usageLogs;
          for (const ev of res.resetEvents) nextLogs = appendLog(nextLogs, { id: makeId('auto'), timestamp: nowIso, poolId: ev.poolId, poolName: ev.poolName, label: ev.reason, delta: 0, unit: '', source: 'auto_reset' });
          set({ pools: res.pools, perks: nextPerks, creditTranches: nextTranches, usageLogs: nextLogs });
          return res.resetEvents.length;
        },

        claimMonthlyCloudCredit: (trancheId) =>
          set((s) => {
            const now = new Date();
            const curMonth = getMonthString(now);
            const grant = PLAN_TIERS[s.selectedTier].cloudMonthlyCreditUsd || 10;
            const targetId = trancheId ?? s.creditTranches.find((t) => t.grantMonth === curMonth && !t.claimed)?.id;
            const creditTranches = targetId
              ? s.creditTranches.map((t) => (t.id === targetId ? { ...t, claimed: true, note: `${PLAN_TIERS[s.selectedTier].shortName} monthly grant (claimed)` } : t))
              : [...s.creditTranches, createMonthlyTranche(curMonth, grant, 'monthly_grant', `${PLAN_TIERS[s.selectedTier].shortName} monthly grant`, true)];
            const perks = s.perks.map((p) => (p.id === 'perk-claim-cloud' ? { ...p, completed: true, lastCompletedMonth: curMonth } : p));
            return { stateUpdatedAt: now.toISOString(), creditTranches, perks, usageLogs: appendLog(s.usageLogs, { id: makeId('claim'), timestamp: now.toISOString(), poolId: 'cloud-credits', poolName: 'Cloud Credits', label: `Claimed ${curMonth} grant`, delta: -grant, unit: 'USD', source: 'manual' }) };
          }),

        addManualTranche: ({ grantMonth, grantedUsd, source = 'manual', note, claimed = true }) =>
          set((s) => ({ creditTranches: [...s.creditTranches, createMonthlyTranche(grantMonth, grantedUsd, source, note, claimed)] })),

        logCloudSpend: (spendUsd, label, source = 'manual') => {
          const s = get();
          const now = new Date();
          const res = applySpendFifo(s.creditTranches, spendUsd, now);
          const nowIso = now.toISOString();
          const curMonth = getMonthString(now);
          set({
            stateUpdatedAt: nowIso,
            creditTranches: res.tranches,
            perks: source === 'csv_import' ? s.perks.map((p) => (p.id === 'perk-claim-cloud' ? { ...p, completed: true, lastCompletedMonth: curMonth, verifiedVia: 'billing_csv' as const, verifiedAt: nowIso } : p)) : s.perks,
            pools: s.pools['cloud-credits'] ? { ...s.pools, 'cloud-credits': { ...s.pools['cloud-credits'], used: roundUsd(s.pools['cloud-credits'].used + spendUsd), lastUpdatedAt: nowIso } } : s.pools,
            usageLogs: appendLog(s.usageLogs, { id: makeId('spend'), timestamp: nowIso, poolId: 'cloud-credits', poolName: 'Cloud Credits', label, delta: roundUsd(spendUsd), unit: 'USD', source }),
          });
          return { appliedFromCreditsUsd: res.appliedFromCreditsUsd, outOfPocketUsd: res.outOfPocketUsd };
        },

        deleteTranche: (id) => set((s) => ({ creditTranches: s.creditTranches.filter((t) => t.id !== id) })),
        togglePerk: (perkId) => set((s) => {
          const nowIso = new Date().toISOString();
          const curMonth = getMonthString();
          return {
            stateUpdatedAt: nowIso,
            perks: s.perks.map((p) => p.id !== perkId ? p : { ...p, completed: !p.completed, verifiedVia: !p.completed ? 'self_confirmed' : undefined, verifiedAt: !p.completed ? nowIso : undefined, lastCompletedMonth: !p.completed ? curMonth : p.lastCompletedMonth }),
          };
        }),

        updateGoogleLiveSyncConfig: (patch) => set((s) => ({
          googleLiveSync: { ...s.googleLiveSync, ...patch },
          driveSyncConfig: { ...s.driveSyncConfig, oauthClientId: patch.oauthClientId ?? s.driveSyncConfig.oauthClientId, connectedEmail: patch.connectedEmail !== undefined ? patch.connectedEmail : s.driveSyncConfig.connectedEmail },
        })),

        applyDriveQuotaSync: (q) => set((s) => {
          const nowIso = new Date().toISOString();
          const stor = s.pools['google-one-storage'];
          return {
            isDemoData: false,
            stateUpdatedAt: nowIso,
            googleLiveSync: { ...s.googleLiveSync, lastDriveSyncAt: nowIso, connectedEmail: q.email ?? s.googleLiveSync.connectedEmail },
            driveSyncConfig: { ...s.driveSyncConfig, lastSyncedAt: nowIso, connectedEmail: q.email ?? s.driveSyncConfig.connectedEmail },
            pools: stor ? { ...s.pools, 'google-one-storage': { ...stor, used: q.usedGb, limit: q.limitGb > 0 ? q.limitGb : stor.limit, verifiedSource: 'google_oauth', lastVerifiedAt: nowIso, lastUpdatedAt: nowIso } } : s.pools,
          };
        }),

        applyCloudMonitoringSnapshot: (snap) => set((s) => ({ googleLiveSync: { ...s.googleLiveSync, lastMonitoringSyncAt: snap.fetchedAt, monitoringSnapshot: snap }, stateUpdatedAt: snap.fetchedAt })),

        updateAgyBridgeUrl: (rawUrl) => set((s) => {
          const trimmed = rawUrl.trim();
          if (!trimmed) return { agySyncConfig: { ...s.agySyncConfig, bridgeUrl: DEFAULT_AGY_BRIDGE_URL } };
          if (!isAllowedLocalBridgeUrl(trimmed)) return s;
          return { agySyncConfig: { ...s.agySyncConfig, bridgeUrl: trimmed.replace(/\/+$/, '') } };
        }),

        applyAgyUsageSync: (snap, source) => set((s) => {
          const pools = { ...s.pools };
          for (const g of snap.groups) {
            const cur = pools[g.poolId];
            if (!cur) continue;
            pools[g.poolId] = { ...cur, primaryRemainingPct: g.fiveHourRemainingPct, weeklyRemainingPct: g.weeklyRemainingPct, exactPrimaryResetAt: g.fiveHourResetAt, exactWeeklyResetAt: g.weeklyResetAt, verifiedSource: source, lastVerifiedAt: snap.syncedAt, freshnessState: 'live', lastUpdatedAt: snap.syncedAt };
          }
          const next = { ...s, isDemoData: false, pools, agySyncConfig: { ...s.agySyncConfig, lastSyncedAt: snap.syncedAt, lastSyncSource: source, lastRawSummary: snap.rawSummary }, stateUpdatedAt: snap.syncedAt };
          return { ...next, usageHistory: appendSnapshotThrottled(s.usageHistory, buildSnapshotPoint(next)) };
        }),

        applyScreenshotSync: (res) => set((s) => {
          const pools = { ...s.pools };
          const nowMs = Date.now();
          for (const u of res.updates) {
            const cur = pools[u.poolId];
            if (!cur) continue;
            pools[u.poolId] = {
              ...cur,
              ...(u.primaryRemainingPct !== undefined ? { primaryRemainingPct: clampPct(u.primaryRemainingPct) } : {}),
              ...(u.weeklyRemainingPct !== undefined ? { weeklyRemainingPct: clampPct(u.weeklyRemainingPct) } : {}),
              ...(u.primaryResetMinutes !== undefined ? { exactPrimaryResetAt: new Date(nowMs + u.primaryResetMinutes * 60_000).toISOString() } : {}),
              ...(u.weeklyResetHours !== undefined ? { exactWeeklyResetAt: new Date(nowMs + u.weeklyResetHours * 3600_000).toISOString() } : {}),
              ...(u.used !== undefined ? { used: u.used } : {}),
              ...(u.limit !== undefined && u.limit > 0 ? { limit: u.limit } : {}),
              verifiedSource: 'screenshot_ocr',
              lastVerifiedAt: res.syncedAt,
              lastUpdatedAt: res.syncedAt,
            };
          }
          return { isDemoData: false, pools, agySyncConfig: { ...s.agySyncConfig, lastSyncedAt: res.syncedAt, lastSyncSource: 'screenshot_ocr', lastRawSummary: res.summary }, stateUpdatedAt: res.syncedAt };
        }),

        setCloudSyncTimestamp: (syncedAt) => set((s) => ({ driveSyncConfig: { ...s.driveSyncConfig, lastSyncedAt: syncedAt } })),
        applyCloudSyncedState: (remote, syncedAt) => set((s) => ({ ...normalizeDashboardState({ ...s, ...remote, advisorConfig: s.advisorConfig }), driveSyncConfig: { ...s.driveSyncConfig, lastSyncedAt: syncedAt } })),
        setAutoSyncEnabled: (autoSyncEnabled) => set((s) => ({ googleLiveSync: { ...s.googleLiveSync, autoSyncEnabled } })),
        recordUsageSnapshot: (now = new Date()) => set((s) => ({ usageHistory: appendSnapshotThrottled(s.usageHistory, buildSnapshotPoint(s, now)) })),

        applyExtensionTelemetrySync: (payload) => {
          let applied = 0;
          set((s) => {
            const pools = { ...s.pools };
            let extSubs = s.externalSubscriptions;
            for (const o of payload.observations) {
              const cur = pools[o.poolId];
              if (!cur) continue;
              applied += 1;
              if (o.poolId === 'claude-code') extSubs = { ...extSubs, claudeEnabled: true };
              if (o.poolId === 'openai-codex') extSubs = { ...extSubs, codexEnabled: true };
              const lim = o.limit && o.limit > 0 ? o.limit : cur.limit;
              pools[o.poolId] = {
                ...cur,
                visible: true,
                ...(o.primaryRemainingPct !== undefined ? { primaryRemainingPct: clampPct(o.primaryRemainingPct) } : {}),
                ...(o.weeklyRemainingPct !== undefined ? { weeklyRemainingPct: clampPct(o.weeklyRemainingPct) } : {}),
                ...(o.exactPrimaryResetAt !== undefined ? { exactPrimaryResetAt: o.exactPrimaryResetAt } : {}),
                ...(o.exactWeeklyResetAt !== undefined ? { exactWeeklyResetAt: o.exactWeeklyResetAt } : {}),
                ...(o.used !== undefined ? { used: o.used } : o.remaining !== undefined ? { used: Math.max(0, lim - o.remaining) } : {}),
                limit: lim,
                verifiedSource: 'extension_live',
                lastVerifiedAt: o.capturedAt,
                lastUpdatedAt: o.capturedAt,
              };
            }
            return applied > 0 ? { isDemoData: false, pools, externalSubscriptions: extSubs, stateUpdatedAt: payload.sentAt } : s;
          });
          return applied;
        },

        applyBridgeTelemetryMerge: (remote) => {
          let count = 0;
          set((s) => {
            const nextFlags: Record<string, PoolDepletionFlag> = {};
            for (const [id, fl] of Object.entries(remote.poolFlags ?? {})) {
              if (fl?.depleted && !isFlagClearedLocally(id, fl.flaggedAt)) nextFlags[id] = fl;
            }
            const pools = { ...s.pools };
            for (const [id, rp] of Object.entries(remote.pools ?? {})) {
              const cur = pools[id];
              if (!cur || !rp) continue;
              if (typeof rp.primaryRemainingPct === 'number') {
                pools[id] = { ...cur, primaryRemainingPct: clampPct(rp.primaryRemainingPct), weeklyRemainingPct: typeof rp.weeklyRemainingPct === 'number' ? clampPct(rp.weeklyRemainingPct) : cur.weeklyRemainingPct, lastUpdatedAt: String(rp.lastUpdatedAt ?? cur.lastUpdatedAt) };
                count += 1;
              }
            }
            return { pools, poolFlags: nextFlags };
          });
          return count;
        },

        applyGeminiSelfAuditProposals: (proposals) => {
          const nowIso = new Date().toISOString();
          set((s) => {
            let next = { ...s, isDemoData: false, pools: { ...s.pools }, perks: [...s.perks], creditTranches: [...s.creditTranches], stateUpdatedAt: nowIso };
            for (const item of proposals) {
              const p = item.patch;
              if (p.kind === 'billing_day') next.billingDayOfMonth = p.billingDayOfMonth;
              else if (p.kind === 'monthly_price') next.customMonthlyPriceUsd = p.priceUsd;
              else if (p.kind === 'tier') next.selectedTier = p.tierId;
              else if (p.kind === 'perk_status') next.perks = next.perks.map((x) => (x.id === p.perkId ? { ...x, completed: p.completed, verifiedVia: 'gemini_audit', verifiedAt: nowIso } : x));
              else if (p.kind === 'cloud_credit_claim') {
                const idx = next.creditTranches.findIndex((t) => t.grantMonth === p.grantMonth);
                if (idx >= 0) next.creditTranches[idx] = { ...next.creditTranches[idx], claimed: p.claimed, grantedUsd: p.grantedUsd };
                else next.creditTranches.push(createMonthlyTranche(p.grantMonth, p.grantedUsd, 'monthly_grant', 'Verified by Gemini self-audit', p.claimed));
              } else if (p.kind === 'pool_numeric' && next.pools[p.poolId]) {
                next.pools[p.poolId] = { ...next.pools[p.poolId], used: p.used, limit: p.limit ?? next.pools[p.poolId].limit, verifiedSource: 'gemini_self_audit', lastVerifiedAt: nowIso, lastUpdatedAt: nowIso };
              } else if (p.kind === 'pool_percent' && next.pools[p.poolId]) {
                next.pools[p.poolId] = { ...next.pools[p.poolId], primaryRemainingPct: p.primaryRemainingPct ?? next.pools[p.poolId].primaryRemainingPct, weeklyRemainingPct: p.weeklyRemainingPct ?? next.pools[p.poolId].weeklyRemainingPct, verifiedSource: 'gemini_self_audit', lastVerifiedAt: nowIso, lastUpdatedAt: nowIso };
              }
            }
            return next;
          });
          return proposals.length;
        },

        setPoolDepletionFlag: (poolId, flag) => set((s) => {
          const next = { ...s.poolFlags };
          if (!flag || !flag.depleted) delete next[poolId];
          else next[poolId] = flag;
          return { poolFlags: next, stateUpdatedAt: new Date().toISOString() };
        }),

        setApiBillingDiagnostic: (patch) => set((s) => ({ apiBillingMode: patch.apiBillingMode ?? s.apiBillingMode, prepayBalanceUsd: patch.prepayBalanceUsd !== undefined ? patch.prepayBalanceUsd : s.prepayBalanceUsd, stateUpdatedAt: new Date().toISOString() })),

        setExternalSubscriptions: (patch) => set((s) => {
          const nextSubs = { ...s.externalSubscriptions, ...patch };
          const fresh = buildInitialPoolsForTier(s.selectedTier);
          const pools = { ...s.pools };
          if (!pools['openai-codex']) pools['openai-codex'] = fresh['openai-codex'];
          if (!pools['claude-code']) pools['claude-code'] = fresh['claude-code'];
          pools['openai-codex'] = { ...pools['openai-codex'], visible: nextSubs.codexEnabled };
          pools['claude-code'] = { ...pools['claude-code'], visible: nextSubs.claudeEnabled };
          const poolOrder = Array.from(new Set([...s.poolOrder, 'openai-codex', 'claude-code']));
          return { externalSubscriptions: nextSubs, pools, poolOrder, stateUpdatedAt: new Date().toISOString() };
        }),

        applyMultiProviderTelemetry: (res) => {
          let updated = 0;
          set((s) => {
            const fresh = buildInitialPoolsForTier(s.selectedTier);
            const pools = { ...s.pools };
            let extSubs = s.externalSubscriptions;
            const nowIso = res.collectedAt || new Date().toISOString();
            if (res.codex?.available) {
              extSubs = { ...extSubs, codexEnabled: true, codexTier: res.codex.planType ?? extSubs.codexTier };
              const cur = pools['openai-codex'] ?? fresh['openai-codex'];
              pools['openai-codex'] = { ...cur, visible: true, primaryRemainingPct: clampPct(res.codex.primaryRemainingPct ?? 100), weeklyRemainingPct: clampPct(res.codex.weeklyRemainingPct ?? 100), exactPrimaryResetAt: res.codex.exactPrimaryResetAt ?? null, exactWeeklyResetAt: res.codex.exactWeeklyResetAt ?? null, verifiedSource: 'codex_local_live', freshnessState: res.codex.freshnessState ?? 'live', subscriptionLabel: res.codex.subscriptionLabel, lastVerifiedAt: res.codex.observedAt ?? nowIso, lastUpdatedAt: nowIso };
              updated += 1;
            }
            if (res.claude?.available) {
              extSubs = { ...extSubs, claudeEnabled: true };
              const cur = pools['claude-code'] ?? fresh['claude-code'];
              const keepExt = cur.verifiedSource === 'extension_live';
              pools['claude-code'] = { ...cur, visible: true, observedApiActivityUsd5h: res.claude.observedApiActivityUsd5h, observedApiActivityUsd7d: res.claude.observedApiActivityUsd7d, recentSessions24h: res.claude.recentSessions24h, exactPrimaryResetAt: cur.exactPrimaryResetAt ?? res.claude.estimatedPrimaryResetAt ?? null, exactWeeklyResetAt: cur.exactWeeklyResetAt ?? res.claude.estimatedWeeklyResetAt ?? null, verifiedSource: keepExt ? 'extension_live' : 'claude_local_activity', lastVerifiedAt: keepExt ? cur.lastVerifiedAt : (res.claude.lastActivityAt ?? nowIso), lastUpdatedAt: nowIso };
              updated += 1;
            }
            return updated > 0 ? { isDemoData: false, pools, externalSubscriptions: extSubs, poolOrder: Array.from(new Set([...s.poolOrder, 'openai-codex', 'claude-code'])), stateUpdatedAt: nowIso } : s;
          });
          return updated;
        },

        setLocalProjectSignals: (projects) => set({ localProjectSignals: projects, localProjectsLastSyncedAt: new Date().toISOString() }),

        updateProjectDecisionNote: (projectId, decisionId, patch) => set((s) => {
          const prev = s.projectDecisionNotes[projectId]?.[decisionId] ?? { decisionId, resolved: false, note: '', updatedAt: '' };
          return { projectDecisionNotes: { ...s.projectDecisionNotes, [projectId]: { ...(s.projectDecisionNotes[projectId] ?? {}), [decisionId]: { ...prev, ...patch, updatedAt: new Date().toISOString() } } } };
        }),

        recordPromptOutcome: (event) => set((s) => {
          const policy = { ...createDefaultPlaybookPolicy(), ...s.playbookPolicy, cooldownUntilByFingerprint: { ...s.playbookPolicy.cooldownUntilByFingerprint } };
          const days = event.event === 'snoozed' ? 3 : event.event === 'completed' ? 7 : event.event === 'dismissed' ? (event.reason === 'bad_timing' ? 3 : 14) : 0;
          if (days > 0) policy.cooldownUntilByFingerprint[event.fingerprint] = new Date(Date.now() + days * 86400_000).toISOString();
          return { promptOutcomes: [...s.promptOutcomes, event].slice(-300), playbookPolicy: policy, stateUpdatedAt: new Date().toISOString() };
        }),

        applyMetaCoachPatch: (proposal) => set((s) => {
          const cur = { ...createDefaultPlaybookPolicy(), ...s.playbookPolicy };
          return {
            playbookPolicy: applyBoundedPolicyPatch(cur, proposal),
            playbookSnapshots: [{ version: cur.version, savedAt: new Date().toISOString(), summary: proposal.reason.slice(0, 120), policy: cur }, ...s.playbookSnapshots].slice(0, 10),
            stateUpdatedAt: new Date().toISOString(),
          };
        }),

        rollbackPlaybookPolicy: (version) => {
          const snaps = get().playbookSnapshots;
          const match = typeof version === 'number' ? snaps.find((x) => x.version === version) : snaps[0];
          if (!match) return false;
          set({ playbookPolicy: { ...match.policy, updatedAt: new Date().toISOString() }, playbookSnapshots: snaps.filter((x) => x !== match), stateUpdatedAt: new Date().toISOString() });
          return true;
        },

        toggleMuteProject: (projectId) => set((s) => {
          const muted = new Set(s.playbookPolicy.mutedProjectIds ?? []);
          if (muted.has(projectId)) muted.delete(projectId); else muted.add(projectId);
          return { playbookPolicy: { ...s.playbookPolicy, mutedProjectIds: Array.from(muted), updatedAt: new Date().toISOString() } };
        }),

        recordCouncilSession: (session) => set((s) => ({ councilSessions: [session, ...s.councilSessions.filter((c) => c.id !== session.id)].slice(0, 5), stateUpdatedAt: new Date().toISOString() })),

        applyCouncilWorkflowProposal: (sessionId, proposalId) => {
          let msg: string | null = null;
          set((s) => {
            const prop = s.councilSessions.find((c) => c.id === sessionId)?.proposals.find((p) => p.id === proposalId);
            if (!prop) return s;
            const curWfs = s.livingWorkflows.length ? s.livingWorkflows : createDefaultLivingWorkflows();
            const curRadar = s.toolRadar.length ? s.toolRadar : createDefaultToolRadar();
            const applied = applyCouncilProposalToState(curWfs, curRadar, prop);
            msg = applied.summary;
            return {
              livingWorkflows: applied.nextWorkflows,
              workflowSnapshots: [{ savedAt: new Date().toISOString(), summary: prop.title.slice(0, 120), workflows: curWfs }, ...s.workflowSnapshots].slice(0, 10),
              toolRadar: applied.nextRadar,
              councilSessions: s.councilSessions.map((c) => c.id === sessionId ? { ...c, proposals: c.proposals.map((p) => (p.id === proposalId ? { ...p, applied: true } : p)) } : c),
              stateUpdatedAt: new Date().toISOString(),
            };
          });
          return msg;
        },

        rollbackLivingWorkflows: () => {
          const snaps = get().workflowSnapshots;
          if (!snaps.length) return false;
          set({ livingWorkflows: snaps[0].workflows, workflowSnapshots: snaps.slice(1), stateUpdatedAt: new Date().toISOString() });
          return true;
        },

        addEmergingTool: (tool) => set((s) => ({ toolRadar: [{ ...tool, id: makeId('radar'), status: 'watching' as const, discoveredAt: new Date().toISOString(), discoveredBy: 'user' as const }, ...s.toolRadar].slice(0, 24), stateUpdatedAt: new Date().toISOString() })),
        updateEmergingToolStatus: (toolId, status) => set((s) => ({ toolRadar: s.toolRadar.map((t) => (t.id === toolId ? { ...t, status } : t)), stateUpdatedAt: new Date().toISOString() })),
        saveGitHubContext: (username, repos) => set((s) => ({ githubContext: { username, lastSyncedAt: new Date().toISOString(), repos: [...s.githubContext.repos.filter((r) => r.id < 0), ...repos] } })),
        addManualGitHubProject: (repo) => set((s) => ({ githubContext: { ...s.githubContext, lastSyncedAt: new Date().toISOString(), repos: [repo, ...s.githubContext.repos] } })),
        toggleGitHubRepoIncluded: (repoId) => set((s) => ({ githubContext: { ...s.githubContext, repos: s.githubContext.repos.map((r) => (r.id === repoId ? { ...r, includedInContext: !r.includedInContext } : r)) } })),
        removeGitHubRepo: (repoId) => set((s) => ({ githubContext: { ...s.githubContext, repos: s.githubContext.repos.filter((r) => r.id !== repoId) } })),
        updateAdvisorConfig: (patch) => set((s) => ({ advisorConfig: { ...s.advisorConfig, ...patch } })),
        saveOptimizationReport: (report) => set((s) => ({ savedOptimizationReports: [report, ...s.savedOptimizationReports.filter((r) => r.id !== report.id)].slice(0, 6) })),
        toggleReportActionItem: (repId, actId) => set((s) => ({ savedOptimizationReports: s.savedOptimizationReports.map((r) => r.id === repId ? { ...r, weeklyActionPlan: r.weeklyActionPlan.map((a) => (a.id === actId ? { ...a, completed: !a.completed } : a)) } : r) })),
        deleteOptimizationReport: (repId) => set((s) => ({ savedOptimizationReports: s.savedOptimizationReports.filter((r) => r.id !== repId) })),
        deleteUsageLog: (logId) => set((s) => ({ usageLogs: s.usageLogs.filter((l) => l.id !== logId) })),
        clearUsageLogs: () => set({ usageLogs: [] }),
        importBackupState: (next) => set({ ...normalizeDashboardState(next), onboarded: true }),
        resetAllData: () => set((s) => ({ ...buildFreshState('ai_pro', 15, false), theme: s.theme })),
      };
    },
    {
      name: 'pooldeck-google-ai-v1',
      version: 9,
      migrate: (persisted) => normalizeDashboardState(persisted as Partial<DashboardState> | undefined),
      merge: (persisted, cur) => (persisted && typeof persisted === 'object' ? { ...cur, ...normalizeDashboardState(persisted as Partial<DashboardState>) } : cur),
    }
  )
);
