import { useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Coins,
  Cpu,
  ExternalLink,
  EyeOff,
  Film,
  FlaskConical,
  HardDrive,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Users,
  X,
} from 'lucide-react';
import { GOOGLE_CLAIM_CREDITS_URL } from '../data/plans';
import { BUILTIN_SPECS_FEED } from '../data/planNotices';
import type {
  CreditTranche,
  LiveCloudMonitoringSnapshot,
  PoolState,
} from '../types/dashboard';
import { computeCreditSummary } from '../utils/creditLedger';
import { formatUsdWhole, type PoolApiValueBreakdown } from '../utils/apiValueEstimator';
import { getPoolSunsetNotice } from '../utils/planRadar';
import { formatCountdown, formatGb, formatRelativeTime, getPoolResetInfo } from '../utils/resetTimers';
import { useNow } from '../hooks/useNow';
import { DualGauge } from './DualGauge';
import { ACCENT_STYLES, healthColorHex } from './ui/AccentStyles';

interface PoolCardProps {
  pool: PoolState;
  billingDayOfMonth: number;
  familySharingEnabled: boolean;
  creditTranches: CreditTranche[];
  monitoringSnapshot?: LiveCloudMonitoringSnapshot | null;
  driveLastSyncedAt?: string | null;
  matchedFeatureName?: string | null;
  apiValueBreakdown?: PoolApiValueBreakdown | null;
  /** Fixed clock override (tests/snapshots). Omit to use the card's own 1-second live clock. */
  now?: Date;
  highlighted?: boolean;
  onUpdatePercent: (primary: number, weekly?: number) => void;
  onUpdateNumeric: (used: number, secondaryUsed?: number) => void;
  onQuickAction: (delta: number, label: string) => void;
  onStartWindow: () => void;
  onSyncTimer: (hoursLeft: number, minutesLeft: number) => void;
  onRefreshPool: () => void;
  onResetNow: () => void;
  refreshing?: boolean;
  onSaveOverrides: (overrides: { limit?: number; visible?: boolean; customNotes?: string }) => void;
  onResetToDefault: () => void;
  onNavigateTab?: (tab: 'credits' | 'integrations') => void;
}

function getPoolIcon(pool: PoolState) {
  switch (pool.id) {
    case 'gemini-app':
    case 'notebooklm':
      return Cpu;
    case 'antigravity':
    case 'antigravity-partner':
    case 'jules':
    case 'gemini-cli':
      return Terminal;
    case 'google-flow':
      return Film;
    case 'cloud-credits':
    case 'topup-credits':
      return Coins;
    case 'google-one-storage':
      return HardDrive;
    default:
      return FlaskConical;
  }
}

export function PoolCard({
  pool,
  billingDayOfMonth,
  familySharingEnabled,
  creditTranches,
  monitoringSnapshot = null,
  driveLastSyncedAt = null,
  matchedFeatureName = null,
  apiValueBreakdown = null,
  now: nowOverride,
  highlighted = false,
  onUpdatePercent,
  onUpdateNumeric,
  onQuickAction,
  onStartWindow,
  onSyncTimer,
  onRefreshPool,
  onResetNow,
  refreshing = false,
  onSaveOverrides,
  onResetToDefault,
  onNavigateTab,
}: PoolCardProps) {
  const liveNow = useNow(1000);
  const now = nowOverride ?? liveNow;
  const [editing, setEditing] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [confirmRecalibrate, setConfirmRecalibrate] = useState(false);
  const [unlockManualStorage, setUnlockManualStorage] = useState(false);
  const [syncingTimer, setSyncingTimer] = useState(false);
  const [syncHours, setSyncHours] = useState('2');
  const [syncMinutes, setSyncMinutes] = useState('30');
  const [inlineTopUp, setInlineTopUp] = useState('1000');
  const [draftLimit, setDraftLimit] = useState(String(pool.limit));
  const [draftNotes, setDraftNotes] = useState(pool.customNotes ?? '');

  const styles = ACCENT_STYLES[pool.accent];
  const Icon = getPoolIcon(pool);
  const resetInfo = getPoolResetInfo(pool, billingDayOfMonth, now);
  const vault = pool.metering === 'cloud_vault' ? computeCreditSummary(creditTranches, now) : null;

  const primaryMs = resetInfo.primaryResetAt
    ? resetInfo.primaryResetAt.getTime() - now.getTime()
    : null;
  const secondaryMs = resetInfo.secondaryResetAt
    ? resetInfo.secondaryResetAt.getTime() - now.getTime()
    : null;

  const remainingNumeric = Math.max(0, Math.round((pool.limit - pool.used) * 100) / 100);
  const usedPct =
    pool.limit > 0 ? Math.min(100, Math.round((pool.used / pool.limit) * 100)) : 0;
  const numericRemainingPct = pool.limit > 0 ? Math.max(0, 100 - usedPct) : 100;
  const barHex = healthColorHex(numericRemainingPct, styles.hex);

  const isAgyVerified =
    pool.verifiedSource === 'agy_cli_live' || pool.verifiedSource === 'agy_cli_paste';
  const isCodexVerified = pool.verifiedSource === 'codex_local_live';
  const isClaudeActivity = pool.verifiedSource === 'claude_local_activity';
  const isExtensionVerified = pool.verifiedSource === 'extension_live';
  const isGeminiAuditVerified = pool.verifiedSource === 'gemini_self_audit';
  const isMcpVerified = pool.verifiedSource === 'mcp_bridge';
  const isScreenshotVerified = pool.verifiedSource === 'screenshot_ocr';
  const isDriveVerified = pool.metering === 'storage_gb' && Boolean(driveLastSyncedAt);
  const sunsetNotice = getPoolSunsetNotice(pool.id, BUILTIN_SPECS_FEED.notices, now);
  const isVerifiedLive =
    isAgyVerified ||
    isCodexVerified ||
    isClaudeActivity ||
    isExtensionVerified ||
    isGeminiAuditVerified ||
    isMcpVerified ||
    isScreenshotVerified ||
    isDriveVerified;

  const handleOpenEdit = () => {
    setDraftLimit(String(pool.limit));
    setDraftNotes(pool.customNotes ?? '');
    setConfirmRecalibrate(false);
    setEditing((v) => !v);
    if (!editing) setAdjustOpen(false);
  };

  const deterministicCadenceNote =
    pool.cadence === 'monthly_billing'
      ? `Auto-resets day ${billingDayOfMonth}`
      : pool.cadence === 'daily_utc'
        ? 'Auto-resets 00:00 UTC'
        : pool.cadence === 'rolling_5h_weekly'
          ? '5h & weekly auto-refill'
          : pool.cadence === 'rolling_24h'
            ? 'Auto-resets on 24h timer'
            : pool.cadence === 'pay_as_you_go'
              ? 'Persistent balance (no wipe)'
              : 'Persistent quota';

  const handleSaveEdit = () => {
    const parsedLimit = Number.parseFloat(draftLimit);
    onSaveOverrides({
      limit: !Number.isNaN(parsedLimit) && parsedLimit >= 0 ? parsedLimit : pool.limit,
      customNotes: draftNotes.trim(),
    });
    setEditing(false);
  };

  // Single concise reset string so it fits cleanly without ellipsis truncation
  const resetSummary = (() => {
    if (primaryMs !== null) {
      const shortPrimaryLabel =
        pool.cadence === 'rolling_5h_weekly'
          ? '5h'
          : pool.cadence === 'monthly_billing' || pool.cadence === 'daily_utc' || pool.cadence === 'rolling_24h'
            ? 'Resets'
            : pool.cadence === 'monthly_accumulating_12m'
              ? 'Next grant'
              : resetInfo.primaryLabel;
      const part1 = `${shortPrimaryLabel} ${formatCountdown(primaryMs, true)}`;
      if (secondaryMs !== null) {
        return `${part1} · Wk ${formatCountdown(secondaryMs, true)}`;
      }
      return part1;
    }
    if (secondaryMs !== null) {
      return `${resetInfo.primaryLabel} · Wk ${formatCountdown(secondaryMs, true)}`;
    }
    return resetInfo.primaryLabel;
  })();

  const hasAdjustableControls =
    pool.metering === 'dual_percent' ||
    pool.metering === 'numeric_credits' ||
    pool.metering === 'daily_tasks' ||
    pool.metering === 'daily_requests' ||
    pool.metering === 'storage_gb';

  return (
    <article
      id={`pool-card-${pool.id}`}
      className={`surface-card rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3.5 transition ${
        styles.borderGlow
      } ${
        highlighted || matchedFeatureName
          ? 'ring-2 ring-blue-500/75 shadow-lg shadow-blue-500/10'
          : ''
      }`}
    >
      <div className="space-y-3.5">
        {matchedFeatureName && (
          <div className="inline-flex items-center gap-1.5 rounded-full bg-blue-600/15 border border-blue-500/35 px-2.5 py-0.5 text-[10px] font-bold text-blue-600 dark:text-blue-400">
            Used by: {matchedFeatureName}
          </div>
        )}
        {sunsetNotice && (
          <div
            title={sunsetNotice.summary}
            className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/12 border border-amber-500/30 px-2.5 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300"
          >
            {sunsetNotice.isPastEffective
              ? `Wound down (${sunsetNotice.effectiveDate})`
              : `Winds down ${sunsetNotice.effectiveDate} · ${sunsetNotice.daysUntilEffective}d left`}
          </div>
        )}

        {/* Clean Header: Icon + Name + 1 Quiet Subtitle + Action Icons */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-xl border ${styles.badge}`}
            >
              <Icon className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-[13px] font-bold text-ink leading-snug">{pool.name}</h3>
              <div className="flex items-center gap-1.5 text-[11px] text-ink-muted mt-0.5">
                <Clock className="h-3 w-3 shrink-0 opacity-75" />
                <span className="font-mono-tabular whitespace-nowrap">{resetSummary}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={onRefreshPool}
              disabled={refreshing}
              title={
                pool.liveSyncSupport === 'official_api'
                  ? `Refresh ${pool.shortName} from live Google API`
                  : pool.liveSyncSupport === 'agy_cli'
                    ? `Refresh ${pool.shortName} from live agy CLI bridge`
                    : `Check ${pool.shortName} auto-reset timers`
              }
              aria-label={`Refresh ${pool.name}`}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted hover:text-blue-500 hover:bg-blue-500/10 disabled:opacity-50 transition cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin text-blue-500' : ''}`} />
            </button>
            <button
              type="button"
              onClick={handleOpenEdit}
              title="Customize limit & notes"
              aria-label={`Customize ${pool.name}`}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted hover:text-ink hover:bg-slate-500/10 transition cursor-pointer"
            >
              {editing ? <X className="h-3.5 w-3.5" /> : <SlidersHorizontal className="h-3.5 w-3.5" />}
            </button>
            <a
              href={pool.officialUrl}
              target="_blank"
              rel="noreferrer"
              title={`Open ${pool.officialUrlLabel}`}
              aria-label={`Open ${pool.officialUrlLabel}`}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted hover:text-ink hover:bg-slate-500/10 transition"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>

        {/* Inline Customize Drawer (only when gear clicked) */}
        {editing && (
          <div className="rounded-xl surface-elevated p-3 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-ink">Customize Pool</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onSaveOverrides({ visible: false });
                    setEditing(false);
                  }}
                  className="inline-flex items-center gap-1 text-ink-muted hover:text-rose-400 cursor-pointer"
                >
                  <EyeOff className="h-3 w-3" /> Hide
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onResetToDefault();
                    setEditing(false);
                  }}
                  className="text-blue-500 hover:underline cursor-pointer"
                >
                  Tier defaults
                </button>
              </div>
            </div>
            {pool.includedModels && pool.includedModels.length > 0 && (
              <div className="text-[11px] text-ink-muted">
                <strong className="text-ink-secondary">Includes:</strong>{' '}
                {pool.includedModels.join(', ')}
              </div>
            )}
            {pool.metering !== 'dual_percent' && pool.metering !== 'entitlement' && (
              <div>
                <label htmlFor={`limit-${pool.id}`} className="block text-[11px] text-ink-muted mb-1">
                  Custom Cap / Balance ({pool.unit})
                </label>
                <input
                  id={`limit-${pool.id}`}
                  name={`limit-${pool.id}`}
                  type="number"
                  min={0}
                  step="any"
                  value={draftLimit}
                  onChange={(e) => setDraftLimit(e.target.value)}
                  className="w-full rounded-lg border border-hairline bg-transparent px-2.5 py-1.5 font-mono-tabular text-ink focus:border-blue-500 focus:outline-none"
                />
              </div>
            )}
            <div>
              <label htmlFor={`notes-${pool.id}`} className="block text-[11px] text-ink-muted mb-1">
                Personal Note
              </label>
              <input
                id={`notes-${pool.id}`}
                name={`notes-${pool.id}`}
                type="text"
                value={draftNotes}
                placeholder="e.g., Reserved for evening coding sprints"
                onChange={(e) => setDraftNotes(e.target.value)}
                className="w-full rounded-lg border border-hairline bg-transparent px-2.5 py-1.5 text-ink focus:border-blue-500 focus:outline-none"
              />
            </div>

            {pool.metering !== 'entitlement' && pool.metering !== 'cloud_vault' && (
              <div className="pt-2 border-t border-hairline">
                {!confirmRecalibrate ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] text-ink-muted">
                      Pools refill automatically. Need to recalibrate?
                    </span>
                    <button
                      type="button"
                      onClick={() => setConfirmRecalibrate(true)}
                      className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[11px] font-semibold text-amber-600 dark:text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                    >
                      <RotateCcw className="h-3 w-3" /> Recalibrate Local Counter
                    </button>
                  </div>
                ) : (
                  <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 p-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-rose-500">
                      Reset local {pool.shortName} counter to full? (Does not affect Google)
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmRecalibrate(false)}
                        className="rounded px-2 py-0.5 text-[11px] text-ink-secondary hover:text-ink cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onResetNow();
                          setConfirmRecalibrate(false);
                          setEditing(false);
                        }}
                        className="rounded bg-rose-600 px-2.5 py-0.5 text-[11px] font-bold text-white hover:bg-rose-500 cursor-pointer"
                      >
                        Confirm Reset
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="rounded-lg px-2.5 py-1 text-ink-secondary hover:text-ink cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveEdit}
                className="rounded-lg bg-blue-600 px-3 py-1 font-semibold text-white hover:bg-blue-500 cursor-pointer"
              >
                Save
              </button>
            </div>
          </div>
        )}

        {/* HERO VISUALIZER BY METERING KIND — Clean, Spacious, Scannable */}
        {pool.metering === 'dual_percent' && (
          <>
            <DualGauge
              primaryRemainingPct={pool.primaryRemainingPct}
              weeklyRemainingPct={pool.weeklyRemainingPct}
              isWeeklyOnly={pool.cadence === 'weekly_only'}
              accent={pool.accent}
            />
            {pool.id === 'claude-code' &&
              typeof pool.observedApiActivityUsd7d === 'number' &&
              pool.observedApiActivityUsd7d > 0 && (
                <div className="rounded-lg surface-elevated border border-hairline px-2.5 py-1 flex items-center justify-between text-[11px] font-mono-tabular">
                  <span className="text-ink-muted">Local 7d API activity</span>
                  <span className="font-bold text-rose-500 dark:text-rose-300">
                    ${pool.observedApiActivityUsd7d.toFixed(2)}
                    {pool.recentSessions24h ? ` · ${pool.recentSessions24h} sess/24h` : ''}
                  </span>
                </div>
              )}
          </>
        )}

        {(pool.metering === 'numeric_credits' ||
          pool.metering === 'daily_tasks' ||
          pool.metering === 'daily_requests') && (
          <div className="space-y-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <div>
                <div className="font-mono-tabular text-2xl font-bold text-ink leading-none">
                  {pool.limit > 0
                    ? remainingNumeric.toLocaleString()
                    : pool.used.toLocaleString()}
                </div>
                <div className="text-xs text-ink-muted mt-1">
                  {pool.limit > 0
                    ? `${pool.unit} left of ${pool.limit.toLocaleString()}`
                    : pool.id === 'topup-credits'
                      ? 'Set purchased balance below'
                      : `${pool.unit} logged`}
                </div>
              </div>
              <div className="text-right">
                <div className="font-mono-tabular text-sm font-bold text-ink">
                  {pool.limit > 0 ? `${numericRemainingPct}% left` : '—'}
                </div>
                <div className="mt-0.5 text-[10px] text-ink-muted">
                  {deterministicCadenceNote}
                </div>
              </div>
            </div>

            <div className="h-2 w-full rounded-full surface-subtle overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${pool.limit > 0 ? numericRemainingPct : 0}%`,
                  backgroundColor: barHex,
                }}
              />
            </div>

            {pool.limit === 0 && pool.id === 'topup-credits' && (
              <div className="flex items-center gap-1.5 rounded-xl surface-elevated p-2">
                <input
                  id="inline-topup-balance"
                  name="inlineTopUpBalance"
                  aria-label="Set Top-Up AI Credits balance"
                  type="number"
                  min={0}
                  step={50}
                  value={inlineTopUp}
                  onChange={(e) => setInlineTopUp(e.target.value)}
                  className="w-full rounded-lg border border-hairline bg-transparent px-2.5 py-1 font-mono-tabular text-xs text-ink focus:border-amber-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    const n = Number.parseFloat(inlineTopUp);
                    if (!Number.isNaN(n) && n > 0) {
                      onSaveOverrides({ limit: n, visible: true });
                    }
                  }}
                  className="shrink-0 rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-400 cursor-pointer"
                >
                  Set Credits
                </button>
              </div>
            )}
          </div>
        )}

        {pool.metering === 'cloud_vault' && vault && (
          <div className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <div>
                <div className="font-mono-tabular text-2xl font-bold text-emerald-600 dark:text-emerald-400 leading-none">
                  ${vault.activeBalanceUsd.toFixed(2)}
                </div>
                <div className="text-xs text-ink-muted mt-1">
                  available · {vault.expiringSoonUsd > 0 ? `$${vault.expiringSoonUsd.toFixed(0)} <60d` : `$${vault.totalSpentUsd.toFixed(0)} spent`}
                </div>
              </div>
              {vault.unclaimedUsd > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigateTab?.('credits')}
                  className="rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-2 py-1 text-[11px] font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20 cursor-pointer"
                >
                  +${vault.unclaimedUsd.toFixed(0)} unclaimed
                </button>
              )}
            </div>

            {monitoringSnapshot && (
              <div className="flex items-center justify-between gap-2 text-[11px] text-ink-secondary">
                <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
                  <Activity className="h-3 w-3" />
                  Live 24h API
                </span>
                <span className="font-mono-tabular font-semibold text-ink">
                  {monitoringSnapshot.geminiApiRequests24h.toLocaleString()} Gemini ·{' '}
                  {monitoringSnapshot.vertexApiRequests24h.toLocaleString()} Vertex
                </span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              {vault.unclaimedUsd > 0 ? (
                <a
                  href={GOOGLE_CLAIM_CREDITS_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 py-1.5 px-2.5 text-xs font-bold text-white hover:bg-emerald-500 transition"
                >
                  Claim Credits
                  <ExternalLink className="h-3 w-3" />
                </a>
              ) : (
                <div
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/12 py-1.5 px-2.5 text-xs font-bold text-emerald-600 dark:text-emerald-400"
                  title="Monthly developer credits claimed and active in your vault"
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  Claimed
                </div>
              )}
              <button
                type="button"
                onClick={() => onNavigateTab?.('credits')}
                className="rounded-xl border border-hairline surface-elevated py-1.5 px-2.5 text-xs font-semibold text-ink hover:border-strong transition cursor-pointer"
              >
                Credit Vault →
              </button>
            </div>
          </div>
        )}

        {pool.metering === 'storage_gb' && (
          <div className="space-y-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <div>
                <div className="font-mono-tabular text-2xl font-bold text-ink leading-none">
                  {formatGb(Math.max(0, pool.limit - pool.used))}
                </div>
                <div className="text-xs text-ink-muted mt-1">
                  free of {formatGb(pool.limit)} ({formatGb(pool.used)} used)
                </div>
              </div>
              <span className="font-mono-tabular text-sm font-bold text-violet-600 dark:text-violet-400">
                {numericRemainingPct}% free
              </span>
            </div>

            <div className="h-2 w-full rounded-full surface-subtle overflow-hidden flex">
              {pool.storageBreakdownGb && pool.used > 0 ? (
                <>
                  <div
                    className="h-full bg-blue-500"
                    style={{
                      width: `${Math.min(100, (pool.storageBreakdownGb.drive / Math.max(1, pool.limit)) * 100)}%`,
                    }}
                    title={`Drive: ${formatGb(pool.storageBreakdownGb.drive)}`}
                  />
                  <div
                    className="h-full bg-violet-500"
                    style={{
                      width: `${Math.min(100, (pool.storageBreakdownGb.photos / Math.max(1, pool.limit)) * 100)}%`,
                    }}
                    title={`Photos: ${formatGb(pool.storageBreakdownGb.photos)}`}
                  />
                  <div
                    className="h-full bg-rose-400"
                    style={{
                      width: `${Math.min(100, (pool.storageBreakdownGb.gmail / Math.max(1, pool.limit)) * 100)}%`,
                    }}
                    title={`Gmail: ${formatGb(pool.storageBreakdownGb.gmail)}`}
                  />
                </>
              ) : (
                <div
                  className="h-full bg-violet-500 transition-all duration-300"
                  style={{ width: `${usedPct}%` }}
                />
              )}
            </div>

            {pool.storageBreakdownGb && pool.used > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-muted">
                <span className="inline-flex items-center gap-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-blue-500" />
                  Drive {formatGb(pool.storageBreakdownGb.drive)}
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-violet-500" />
                  Photos {formatGb(pool.storageBreakdownGb.photos)}
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
                  Gmail {formatGb(pool.storageBreakdownGb.gmail)}
                </span>
              </div>
            )}
          </div>
        )}

        {pool.metering === 'entitlement' && pool.entitlements && (
          <div className="space-y-1.5">
            {pool.entitlements.map((ent) => (
              <div
                key={ent.id}
                className="flex items-center gap-2 text-xs"
              >
                {ent.available ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                ) : (
                  <Lock className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                )}
                <span className={`truncate ${ent.available ? 'text-ink font-medium' : 'text-ink-muted'}`}>
                  {ent.name}
                </span>
              </div>
            ))}
          </div>
        )}

        {apiValueBreakdown && apiValueBreakdown.monthlyCeilingUsd > 0 && (
          <div
            className="rounded-xl border border-amber-500/30 bg-amber-500/8 px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
            title={`${apiValueBreakdown.cardSubline} · ${apiValueBreakdown.basisNote}`}
          >
            <span className="font-semibold text-amber-700 dark:text-amber-300 truncate">
              {apiValueBreakdown.cardHeadline}
            </span>
            <span className="shrink-0 font-mono-tabular font-bold text-ink-secondary">
              {formatUsdWhole(apiValueBreakdown.monthlyCeilingUsd)}/mo
            </span>
          </div>
        )}

        {pool.customNotes && (
          <p className="rounded-lg surface-subtle px-2.5 py-1.5 text-[11px] text-ink-secondary">
            {pool.customNotes}
          </p>
        )}

        {/* Collapsible Adjust Drawer (sliders, timer sync, quick log chips — tucked away by default!) */}
        {adjustOpen && hasAdjustableControls && (
          <div className="rounded-xl surface-elevated p-3 space-y-2.5 text-xs border border-hairline">
            {pool.metering === 'dual_percent' && (
              <>
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-ink-muted">
                    Match {pool.cadence === 'weekly_only' ? 'Weekly' : '5h'} Remaining %
                  </span>
                  <div className="flex items-center gap-1.5">
                    {pool.rollingWindowHours > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          if (primaryMs !== null && primaryMs > 0) {
                            const totalMin = Math.round(primaryMs / 60_000);
                            setSyncHours(String(Math.floor(totalMin / 60)));
                            setSyncMinutes(String(totalMin % 60));
                          } else {
                            setSyncHours(String(pool.rollingWindowHours));
                            setSyncMinutes('0');
                          }
                          setSyncingTimer((v) => !v);
                        }}
                        className="inline-flex items-center gap-1 rounded-md surface-subtle px-2 py-0.5 font-semibold text-blue-500 hover:bg-blue-500/15 cursor-pointer"
                      >
                        <Clock className="h-2.5 w-2.5" /> Sync Timer
                      </button>
                    )}
                    {pool.rollingWindowHours > 0 && !pool.windowStartedAt && (
                      <button
                        type="button"
                        onClick={onStartWindow}
                        className="inline-flex items-center gap-1 rounded-md bg-blue-500/15 px-1.5 py-0.5 font-medium text-blue-500 hover:bg-blue-500/25 cursor-pointer"
                      >
                        <Play className="h-2.5 w-2.5" /> Start 5h
                      </button>
                    )}
                  </div>
                </div>

                {syncingTimer && pool.rollingWindowHours > 0 && (
                  <div className="rounded-lg border border-blue-500/30 bg-blue-500/8 p-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="text-ink-secondary font-medium">Resets in:</span>
                    <div className="flex items-center gap-1.5">
                      <input
                        id={`sync-h-${pool.id}`}
                        name={`syncHours-${pool.id}`}
                        aria-label={`${pool.name} hours until reset`}
                        type="number"
                        min={0}
                        max={pool.rollingWindowHours}
                        value={syncHours}
                        onChange={(e) => setSyncHours(e.target.value)}
                        className="w-11 rounded border border-hairline surface-card px-1.5 py-0.5 text-center font-mono-tabular text-ink focus:border-blue-500 focus:outline-none"
                      />
                      <span className="text-ink-muted">h</span>
                      <input
                        id={`sync-m-${pool.id}`}
                        name={`syncMinutes-${pool.id}`}
                        aria-label={`${pool.name} minutes until reset`}
                        type="number"
                        min={0}
                        max={59}
                        value={syncMinutes}
                        onChange={(e) => setSyncMinutes(e.target.value)}
                        className="w-11 rounded border border-hairline surface-card px-1.5 py-0.5 text-center font-mono-tabular text-ink focus:border-blue-500 focus:outline-none"
                      />
                      <span className="text-ink-muted">m</span>
                      <button
                        type="button"
                        onClick={() => {
                          onSyncTimer(
                            Math.max(0, Number(syncHours) || 0),
                            Math.max(0, Number(syncMinutes) || 0)
                          );
                          setSyncingTimer(false);
                        }}
                        className="rounded bg-blue-600 px-2 py-0.5 font-bold text-white hover:bg-blue-500 cursor-pointer"
                      >
                        Set
                      </button>
                    </div>
                  </div>
                )}

                <input
                  id={`primary-slider-${pool.id}`}
                  name={`primary-slider-${pool.id}`}
                  type="range"
                  aria-label={`${pool.name} primary remaining percentage`}
                  min={0}
                  max={100}
                  step={1}
                  value={pool.primaryRemainingPct}
                  onChange={(e) => onUpdatePercent(Number(e.target.value))}
                  className="pool-slider w-full"
                />

                {pool.cadence !== 'weekly_only' && (
                  <div className="pt-1">
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <label htmlFor={`weekly-slider-${pool.id}`} className="text-ink-muted">
                        Weekly Cap Remaining
                      </label>
                      <span className="font-mono-tabular text-ink-secondary">
                        {pool.weeklyRemainingPct}%
                      </span>
                    </div>
                    <input
                      id={`weekly-slider-${pool.id}`}
                      name={`weekly-slider-${pool.id}`}
                      type="range"
                      aria-label={`${pool.name} weekly remaining percentage`}
                      min={0}
                      max={100}
                      step={1}
                      value={pool.weeklyRemainingPct}
                      onChange={(e) =>
                        onUpdatePercent(pool.primaryRemainingPct, Number(e.target.value))
                      }
                      className="pool-slider w-full"
                    />
                  </div>
                )}
              </>
            )}

            {(pool.metering === 'numeric_credits' ||
              pool.metering === 'daily_tasks' ||
              pool.metering === 'daily_requests') &&
              pool.limit > 0 && (
                <>
                  <div className="flex items-center gap-2.5">
                    <input
                      id={`numeric-slider-${pool.id}`}
                      name={`numeric-slider-${pool.id}`}
                      type="range"
                      aria-label={`${pool.name} used amount`}
                      min={0}
                      max={pool.limit}
                      step={pool.limit >= 5000 ? 10 : 1}
                      value={Math.min(pool.used, pool.limit)}
                      onChange={(e) => onUpdateNumeric(Number(e.target.value))}
                      className="pool-slider flex-1"
                    />
                    <span className="font-mono-tabular text-[11px] text-ink-muted whitespace-nowrap shrink-0">
                      {pool.used.toLocaleString()} used
                    </span>
                  </div>

                  {pool.secondaryLimit !== undefined && (
                    <div className="flex items-center justify-between text-xs pt-1">
                      <span className="text-ink-secondary">
                        Concurrent slots ({pool.secondaryUsed ?? 0} / {pool.secondaryLimit})
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateNumeric(pool.used, Math.max(0, (pool.secondaryUsed ?? 0) - 1))
                          }
                          className="h-6 w-6 rounded-md border border-hairline font-mono-tabular font-bold text-ink hover:border-strong cursor-pointer"
                        >
                          -
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateNumeric(
                              pool.used,
                              Math.min(pool.secondaryLimit ?? 60, (pool.secondaryUsed ?? 0) + 1)
                            )
                          }
                          className="h-6 w-6 rounded-md border border-hairline font-mono-tabular font-bold text-ink hover:border-strong cursor-pointer"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}

            {pool.metering === 'storage_gb' && (
              <div className="space-y-2">
                {isDriveVerified && !unlockManualStorage ? (
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                      Synced from Google Drive API
                    </span>
                    <button
                      type="button"
                      onClick={() => setUnlockManualStorage(true)}
                      className="text-ink-muted hover:text-ink underline cursor-pointer"
                    >
                      Unlock manual slider
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <input
                      id={`storage-slider-${pool.id}`}
                      name={`storage-slider-${pool.id}`}
                      type="range"
                      aria-label="Storage used GB"
                      min={0}
                      max={pool.limit}
                      step={pool.limit >= 1024 ? 20 : 1}
                      value={Math.min(pool.used, pool.limit)}
                      onChange={(e) => onUpdateNumeric(Number(e.target.value))}
                      className="pool-slider flex-1"
                    />
                    <button
                      type="button"
                      onClick={() => onNavigateTab?.('integrations')}
                      className="shrink-0 text-[11px] font-semibold text-violet-500 hover:underline cursor-pointer"
                    >
                      Drive Sync
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Quick-log buttons inside Adjust drawer */}
            {pool.quickActions.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-2 border-t border-hairline">
                {pool.quickActions.map((qa) => (
                  <button
                    key={qa.id}
                    type="button"
                    title={qa.hint}
                    onClick={() => onQuickAction(qa.delta, qa.label)}
                    className="rounded-lg border border-hairline surface-card px-2 py-1 text-[11px] font-medium text-ink-secondary hover:text-ink hover:border-strong active:scale-[0.98] transition cursor-pointer"
                  >
                    {qa.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Single Quiet Footer Row: 1 Verification Indicator + Optional Adjust Toggle */}
      <div className="pt-2.5 border-t border-hairline flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-2 min-w-0">
          {isAgyVerified ? (
            <button
              type="button"
              onClick={() => onNavigateTab?.('integrations')}
              title={`Synced via official agy CLI (${formatRelativeTime(pool.lastVerifiedAt, now)})`}
              className="inline-flex items-center gap-1 font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer truncate"
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              Live Verified (agy CLI)
            </button>
          ) : isDriveVerified ? (
            <button
              type="button"
              onClick={() => onNavigateTab?.('integrations')}
              title="Synced via Google Drive API"
              className="inline-flex items-center gap-1 font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer truncate"
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              Live Verified (Drive API)
            </button>
          ) : isCodexVerified ? (
            <button
              type="button"
              onClick={() => onNavigateTab?.('integrations')}
              title={`Synced locally from ~/.codex/sessions (${formatRelativeTime(pool.lastVerifiedAt, now)})`}
              className="inline-flex items-center gap-1 font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer truncate"
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              {pool.freshnessState === 'reset_expected'
                ? 'Codex · Reset Expected'
                : 'Live Verified (Codex)'}
            </button>
          ) : isClaudeActivity ? (
            <button
              type="button"
              onClick={() => onNavigateTab?.('integrations')}
              title={`Local Claude Code activity observed (${formatRelativeTime(pool.lastVerifiedAt, now)}) — match % at claude.ai/settings/usage`}
              className="inline-flex items-center gap-1 font-semibold text-rose-500 dark:text-rose-300 hover:underline cursor-pointer truncate"
            >
              <Activity className="h-3.5 w-3.5 shrink-0" />
              Local Activity (Claude)
            </button>
          ) : isExtensionVerified ? (
            <button
              type="button"
              onClick={() => onNavigateTab?.('integrations')}
              title={`Captured by PoolDeck Chrome Extension (${formatRelativeTime(pool.lastVerifiedAt, now)})`}
              className="inline-flex items-center gap-1 font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer truncate"
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              Live Verified (Extension)
            </button>
          ) : isGeminiAuditVerified ? (
            <button
              type="button"
              onClick={() => onNavigateTab?.('integrations')}
              title={`Verified via Ask My Gemini (${formatRelativeTime(pool.lastVerifiedAt, now)})`}
              className="inline-flex items-center gap-1 font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer truncate"
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              Verified via My Gemini
            </button>
          ) : isMcpVerified ? (
            <button
              type="button"
              onClick={() => onNavigateTab?.('integrations')}
              title={`Synced via Local MCP Hub (${formatRelativeTime(pool.lastVerifiedAt, now)})`}
              className="inline-flex items-center gap-1 font-semibold text-violet-600 dark:text-violet-400 hover:underline cursor-pointer truncate"
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              Live Verified (MCP)
            </button>
          ) : isScreenshotVerified ? (
            <span className="inline-flex items-center gap-1 font-semibold text-blue-500 truncate">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              Screenshot Synced
            </span>
          ) : pool.liveSyncSupport === 'agy_cli' ? (
            <button
              type="button"
              onClick={() => onNavigateTab?.('integrations')}
              className="inline-flex items-center gap-1 font-semibold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer truncate"
            >
              <Terminal className="h-3 w-3 shrink-0" />
              Sync via agy CLI
            </button>
          ) : pool.liveSyncSupport === 'official_api' ? (
            <button
              type="button"
              onClick={() => onNavigateTab?.('integrations')}
              className="inline-flex items-center gap-1 font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer truncate"
            >
              Live API available
            </button>
          ) : pool.metering !== 'entitlement' ? (
            <span className="text-ink-muted truncate">Manual estimate</span>
          ) : (
            <span className="text-ink-muted truncate">{pool.tierHighlight}</span>
          )}

          {familySharingEnabled && pool.sharing === 'family_shared' && (
            <span
              title={pool.sharingNote}
              className="inline-flex items-center gap-0.5 text-[10px] text-amber-600 dark:text-amber-400 shrink-0"
            >
              <Users className="h-3 w-3" />
            </span>
          )}
        </div>

        {hasAdjustableControls && (
          <button
            type="button"
            onClick={() => setAdjustOpen((v) => !v)}
            aria-expanded={adjustOpen}
            className="inline-flex items-center gap-1 font-semibold text-ink-secondary hover:text-ink cursor-pointer shrink-0"
          >
            {isVerifiedLive ? 'Manual' : 'Adjust'}
            {adjustOpen ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </button>
        )}
      </div>
    </article>
  );
}
