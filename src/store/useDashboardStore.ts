import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';
import { useShallow } from 'zustand/react/shallow';
import { PROVIDER_POOLS, buildDemoUltraState, buildFreshState, buildInitialPoolsForTier, getMonthString } from '../data/plans';
import type {
  AdvisorConfig,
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
import type { ScreenshotSyncResult } from '../utils/aiAdvisor';
import { applySpendFifo, claimTranches, createMonthlyTranche, isGrantMonth, roundUsd } from '../utils/creditLedger';
import type { ValidatedExtensionTelemetry } from '../utils/extensionBridge';
import { setSessionGeminiApiKey } from '../utils/geminiSession';
import type { SelfAuditProposalItem } from '../utils/geminiSelfAudit';
import type { ParsedDriveQuota } from '../utils/importers';
import {
  markFlagClearedLocally,
  resolveLocalBridgeBase,
  type LocalBridgeTelemetryState,
  type MultiProviderBridgeResponse,
  type ParsedAgyUsageSnapshot,
} from '../utils/localBridge';
import { applyBoundedPolicyPatch } from '../utils/metaCoach';
import { applyManualEdit, clampPct } from '../utils/poolReadings';
import { evaluatePoolAutoResets } from '../utils/resetTimers';
import { appendSnapshotThrottled, buildSnapshotPoint } from '../utils/usageHistory';
import { applyCouncilProposalToState } from './councilProposals';
import { MAX_LOGS, mergeCloudState, normalizeDashboardState } from './normalizeState';
import { changeTier, rollMonthlyItems, withClaimDone, withCurrentGrant, type PlanChange } from './planTransitions';
import { bumpDashboardStateEpoch } from './stateEpoch';
import {
  mergeAgyUsage,
  mergeBridgeTelemetry,
  mergeDriveQuota,
  mergeExtensionTelemetry,
  mergeMultiProvider,
  mergeScreenshot,
  mergeSelfAudit,
  type MergeResult,
} from './telemetryMerge';

const STORAGE_KEY = 'pooldeck-google-ai-v1';
export const SAVE_FAILED_EVENT = 'pooldeck:save-failed';

const makeId = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const appendLog = (logs: UsageLogEntry[], entry: Omit<UsageLogEntry, 'id'>) => [{ ...entry, id: makeId(entry.source) }, ...logs].slice(0, MAX_LOGS);
const cloudLog = (now: Date, entry: Pick<UsageLogEntry, 'label' | 'delta' | 'source'>): Omit<UsageLogEntry, 'id'> => ({
  timestamp: now.toISOString(),
  poolId: 'cloud-credits',
  poolName: 'Cloud Credits',
  unit: 'USD',
  ...entry,
});

/** Spreads a new storage total over Drive, Photos and Gmail in the same proportions as before. */
function scaleBreakdown(parts: NonNullable<PoolState['storageBreakdownGb']>, totalGb: number): PoolState['storageBreakdownGb'] {
  const sum = parts.drive + parts.photos + parts.gmail;
  const shares = sum > 0 ? parts : { drive: 0.55, photos: 0.35, gmail: 0.1 };
  const scale = (share: number) => Math.round((share * totalGb * 10) / (sum || 1)) / 10;
  return { drive: scale(shares.drive), photos: scale(shares.photos), gmail: scale(shares.gmail) };
}

/** Takes logged usage off a pool. On 5h+weekly pools, weekly quota drains about a third as fast as the 5-hour window. */
function drainPool(p: PoolState, delta: number, now: Date): PoolState {
  if (p.metering === 'dual_percent') {
    if (p.cadence === 'weekly_only') {
      const nextWeekly = clampPct(p.weeklyRemainingPct - delta);
      return applyManualEdit(p, { primaryRemainingPct: nextWeekly, weeklyRemainingPct: nextWeekly }, now);
    }
    const primaryRemainingPct = clampPct(p.primaryRemainingPct - delta);
    return applyManualEdit(p, { primaryRemainingPct, weeklyRemainingPct: clampPct(p.weeklyRemainingPct - Math.round(delta * 0.35)) }, now);
  }
  const windowStartedAt = p.id === 'jules' ? (p.windowStartedAt ?? now.toISOString()) : p.windowStartedAt;
  return applyManualEdit(p, { used: roundUsd(p.used + delta), windowStartedAt }, now);
}

/** Usage logged on top of a made-up demo number is still made up. */
const keepDemoMark = (s: DashboardState, before: PoolState, after: PoolState): PoolState =>
  s.isDemoData && !before.quotaObservedAt ? { ...after, quotaObservedAt: undefined, lastUpdatedAt: before.lastUpdatedAt } : after;

/** Marks the credit ledger as edited by hand, so an older capture of Google's billing page cannot overwrite it. */
function withLedgerEdit(s: DashboardState, now: Date, spentUsd = 0): Record<string, PoolState> {
  const pool = s.pools['cloud-credits'];
  if (!pool) return s.pools;
  return { ...s.pools, 'cloud-credits': keepDemoMark(s, pool, applyManualEdit(pool, { used: roundUsd(pool.used + spentUsd) }, now)) };
}

function cooldownDays({ event, reason }: PromptOutcomeEvent): number {
  if (event === 'dismissed') return reason === 'bad_timing' ? 3 : 14;
  return event === 'snoozed' ? 3 : event === 'completed' ? 7 : 0;
}

export interface DashboardActions {
  selectTier: (tierId: PlanTierId, opts?: PlanChange) => void;
  loadDemoProfile: (opts?: { apiValueMode?: boolean }) => void;
  toggleTheme: () => void;
  setValueDisplayMode: (mode: ValueDisplayMode) => void;
  toggleValueDisplayMode: () => void;
  updatePoolPercent: (poolId: string, primaryRemainingPct: number, weeklyRemainingPct?: number) => void;
  updatePoolNumeric: (poolId: string, used: number, secondaryUsed?: number) => void;
  syncPoolRemainingTimer: (poolId: string, hoursRemaining: number, minutesRemaining: number) => void;
  restorePoolSnapshot: (poolId: string, snapshot: PoolState) => void;
  /** Logs usage and returns a function that takes it back, or nothing when there was nothing to log. */
  logQuickAction: (poolId: string, delta: number, label: string) => (() => void) | undefined;
  resetPoolNow: (poolId: string) => void;
  updatePoolOverrides: (poolId: string, overrides: { limit?: number; visible?: boolean; customNotes?: string }) => void;
  runAutoResets: (now?: Date) => number;
  /** Marks one grant as claimed, or every waiting one when no id is given. */
  claimMonthlyCloudCredit: (trancheId?: string) => void;
  /** Returns false when the month or the amount is not usable. */
  addManualTranche: (input: { grantMonth: string; grantedUsd: number; source?: CreditTranche['source']; note?: string; claimed?: boolean }) => boolean;
  logCloudSpend: (spendUsd: number, label: string, source?: UsageLogEntry['source']) => { appliedFromCreditsUsd: number; outOfPocketUsd: number };
  deleteTranche: (trancheId: string) => void;
  togglePerk: (perkId: string) => void;
  updateGoogleLiveSyncConfig: (patch: { oauthClientId?: string; gcpProjectId?: string; connectedEmail?: string | null }) => void;
  applyDriveQuotaSync: (quota: ParsedDriveQuota) => void;
  applyCloudMonitoringSnapshot: (snapshot: LiveCloudMonitoringSnapshot) => void;
  updateAgyBridgeUrl: (bridgeUrl: string) => void;
  applyAgyUsageSync: (snapshot: ParsedAgyUsageSnapshot, source: 'agy_cli_live' | 'agy_cli_paste') => void;
  applyScreenshotSync: (result: ScreenshotSyncResult) => void;
  applyCloudSyncedState: (remote: unknown, syncedAt: string) => void;
  applyExtensionTelemetrySync: (payload: ValidatedExtensionTelemetry) => number;
  applyBridgeTelemetryMerge: (remote: LocalBridgeTelemetryState) => number;
  applyGeminiSelfAuditProposals: (proposals: SelfAuditProposalItem[]) => number;
  setPoolDepletionFlag: (poolId: string, flag: PoolDepletionFlag | null) => void;
  setExternalSubscriptions: (patch: Partial<ExternalSubscriptionConfig>) => void;
  applyMultiProviderTelemetry: (res: MultiProviderBridgeResponse) => number;
  setLocalProjectSignals: (projects: ProjectSignalBundle[]) => void;
  updateProjectDecisionNote: (projectId: string, decisionId: string, patch: { resolved?: boolean; note?: string }) => void;
  recordPromptOutcome: (event: PromptOutcomeEvent) => void;
  applyMetaCoachPatch: (proposal: MetaCoachPatchProposal) => void;
  rollbackPlaybookPolicy: (version?: number) => boolean;
  recordCouncilSession: (session: CouncilSessionRecord) => void;
  applyCouncilWorkflowProposal: (sessionId: string, proposalId: string) => string | null;
  rollbackLivingWorkflows: () => boolean;
  addEmergingTool: (tool: Omit<EmergingToolEntry, 'id' | 'status' | 'discoveredAt' | 'discoveredBy'>) => void;
  updateEmergingToolStatus: (toolId: string, status: ToolRadarStatus) => void;
  saveGitHubContext: (username: string, repos: GitHubRepoSummary[]) => void;
  updateAdvisorConfig: (patch: Partial<AdvisorConfig>) => void;
  saveOptimizationReport: (report: StructuredOptimizationReport) => void;
  toggleReportActionItem: (reportId: string, actionId: string) => void;
  deleteOptimizationReport: (reportId: string) => void;
  importBackupState: (next: Partial<DashboardState>) => void;
  resetAllData: () => void;
}

let lastSaveFailed = false;

/** A full or blocked localStorage must not break the action that triggered the save. The app is told once instead. */
const browserStorage: StateStorage = {
  getItem: (name) => localStorage.getItem(name),
  removeItem: (name) => localStorage.removeItem(name),
  setItem: (name, value) => {
    try {
      localStorage.setItem(name, value);
      lastSaveFailed = false;
    } catch (err) {
      if (!lastSaveFailed && typeof window !== 'undefined') {
        console.warn('PoolDeck could not save to this browser.', err);
        window.dispatchEvent(new Event(SAVE_FAILED_EVENT));
      }
      lastSaveFailed = true;
    }
  },
};

const dashboardStorage = createJSONStorage<DashboardState>(() => browserStorage);
export function isTemporaryPreview(): boolean {
  return useDashboardStore.persist.getOptions().storage !== dashboardStorage;
}

export const useDashboardStore = create<DashboardState & DashboardActions>()(
  persist(
    (set, get) => {
      /** Applies a change made by the user. The stamp tells a cloud sync that it is newer than the copy in Drive. */
      const edit = (change: (s: DashboardState, now: Date) => Partial<DashboardState> | null) =>
        set((s) => {
          const now = new Date();
          const next = change(s, now);
          return next ? { ...next, stateUpdatedAt: now.toISOString() } : s;
        });

      const editPool = (poolId: string, change: (pool: PoolState, now: Date) => PoolState) =>
        edit((s, now) => (s.pools[poolId] ? { pools: { ...s.pools, [poolId]: change(s.pools[poolId], now) } } : null));

      const merge = (fn: (s: DashboardState, now: Date) => MergeResult): number => {
        const before = get();
        const { state, applied } = fn(before, new Date());
        if (state !== before) set(state);
        return applied;
      };

      return {
        ...buildFreshState('ai_pro', 15, false),

        // Plan and display
        selectTier: (tierId, opts = {}) => edit((s, now) => changeTier(s, tierId, opts, now)),
        loadDemoProfile: (opts) => {
          bumpDashboardStateEpoch();
          set((s) => ({
            ...buildDemoUltraState(new Date()),
            theme: s.theme,
            valueDisplayMode: opts?.apiValueMode ? 'api_value' : s.valueDisplayMode,
            // Connections of this browser are not part of the demo.
            advisorConfig: s.advisorConfig,
            agySyncConfig: s.agySyncConfig,
            googleLiveSync: s.googleLiveSync,
            driveSyncConfig: s.driveSyncConfig,
          }));
        },
        toggleTheme: () => set((s) => ({ theme: s.theme === 'dark' ? 'light' : 'dark' })),
        setValueDisplayMode: (valueDisplayMode) => set({ valueDisplayMode }),
        toggleValueDisplayMode: () => set((s) => ({ valueDisplayMode: s.valueDisplayMode === 'api_value' ? 'usage' : 'api_value' })),

        // Pools edited by hand
        updatePoolPercent: (poolId, primary, weekly) =>
          edit((s, now) => {
            const p = s.pools[poolId];
            if (!p) return null;
            const nowIso = now.toISOString();
            const nextPrimary = clampPct(primary);
            const nextWeekly = p.cadence === 'weekly_only' ? nextPrimary : clampPct(weekly ?? p.weeklyRemainingPct);
            const refilledToFull =
              (nextPrimary === 100 && p.primaryRemainingPct < 100) ||
              (nextWeekly === 100 && p.weeklyRemainingPct < 100);
            const nextPool = applyManualEdit(
              p,
              {
                primaryRemainingPct: nextPrimary,
                weeklyRemainingPct: nextWeekly,
                exactPrimaryResetAt: nextPrimary === 100 ? null : p.exactPrimaryResetAt,
                exactWeeklyResetAt: nextWeekly === 100 ? null : p.exactWeeklyResetAt,
                ...(nextWeekly === 100 && p.weeklyRemainingPct < 100 ? { weeklyAnchorAt: nowIso } : {}),
                ...(refilledToFull ? { lastResetAt: nowIso } : {}),
              },
              now
            );
            let poolFlags = s.poolFlags;
            if (Math.min(nextPrimary, nextWeekly) > 0 && s.poolFlags[poolId]) {
              const { [poolId]: _cleared, ...rest } = s.poolFlags;
              poolFlags = rest;
              markFlagClearedLocally(poolId);
            }
            return { pools: { ...s.pools, [poolId]: nextPool }, poolFlags };
          }),
        updatePoolNumeric: (poolId, used, secondaryUsed) =>
          editPool(poolId, (p, now) => {
            const total = roundUsd(used);
            const storageBreakdownGb = p.storageBreakdownGb && scaleBreakdown(p.storageBreakdownGb, total);
            return applyManualEdit(p, { used: total, secondaryUsed: secondaryUsed === undefined ? p.secondaryUsed : Math.max(0, secondaryUsed), storageBreakdownGb }, now);
          }),
        syncPoolRemainingTimer: (poolId, hours, minutes) =>
          editPool(poolId, (p, now) => {
            const nowIso = now.toISOString();
            const resetMs = now.getTime() + Math.max(0, hours * 60 + minutes) * 60_000;
            // The timer confirms known numbers as current. On its own it says nothing about how much was used.
            const confirmed = p.quotaObservedAt && resetMs > now.getTime() ? { quotaObservedAt: nowIso, lastUpdatedAt: nowIso } : {};
            return {
              ...p,
              ...confirmed,
              windowStartedAt: new Date(resetMs - (p.rollingWindowHours ?? 5) * 3600_000).toISOString(),
              exactPrimaryResetAt: new Date(resetMs).toISOString(),
            };
          }),
        restorePoolSnapshot: (poolId, snapshot) => edit((s) => ({ pools: { ...s.pools, [poolId]: snapshot } })),
        logQuickAction: (poolId, delta, label) => {
          // A window that has just ended refills first, so new usage comes off fresh quota.
          get().runAutoResets();
          const before = get();
          const pool = before.pools[poolId];
          if (!pool || !Number.isFinite(delta) || delta === 0) return undefined;

          const isCloud = pool.metering === 'cloud_vault';
          if (isCloud) {
            get().logCloudSpend(delta, label, 'quick_action');
          } else {
            edit((s, now) => ({
              pools: { ...s.pools, [poolId]: keepDemoMark(s, pool, drainPool(pool, delta, now)) },
              usageLogs: appendLog(s.usageLogs, { timestamp: now.toISOString(), poolId, poolName: pool.shortName, label, delta, unit: pool.unit, source: 'quick_action' }),
            }));
          }

          const [logged] = get().usageLogs;
          if (logged === before.usageLogs[0]) return undefined;
          return () =>
            edit((s) => ({
              pools: { ...s.pools, [poolId]: pool },
              creditTranches: isCloud ? before.creditTranches : s.creditTranches,
              usageLogs: s.usageLogs.filter((l) => l.id !== logged.id),
            }));
        },
        resetPoolNow: (poolId) =>
          edit((s, now) => {
            const p = s.pools[poolId];
            if (!p) return null;
            const nowIso = now.toISOString();
            const nextPool = applyManualEdit(
              p,
              {
                used: 0,
                secondaryUsed: p.secondaryUsed === undefined ? undefined : 0,
                primaryRemainingPct: 100,
                weeklyRemainingPct: 100,
                windowStartedAt: null,
                exactPrimaryResetAt: null,
                exactWeeklyResetAt: null,
                ...(p.metering === 'dual_percent' ? { weeklyAnchorAt: nowIso } : {}),
                lastResetAt: nowIso,
              },
              now
            );
            const nextPools = { ...s.pools, [poolId]: nextPool };
            const { [poolId]: _cleared, ...remainingFlags } = s.poolFlags;
            markFlagClearedLocally(poolId);
            return {
              pools: nextPools,
              poolFlags: s.poolFlags[poolId] ? remainingFlags : s.poolFlags,
              usageHistory: appendSnapshotThrottled(s.usageHistory, buildSnapshotPoint({ ...s, pools: nextPools }, now), 5),
              usageLogs: appendLog(s.usageLogs, {
                timestamp: nowIso,
                poolId,
                poolName: p.shortName,
                label: 'Manual reset to full capacity',
                delta: 0,
                unit: '',
                source: 'manual',
              }),
            };
          }),
        updatePoolOverrides: (poolId, { limit, visible, customNotes }) =>
          editPool(poolId, (p) => ({
            ...p,
            ...(limit === undefined ? {} : { limit: Math.max(0, limit), customLimitOverride: Math.max(0, limit) }),
            visible: visible ?? p.visible,
            customNotes: customNotes ?? p.customNotes,
          })),

        /** Runs on a timer. It follows from the clock alone, so it does not count as a change by the user. */
        runAutoResets: (now = new Date()) => {
          const s = get();
          const { changed, pools, resetEvents } = evaluatePoolAutoResets(s.pools, s.billingDayOfMonth, now);
          const { perks, creditTranches } = rollMonthlyItems(s, now);
          if (!changed && perks === s.perks && creditTranches === s.creditTranches) return 0;
          let poolFlags = s.poolFlags;
          let flagsChanged = false;
          for (const ev of resetEvents) {
            if (poolFlags[ev.poolId]) {
              const { [ev.poolId]: _cleared, ...rest } = poolFlags;
              poolFlags = rest;
              flagsChanged = true;
              markFlagClearedLocally(ev.poolId);
            }
          }
          const usageLogs = resetEvents.reduce(
            (logs, ev) => appendLog(logs, { timestamp: now.toISOString(), poolId: ev.poolId, poolName: ev.poolName, label: ev.reason, delta: 0, unit: '', source: 'auto_reset' }),
            s.usageLogs
          );
          set({ pools, perks, creditTranches, usageLogs, ...(flagsChanged ? { poolFlags } : {}) });
          return resetEvents.length;
        },

        // Cloud credits and perks
        claimMonthlyCloudCredit: (trancheId) =>
          edit((s, now) => {
            const month = getMonthString(now);
            const { tranches, claimed } = claimTranches(withCurrentGrant(s.creditTranches, s.selectedTier, now), now, trancheId);
            if (claimed.length === 0) return null;
            return {
              creditTranches: tranches,
              pools: withLedgerEdit(s, now),
              perks: claimed.some((t) => t.grantMonth === month) ? withClaimDone(s.perks, month) : s.perks,
              usageLogs: claimed.reduce(
                (logs, t) => appendLog(logs, cloudLog(now, { label: `Claimed ${t.grantMonth} grant`, delta: -t.grantedUsd, source: 'manual' })),
                s.usageLogs
              ),
            };
          }),
        addManualTranche: ({ grantMonth, grantedUsd, source = 'manual', note, claimed = true }) => {
          if (!isGrantMonth(grantMonth) || !(grantedUsd > 0) || !Number.isFinite(grantedUsd)) return false;
          edit((s, now) => ({
            creditTranches: [...s.creditTranches, createMonthlyTranche(grantMonth, grantedUsd, source, note, claimed)],
            pools: withLedgerEdit(s, now),
          }));
          return true;
        },
        logCloudSpend: (spendUsd, label, source = 'manual') => {
          const spent = Number.isFinite(spendUsd) ? roundUsd(spendUsd) : 0;
          const split = { appliedFromCreditsUsd: 0, outOfPocketUsd: 0 };
          // An imported bill without any AI spend still proves the monthly credit is active.
          if (spent === 0 && source !== 'csv_import') return split;
          edit((s, now) => {
            const { tranches, ...applied } = applySpendFifo(s.creditTranches, spent, now);
            Object.assign(split, applied);
            const proof = { verifiedVia: 'billing_csv', verifiedAt: now.toISOString() } as const;
            return {
              creditTranches: tranches,
              perks: source === 'csv_import' ? withClaimDone(s.perks, getMonthString(now), proof) : s.perks,
              pools: withLedgerEdit(s, now, spent),
              usageLogs: appendLog(s.usageLogs, cloudLog(now, { label, delta: spent, source })),
            };
          });
          return split;
        },
        deleteTranche: (id) => edit((s, now) => ({ creditTranches: s.creditTranches.filter((t) => t.id !== id), pools: withLedgerEdit(s, now) })),
        togglePerk: (perkId) =>
          edit((s, now) => ({
            perks: s.perks.map((p) => {
              if (p.id !== perkId) return p;
              return p.completed
                ? { ...p, completed: false, verifiedVia: undefined, verifiedAt: undefined }
                : { ...p, completed: true, verifiedVia: 'self_confirmed', verifiedAt: now.toISOString(), lastCompletedMonth: getMonthString(now) };
            }),
          })),

        // Live syncs
        updateGoogleLiveSyncConfig: (patch) =>
          set((s) => {
            const oauthClientId = patch.oauthClientId ?? s.googleLiveSync.oauthClientId;
            const connectedEmail = patch.connectedEmail === undefined ? s.googleLiveSync.connectedEmail : patch.connectedEmail;
            return {
              googleLiveSync: { ...s.googleLiveSync, oauthClientId, connectedEmail, gcpProjectId: patch.gcpProjectId ?? s.googleLiveSync.gcpProjectId },
              driveSyncConfig: { ...s.driveSyncConfig, oauthClientId, connectedEmail },
            };
          }),
        updateAgyBridgeUrl: (rawUrl) => {
          const bridgeUrl = resolveLocalBridgeBase(rawUrl);
          if (bridgeUrl) set((s) => ({ agySyncConfig: { ...s.agySyncConfig, bridgeUrl } }));
        },
        applyCloudMonitoringSnapshot: (snap) =>
          set((s) => ({ googleLiveSync: { ...s.googleLiveSync, lastMonitoringSyncAt: snap.fetchedAt, monitoringSnapshot: snap } })),
        applyDriveQuotaSync: (quota) => set((s) => mergeDriveQuota(s, quota, new Date())),
        applyAgyUsageSync: (snap, source) => set((s) => mergeAgyUsage(s, snap, source, new Date())),
        applyScreenshotSync: (res) => set((s) => mergeScreenshot(s, res, new Date())),
        applyExtensionTelemetrySync: (payload) => merge((s, now) => mergeExtensionTelemetry(s, payload, now)),
        applyBridgeTelemetryMerge: (remote) => merge((s, now) => mergeBridgeTelemetry(s, remote, now)),
        applyMultiProviderTelemetry: (res) => merge((s, now) => mergeMultiProvider(s, res, now)),
        applyGeminiSelfAuditProposals: (proposals) => {
          set((s) => mergeSelfAudit(s, proposals, new Date()));
          return proposals.length;
        },
        setPoolDepletionFlag: (poolId, flag) =>
          edit((s) => {
            const { [poolId]: _previous, ...others } = s.poolFlags;
            return { poolFlags: flag?.depleted ? { ...others, [poolId]: flag } : others };
          }),
        setExternalSubscriptions: (patch) =>
          edit((s) => {
            const externalSubscriptions = { ...s.externalSubscriptions, ...patch };
            const pools = { ...buildInitialPoolsForTier(s.selectedTier), ...s.pools };
            for (const [id, key] of Object.entries(PROVIDER_POOLS)) {
              if (patch[key] !== undefined) pools[id] = { ...pools[id], visible: externalSubscriptions[key] };
            }
            return { externalSubscriptions, pools, poolOrder: [...new Set([...s.poolOrder, ...Object.keys(PROVIDER_POOLS)])] };
          }),
        applyCloudSyncedState: (remote, syncedAt) => {
          bumpDashboardStateEpoch();
          set((s) => mergeCloudState(s, remote, syncedAt).state);
        },

        // Projects, playbook and workflows
        setLocalProjectSignals: (projects) => set({ localProjectSignals: projects, localProjectsLastSyncedAt: new Date().toISOString() }),
        updateProjectDecisionNote: (projectId, decisionId, patch) =>
          edit((s, now) => {
            const notes = s.projectDecisionNotes[projectId] ?? {};
            const previous = notes[decisionId] ?? { decisionId, resolved: false, note: '' };
            const note = { ...previous, ...patch, updatedAt: now.toISOString() };
            return { projectDecisionNotes: { ...s.projectDecisionNotes, [projectId]: { ...notes, [decisionId]: note } } };
          }),
        recordPromptOutcome: (event) =>
          edit((s, now) => {
            const running = Object.entries(s.playbookPolicy.cooldownUntilByFingerprint).filter(([, until]) => Date.parse(until) > now.getTime());
            const days = cooldownDays(event);
            const added = days > 0 ? { [event.fingerprint]: new Date(now.getTime() + days * 86400_000).toISOString() } : {};
            return {
              promptOutcomes: [...s.promptOutcomes, event].slice(-300),
              playbookPolicy: { ...s.playbookPolicy, cooldownUntilByFingerprint: { ...Object.fromEntries(running), ...added } },
            };
          }),
        applyMetaCoachPatch: (proposal) =>
          edit((s, now) => {
            const policy = s.playbookPolicy;
            const snapshot = { version: policy.version, savedAt: now.toISOString(), summary: proposal.reason.slice(0, 120), policy };
            return { playbookPolicy: applyBoundedPolicyPatch(policy, proposal, now), playbookSnapshots: [snapshot, ...s.playbookSnapshots].slice(0, 10) };
          }),
        rollbackPlaybookPolicy: (version) => {
          const { playbookSnapshots } = get();
          const match = version === undefined ? playbookSnapshots[0] : playbookSnapshots.find((x) => x.version === version);
          if (!match) return false;
          edit((s, now) => ({
            playbookPolicy: { ...match.policy, updatedAt: now.toISOString() },
            playbookSnapshots: s.playbookSnapshots.filter((x) => x !== match),
          }));
          return true;
        },
        recordCouncilSession: (session) => edit((s) => ({ councilSessions: [session, ...s.councilSessions.filter((c) => c.id !== session.id)].slice(0, 5) })),
        applyCouncilWorkflowProposal: (sessionId, proposalId) => {
          const proposal = get().councilSessions.find((c) => c.id === sessionId)?.proposals.find((p) => p.id === proposalId);
          if (!proposal) return null;
          const { livingWorkflows, toolRadar } = get();
          const applied = applyCouncilProposalToState(livingWorkflows, toolRadar, proposal);
          if (applied.nextWorkflows === livingWorkflows && applied.nextRadar === toolRadar) return applied.summary;
          edit((s, now) => ({
            livingWorkflows: applied.nextWorkflows,
            workflowSnapshots: [{ savedAt: now.toISOString(), summary: proposal.title.slice(0, 120), workflows: s.livingWorkflows }, ...s.workflowSnapshots].slice(0, 10),
            toolRadar: applied.nextRadar,
            councilSessions: s.councilSessions.map((c) =>
              c.id === sessionId ? { ...c, proposals: c.proposals.map((p) => (p.id === proposalId ? { ...p, applied: true } : p)) } : c
            ),
          }));
          return applied.summary;
        },
        rollbackLivingWorkflows: () => {
          const [latest, ...older] = get().workflowSnapshots;
          if (!latest) return false;
          edit(() => ({ livingWorkflows: latest.workflows, workflowSnapshots: older }));
          return true;
        },
        addEmergingTool: (tool) =>
          edit((s, now) => ({
            toolRadar: [{ ...tool, id: makeId('radar'), status: 'watching' as const, discoveredAt: now.toISOString(), discoveredBy: 'user' as const }, ...s.toolRadar].slice(0, 24),
          })),
        updateEmergingToolStatus: (toolId, status) => edit((s) => ({ toolRadar: s.toolRadar.map((t) => (t.id === toolId ? { ...t, status } : t)) })),

        // Optimizer
        saveGitHubContext: (username, repos) =>
          edit((s, now) => ({ githubContext: { username, lastSyncedAt: now.toISOString(), repos: [...s.githubContext.repos.filter((r) => r.id < 0), ...repos] } })),
        updateAdvisorConfig: (patch) => set((s) => ({ advisorConfig: { ...s.advisorConfig, ...patch } })),
        saveOptimizationReport: (report) =>
          edit((s) => ({ savedOptimizationReports: [report, ...s.savedOptimizationReports.filter((r) => r.id !== report.id)].slice(0, 6) })),
        toggleReportActionItem: (reportId, actionId) =>
          edit((s) => ({
            savedOptimizationReports: s.savedOptimizationReports.map((r) =>
              r.id === reportId ? { ...r, weeklyActionPlan: r.weeklyActionPlan.map((a) => (a.id === actionId ? { ...a, completed: !a.completed } : a)) } : r
            ),
          })),
        deleteOptimizationReport: (reportId) => edit((s) => ({ savedOptimizationReports: s.savedOptimizationReports.filter((r) => r.id !== reportId) })),

        // Whole-state changes
        importBackupState: (next) => {
          bumpDashboardStateEpoch();
          edit((s) => {
            const restored = normalizeDashboardState(next);
            // Backup files never contain the API key, so restoring one must not delete the key saved here.
            const { savedApiKey, rememberApiKeyLocally } = restored.advisorConfig.savedApiKey ? restored.advisorConfig : s.advisorConfig;
            return { ...restored, onboarded: true, advisorConfig: { ...restored.advisorConfig, savedApiKey, rememberApiKeyLocally } };
          });
        },
        resetAllData: () => {
          setSessionGeminiApiKey('');
          bumpDashboardStateEpoch();
          set((s) => ({ ...buildFreshState('ai_pro', 15, false), theme: s.theme }));
        },
      };
    },
    {
      name: STORAGE_KEY,
      version: 9,
      storage: dashboardStorage,
      migrate: (persisted) => normalizeDashboardState(persisted),
      merge: (persisted, current) => (persisted ? { ...current, ...normalizeDashboardState(persisted) } : current),
    }
  )
);

/** Subscribes to just these parts of the data, so a component does not render again when other parts change. */
export const useDashboardFields = <K extends keyof DashboardState>(...keys: K[]): Pick<DashboardState, K> =>
  useDashboardStore(useShallow((s) => Object.fromEntries(keys.map((key) => [key, s[key]])) as unknown as Pick<DashboardState, K>));

/** Remembers the given parts of the data, or all of it. Calling the result puts them back. */
export function undoPoint(...keys: Array<keyof DashboardState>): () => void {
  const before = useDashboardStore.getState();
  const saved: Partial<DashboardState> = keys.length > 0 ? Object.fromEntries(keys.map((key) => [key, before[key]])) : before;
  return () => {
    if (keys.length === 0) bumpDashboardStateEpoch();
    useDashboardStore.setState({ ...saved, stateUpdatedAt: new Date().toISOString() });
  };
}

/** Takes over what another tab saves, so this one does not overwrite it with an older copy. */
export function followOtherTabs(): () => void {
  const onStorage = (ev: StorageEvent) => {
    if (ev.key === STORAGE_KEY && ev.newValue) void useDashboardStore.persist.rehydrate();
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}

/** Explore without ever writing to the existing dashboard, even if the sample plan changes. */
export function previewDemo(): () => void {
  const previous = useDashboardStore.getState();
  const storage = useDashboardStore.persist.getOptions().storage;
  useDashboardStore.persist.setOptions({ storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
  previous.loadDemoProfile();
  return () => {
    bumpDashboardStateEpoch();
    useDashboardStore.setState(previous);
    useDashboardStore.persist.setOptions({ storage });
  };
}
