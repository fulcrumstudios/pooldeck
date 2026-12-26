/**
 * Shared multi-provider telemetry normalizer used by `agy-bridge.mjs`, `pooldeck-mcp.mjs`, and Home service.
 * Adds TTL + in-flight deduplication + Stale-While-Revalidate caching around `agy usage --json`.
 */
import { extractAgyUsageGroups } from '../../src/shared/agyUsageCore.mjs';
import { AGY_BIN, spawnStaticCli } from '../lib/subprocess.mjs';
import { isStalePoolPatch, mergeTelemetryPatch, readTelemetryState, sanitizePoolPatch } from '../lib/telemetryStore.mjs';
import { readCodexTelemetry } from './codex.mjs';
import { readClaudeTelemetry } from './claude.mjs';

const AGY_TIMEOUT_MS = 10_000;
const AGY_SOFT_TTL_MS = 25_000;
const AGY_SWR_TTL_MS = 120_000;

let agyCache = null;
let agyInFlight = null;

export function parseAgyUsageJson(rawJson, now = new Date()) {
  const groups = extractAgyUsageGroups(JSON.parse(rawJson)) ?? [];
  const nowIso = now.toISOString();
  return Object.fromEntries(
    groups.map((grp) => [
      grp.poolId,
      {
        primaryRemainingPct: grp.fiveHourRemainingPct,
        weeklyRemainingPct: grp.weeklyRemainingPct,
        exactPrimaryResetAt: grp.fiveHourResetAt,
        exactWeeklyResetAt: grp.weeklyResetAt,
        verifiedSource: 'agy_cli_live',
        freshnessState: 'live',
        lastVerifiedAt: nowIso,
        lastUpdatedAt: nowIso,
      },
    ])
  );
}

const notLive = (note) => ({ live: false, rawJson: null, poolsPatch: null, note });

/** Never rejects: a missing, slow, or unreadable CLI just means there is no live reading. */
async function queryAgyUsage() {
  let rawJson;
  try {
    rawJson = await spawnStaticCli(AGY_BIN, ['usage', '--json'], { timeoutMs: AGY_TIMEOUT_MS });
  } catch {
    return notLive('agy CLI unavailable; using cached state');
  }
  try {
    const poolsPatch = parseAgyUsageJson(rawJson);
    if (Object.keys(poolsPatch).length === 0) return notLive('No groups in agy output');
    const res = { live: true, rawJson, poolsPatch, note: 'Live agy usage --json' };
    agyCache = { at: Date.now(), res };
    return res;
  } catch {
    return notLive('Could not parse agy output');
  }
}

function runAgyUsageLive() {
  agyInFlight ??= queryAgyUsage().finally(() => {
    agyInFlight = null;
  });
  return agyInFlight;
}

export async function tryFetchLiveAgyPools({ force = false } = {}) {
  if (process.env.POOLDECK_DISABLE_LIVE_AGY === '1') return notLive('Disabled via POOLDECK_DISABLE_LIVE_AGY=1');
  const age = agyCache ? Date.now() - agyCache.at : Infinity;
  if (force || age >= AGY_SWR_TTL_MS) return runAgyUsageLive();
  if (age < AGY_SOFT_TTL_MS) return { ...agyCache.res, cached: true };
  void runAgyUsageLive();
  return { ...agyCache.res, cached: true, revalidating: true };
}

const PROVIDER_METADATA_FIELDS = ['name', 'shortName', 'metering'];

function hasMetadataDiff(existing, clean) {
  return PROVIDER_METADATA_FIELDS.some((field) => clean[field] !== undefined && existing[field] !== clean[field]);
}

function isCachedAgyPoolPersisted(poolId, existing, patch) {
  if (!existing || typeof existing !== 'object') return false;
  const clean = sanitizePoolPatch(poolId, patch);
  if (!clean) return true;
  if (isStalePoolPatch(existing, clean)) return true;
  return (
    existing.verifiedSource === clean.verifiedSource &&
    existing.lastVerifiedAt === clean.lastVerifiedAt &&
    Boolean(existing.quotaObservedAt)
  );
}

function isCodexPoolUnchanged(existing, patch) {
  if (!existing || typeof existing !== 'object') return false;
  const clean = sanitizePoolPatch('openai-codex', patch);
  if (!clean) return true;
  if (isStalePoolPatch(existing, clean)) return !hasMetadataDiff(existing, clean);
  return (
    !hasMetadataDiff(existing, clean) &&
    existing.primaryRemainingPct === clean.primaryRemainingPct &&
    existing.weeklyRemainingPct === clean.weeklyRemainingPct &&
    (existing.exactPrimaryResetAt ?? null) === (clean.exactPrimaryResetAt ?? null) &&
    (existing.exactWeeklyResetAt ?? null) === (clean.exactWeeklyResetAt ?? null) &&
    existing.verifiedSource === clean.verifiedSource &&
    (existing.freshnessState ?? null) === (clean.freshnessState ?? null) &&
    (existing.subscriptionLabel ?? null) === (clean.subscriptionLabel ?? null) &&
    (existing.lastVerifiedAt ?? null) === (clean.lastVerifiedAt ?? null) &&
    Boolean(existing.quotaObservedAt)
  );
}

function isClaudePoolUnchanged(existing, patch) {
  if (!existing || typeof existing !== 'object') return false;
  const clean = sanitizePoolPatch('claude-code', patch);
  if (!clean) return true;
  if (hasMetadataDiff(existing, clean)) return false;
  if (
    existing.observedApiActivityUsd5h !== clean.observedApiActivityUsd5h ||
    existing.observedApiActivityUsd7d !== clean.observedApiActivityUsd7d ||
    existing.recentSessions24h !== clean.recentSessions24h ||
    (existing.estimatedPrimaryResetAt ?? null) !== (clean.estimatedPrimaryResetAt ?? null) ||
    (existing.estimatedWeeklyResetAt ?? null) !== (clean.estimatedWeeklyResetAt ?? null)
  ) {
    return false;
  }
  if ('verifiedSource' in clean && (existing.verifiedSource ?? null) !== (clean.verifiedSource ?? null)) return false;
  if ('lastVerifiedAt' in clean && (existing.lastVerifiedAt ?? null) !== (clean.lastVerifiedAt ?? null)) return false;
  return true;
}

/**
 * Filters out pools whose stored readings already match the incoming patch so cached polls skip the lock+read+write
 * cycle. Always persists first-time state creation (`!existingState.updatedAt`) and fresh live `agy` probes
 * (`!agyCached`) so `quotaObservedAt` keeps advancing past lapsed depletion flags (`planState.mjs`).
 */
function selectPoolsToPersist(poolsPatch, existingState, { agyPoolIds, agyCached }) {
  const entries = Object.entries(poolsPatch);
  if (entries.length === 0) return {};
  if (!existingState?.updatedAt) return poolsPatch;

  const existingPools = existingState.pools ?? {};
  const toPersist = {};
  for (const [poolId, patch] of entries) {
    const existing = existingPools[poolId];
    if (agyPoolIds.has(poolId)) {
      if (!agyCached || !isCachedAgyPoolPersisted(poolId, existing, patch)) toPersist[poolId] = patch;
      continue;
    }
    if (poolId === 'openai-codex') {
      if (!isCodexPoolUnchanged(existing, patch)) toPersist[poolId] = patch;
      continue;
    }
    if (poolId === 'claude-code') {
      if (!isClaudePoolUnchanged(existing, patch)) toPersist[poolId] = patch;
      continue;
    }
    toPersist[poolId] = patch;
  }
  return toPersist;
}

export async function collectMultiProviderTelemetry({
  refreshAgy = true,
  forceAgy = false,
  persist = true,
  codexHome,
  claudeHome,
} = {}) {
  const skipLocalProviders = process.env.POOLDECK_DISABLE_LOCAL_PROVIDERS === '1';
  const [agyRes, codex, claude, existingState] = await Promise.all([
    refreshAgy ? tryFetchLiveAgyPools({ force: forceAgy }) : notLive('cached'),
    skipLocalProviders ? null : readCodexTelemetry({ codexHome }),
    skipLocalProviders ? null : readClaudeTelemetry({ claudeHome }),
    readTelemetryState(),
  ]);

  const agyPoolsPatch = agyRes.poolsPatch && typeof agyRes.poolsPatch === 'object' ? agyRes.poolsPatch : null;
  const agyPoolIds = new Set(agyPoolsPatch ? Object.keys(agyPoolsPatch) : []);
  const poolsPatch = { ...agyPoolsPatch };
  const nowIso = new Date().toISOString();

  if (codex?.available) {
    poolsPatch['openai-codex'] = {
      name: 'OpenAI Codex · GPT-6.3-Astra',
      shortName: 'Codex Astra',
      metering: 'dual_percent',
      primaryRemainingPct: codex.primaryRemainingPct,
      weeklyRemainingPct: codex.weeklyRemainingPct,
      exactPrimaryResetAt: codex.exactPrimaryResetAt,
      exactWeeklyResetAt: codex.exactWeeklyResetAt,
      verifiedSource: 'codex_local_live',
      freshnessState: codex.freshnessState,
      subscriptionLabel: codex.subscriptionLabel,
      lastVerifiedAt: codex.observedAt,
      lastUpdatedAt: nowIso,
    };
  }

  if (claude?.available) {
    const existingClaude = existingState?.pools?.['claude-code'];
    const keepExtensionSource = existingClaude?.verifiedSource === 'extension_live';
    poolsPatch['claude-code'] = {
      name: 'Claude Code · Anthropic Direct',
      shortName: 'Claude Code',
      metering: 'dual_percent',
      observedApiActivityUsd5h: claude.observedApiActivityUsd5h,
      observedApiActivityUsd7d: claude.observedApiActivityUsd7d,
      recentSessions24h: claude.recentSessions24h,
      estimatedPrimaryResetAt: claude.estimatedPrimaryResetAt,
      estimatedWeeklyResetAt: claude.estimatedWeeklyResetAt,
      ...(keepExtensionSource ? {} : { verifiedSource: 'claude_local_activity', lastVerifiedAt: claude.lastActivityAt }),
      lastUpdatedAt: nowIso,
    };
  }

  const poolsToPersist = persist
    ? selectPoolsToPersist(poolsPatch, existingState, { agyPoolIds, agyCached: Boolean(agyRes.cached) })
    : {};
  const state = Object.keys(poolsToPersist).length > 0 ? await mergeTelemetryPatch({ pools: poolsToPersist }) : existingState;
  return { collectedAt: nowIso, agyStatus: agyRes.live ? 'live_agy_cli' : agyRes.note, agyRawJson: agyRes.rawJson, codex, claude, poolsPatch, state };
}
