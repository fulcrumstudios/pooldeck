/**
 * Shared multi-provider telemetry normalizer used by `agy-bridge.mjs`, `pooldeck-mcp.mjs`, and Home service.
 * Adds TTL + in-flight deduplication + Stale-While-Revalidate + failure negative-caching around `agy usage --json`,
 * plus short-TTL discovery caching and in-flight deduplication for local Codex and Claude Code log scans.
 */
import os from 'node:os';
import path from 'node:path';
import { extractAgyUsageGroups } from '../../src/shared/agyUsageCore.mjs';
import { AGY_BIN, spawnStaticCli } from '../lib/subprocess.mjs';
import { isStalePoolPatch, mergeTelemetryPatch, readTelemetryState, sanitizePoolPatch } from '../lib/telemetryStore.mjs';
import { CODEX_LIVE_WINDOW_MS, readCodexTelemetry } from './codex.mjs';
import { readClaudeTelemetry } from './claude.mjs';

const AGY_TIMEOUT_MS = 10_000;
export const AGY_SOFT_TTL_MS = 25_000;
export const AGY_SWR_TTL_MS = 120_000;
export const AGY_FAILURE_TTL_MS = 30_000;
export const LOCAL_PROVIDER_TTL_MS = 10_000;
const LOCAL_PROVIDER_CACHE_MAX_ENTRIES = 16;

let agyCache = null;
let agyFailureCache = null;
let agyInFlight = null;
let agyCacheGeneration = 0;

const normalizeCacheKey = (dir) => {
  const resolved = path.resolve(dir);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

const isPastIso = (iso, nowMs) => {
  if (!iso) return false;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) && nowMs > ts;
};

function isCodexBoundaryCrossed(res, nowMs) {
  if (!res?.available) return false;
  if (isPastIso(res.exactPrimaryResetAt, nowMs) || isPastIso(res.exactWeeklyResetAt, nowMs)) return true;
  if (res.freshnessState === 'live' && res.observedAt) {
    const observedMs = Date.parse(res.observedAt);
    if (Number.isFinite(observedMs) && nowMs - observedMs > CODEX_LIVE_WINDOW_MS) return true;
  }
  return false;
}

function isClaudeBoundaryCrossed(res, nowMs) {
  if (!res?.available) return false;
  return isPastIso(res.estimatedPrimaryResetAt, nowMs) || isPastIso(res.estimatedWeeklyResetAt, nowMs);
}

function cloneProviderResult(res) {
  if (!res || typeof res !== 'object') return res;
  return Array.isArray(res.modelsObserved) ? { ...res, modelsObserved: [...res.modelsObserved] } : { ...res };
}

/**
 * Per-home-directory TTL + in-flight deduplication cache for local provider scans.
 * Never caches rejected reads, error payloads, or degraded scans that hit transient fs errors (e.g. EBUSY).
 */
function createLocalProviderCache({ ttlMs, resolveHome, readFn, isTimeBoundaryCrossed }) {
  const cache = new Map();
  const inFlight = new Map();

  return {
    async read({ homeDir, force = false } = {}) {
      const targetHome = resolveHome(homeDir);
      const key = normalizeCacheKey(targetHome);
      const nowMs = Date.now();

      if (!force) {
        const pending = inFlight.get(key);
        if (pending) return cloneProviderResult(await pending);

        const cached = cache.get(key);
        const age = cached ? nowMs - cached.at : Infinity;
        if (cached && age >= 0 && age < ttlMs && !isTimeBoundaryCrossed(cached.res, nowMs)) {
          return cloneProviderResult(cached.res);
        }
      }

      let hadReadError = false;
      const scan = readFn(targetHome, () => {
        hadReadError = true;
      });
      inFlight.set(key, scan);
      try {
        const res = await scan;
        if (inFlight.get(key) === scan) {
          if (!hadReadError && res && typeof res === 'object' && !res.error) {
            cache.delete(key);
            cache.set(key, { at: Date.now(), res });
            if (cache.size > LOCAL_PROVIDER_CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);
          } else {
            cache.delete(key);
          }
        }
        return cloneProviderResult(res);
      } catch (err) {
        if (inFlight.get(key) === scan) cache.delete(key);
        throw err;
      } finally {
        if (inFlight.get(key) === scan) inFlight.delete(key);
      }
    },
    reset() {
      cache.clear();
      inFlight.clear();
    },
  };
}

const codexProviderCache = createLocalProviderCache({
  ttlMs: LOCAL_PROVIDER_TTL_MS,
  resolveHome: (codexHome) => codexHome ?? path.join(os.homedir(), '.codex'),
  readFn: (codexHome, onReadError) => readCodexTelemetry({ codexHome, onReadError }),
  isTimeBoundaryCrossed: isCodexBoundaryCrossed,
});

const claudeProviderCache = createLocalProviderCache({
  ttlMs: LOCAL_PROVIDER_TTL_MS,
  resolveHome: (claudeHome) => claudeHome ?? path.join(os.homedir(), '.claude'),
  readFn: (claudeHome, onReadError) => readClaudeTelemetry({ claudeHome, onReadError }),
  isTimeBoundaryCrossed: isClaudeBoundaryCrossed,
});

export function resetAgyCache() {
  agyCache = null;
  agyFailureCache = null;
  agyInFlight = null;
  agyCacheGeneration += 1;
}

export function resetLocalProviderCaches() {
  codexProviderCache.reset();
  claudeProviderCache.reset();
}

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
    return { live: true, rawJson, poolsPatch, note: 'Live agy usage --json' };
  } catch {
    return notLive('Could not parse agy output');
  }
}

function runAgyUsageLive() {
  if (agyInFlight) return agyInFlight;
  const generation = agyCacheGeneration;
  const probe = queryAgyUsage()
    .then((res) => {
      if (generation === agyCacheGeneration) {
        if (res.live) {
          agyCache = { at: Date.now(), res };
          agyFailureCache = null;
        } else {
          agyFailureCache = { at: Date.now(), res };
        }
      }
      return res;
    })
    .finally(() => {
      if (agyInFlight === probe) agyInFlight = null;
    });
  agyInFlight = probe;
  return probe;
}

export async function tryFetchLiveAgyPools({ force = false } = {}) {
  if (process.env.POOLDECK_DISABLE_LIVE_AGY === '1') return notLive('Disabled via POOLDECK_DISABLE_LIVE_AGY=1');
  if (force) return runAgyUsageLive();

  const nowMs = Date.now();
  const cacheAge = agyCache ? nowMs - agyCache.at : Infinity;
  const failureAge = agyFailureCache ? nowMs - agyFailureCache.at : Infinity;
  const inFailureCooldown = agyFailureCache !== null && failureAge >= 0 && failureAge < AGY_FAILURE_TTL_MS;

  if (cacheAge >= 0 && cacheAge < AGY_SOFT_TTL_MS) return { ...agyCache.res, cached: true };
  if (cacheAge >= 0 && cacheAge < AGY_SWR_TTL_MS) {
    if (inFailureCooldown) return { ...agyCache.res, cached: true };
    void runAgyUsageLive();
    return { ...agyCache.res, cached: true, revalidating: true };
  }
  if (inFailureCooldown) return { ...agyFailureCache.res, cached: true };
  return runAgyUsageLive();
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
  force = false,
  forceAgy = false,
  forceLocal = false,
  persist = true,
  codexHome,
  claudeHome,
} = {}) {
  const skipLocalProviders = process.env.POOLDECK_DISABLE_LOCAL_PROVIDERS === '1';
  const bypassAgy = Boolean(force || forceAgy);
  const bypassLocal = Boolean(force || forceLocal);
  const [agyRes, codex, claude, existingState] = await Promise.all([
    refreshAgy ? tryFetchLiveAgyPools({ force: bypassAgy }) : notLive('cached'),
    skipLocalProviders ? null : codexProviderCache.read({ homeDir: codexHome, force: bypassLocal }),
    skipLocalProviders ? null : claudeProviderCache.read({ homeDir: claudeHome, force: bypassLocal }),
    readTelemetryState(),
  ]);

  const agyPoolsPatch = agyRes.poolsPatch && typeof agyRes.poolsPatch === 'object' ? agyRes.poolsPatch : null;
  const agyPoolIds = new Set(agyPoolsPatch ? Object.keys(agyPoolsPatch) : []);
  const poolsPatch = { ...agyPoolsPatch };
  const nowIso = new Date().toISOString();

  if (codex?.available) {
    const codexSampleIso = codex.observedAt || nowIso;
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
      lastVerifiedAt: codexSampleIso,
      // Keep the actual rollout sample timestamp so stale Codex logs never beat a newer manual/extension free reset
      lastUpdatedAt: codexSampleIso,
    };
  }

  if (claude?.available) {
    const existingClaude = existingState?.pools?.['claude-code'];
    const keepQuotaSource = Boolean(
      existingClaude &&
        (existingClaude.verifiedSource === 'extension_live' ||
          existingClaude.verifiedSource === 'screenshot_ocr' ||
          existingClaude.verifiedSource === 'gemini_self_audit' ||
          typeof existingClaude.primaryRemainingPct === 'number' ||
          typeof existingClaude.weeklyRemainingPct === 'number')
    );
    const claudeActivityIso = claude.lastActivityAt || nowIso;
    poolsPatch['claude-code'] = {
      name: 'Claude Code · Anthropic Direct',
      shortName: 'Claude Code',
      metering: 'dual_percent',
      observedApiActivityUsd5h: claude.observedApiActivityUsd5h,
      observedApiActivityUsd7d: claude.observedApiActivityUsd7d,
      recentSessions24h: claude.recentSessions24h,
      estimatedPrimaryResetAt: claude.estimatedPrimaryResetAt,
      estimatedWeeklyResetAt: claude.estimatedWeeklyResetAt,
      ...(keepQuotaSource ? {} : { verifiedSource: 'claude_local_activity', lastVerifiedAt: claudeActivityIso }),
      lastUpdatedAt: claudeActivityIso,
    };
  }

  // Clear stale depletion flags when fresh live telemetry confirms quota recovered (e.g. after a free reset)
  const clearedFlagsPatch = {};
  if (persist && existingState?.poolFlags) {
    for (const agyId of ['antigravity', 'antigravity-partner']) {
      const p = poolsPatch[agyId];
      const flag = existingState.poolFlags[agyId];
      if (
        p &&
        flag?.depleted &&
        Math.min(p.primaryRemainingPct ?? 100, p.weeklyRemainingPct ?? 100) > 0 &&
        Date.parse(nowIso) >= (Date.parse(flag.flaggedAt) || 0)
      ) {
        clearedFlagsPatch[agyId] = null;
      }
    }
    const codexFlag = existingState.poolFlags['openai-codex'];
    if (
      codex?.available &&
      !codex.rateLimitReached &&
      codexFlag?.depleted &&
      Math.min(codex.primaryRemainingPct ?? 100, codex.weeklyRemainingPct ?? 100) > 0 &&
      (Date.parse(codex.observedAt || '') || 0) >= (Date.parse(codexFlag.flaggedAt) || 0)
    ) {
      clearedFlagsPatch['openai-codex'] = null;
    }
  }

  const poolsToPersist = persist
    ? selectPoolsToPersist(poolsPatch, existingState, { agyPoolIds, agyCached: Boolean(agyRes.cached) })
    : {};
  const hasPoolsToPersist = Object.keys(poolsToPersist).length > 0;
  const hasClearedFlags = Object.keys(clearedFlagsPatch).length > 0;
  const state =
    hasPoolsToPersist || hasClearedFlags
      ? await mergeTelemetryPatch({
          ...(hasPoolsToPersist ? { pools: poolsToPersist } : {}),
          ...(hasClearedFlags ? { poolFlags: clearedFlagsPatch } : {}),
        })
      : existingState;
  return { collectedAt: nowIso, agyStatus: agyRes.live ? 'live_agy_cli' : agyRes.note, agyRawJson: agyRes.rawJson, codex, claude, poolsPatch, state };
}
