import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { withFileLock, writeFileAtomicUnlocked } from './atomicJson.mjs';

const SENSITIVE_KEY_RE = /(api[_-]?key|token|secret|password|authorization|cookie|credential)/i;
const MAX_STATE_BYTES = 128 * 1024;
const FRESHNESS_TIE_MS = 1000;

/** Local CLI readers are authoritative over browser/DOM observers when sample times tie. */
const AUTHORITATIVE_SOURCES = new Set(['agy_cli_live', 'codex_local_live', 'claude_local_activity']);
/** Fields that describe a usage *measurement*; stale patches may only touch the remaining metadata. */
const POOL_METADATA_FIELDS = ['id', 'name', 'shortName', 'metering', 'officialUrl', 'visible', 'unit'];

export function getTelemetryStatePath() {
  const custom = process.env.POOLDECK_STATE_FILE?.trim();
  if (custom) return path.resolve(custom);
  return path.join(os.homedir(), '.pooldeck', 'live-state.json');
}

export function scrubSecretsDeep(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    // Strip obvious Google API key / GitHub PAT patterns even inside free-text notes
    return value
      .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]')
      .replace(/gh[pousr]_[0-9A-Za-z_]{20,}/g, '[REDACTED_GH_TOKEN]')
      .replace(/github_pat_[0-9A-Za-z_]{20,}/g, '[REDACTED_GH_TOKEN]')
      .slice(0, 2000);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 80).map((item) => scrubSecretsDeep(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(k)) continue;
      out[k] = scrubSecretsDeep(v, depth + 1);
    }
    return out;
  }
  return undefined;
}

function clamp(n, min, max) {
  if (typeof n !== 'number' || Number.isNaN(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export function createEmptyTelemetryState() {
  return {
    schemaVersion: 2,
    updatedAt: null,
    selectedTier: 'ai_ultra_20x',
    billingDayOfMonth: 15,
    pools: {},
    creditVault: {
      activeBalanceUsd: 0,
      unclaimedUsd: 0,
      expiringSoonUsd: 0,
      currentMonthClaimed: false,
    },
    poolFlags: {},
    agentLogs: [],
  };
}

export function sanitizePoolPatch(poolId, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const clean = { id: String(poolId) };
  if (typeof raw.name === 'string') clean.name = raw.name.slice(0, 80);
  if (typeof raw.shortName === 'string') clean.shortName = raw.shortName.slice(0, 48);
  if (typeof raw.metering === 'string') clean.metering = raw.metering.slice(0, 32);
  if (typeof raw.officialUrl === 'string' && /^https?:\/\//i.test(raw.officialUrl)) {
    clean.officialUrl = raw.officialUrl.slice(0, 256);
  }
  if (typeof raw.visible === 'boolean') clean.visible = raw.visible;
  if (typeof raw.unit === 'string') clean.unit = raw.unit.slice(0, 24);
  if (typeof raw.primaryRemainingPct === 'number') {
    clean.primaryRemainingPct = Math.round(clamp(raw.primaryRemainingPct, 0, 100));
  }
  if (typeof raw.weeklyRemainingPct === 'number') {
    clean.weeklyRemainingPct = Math.round(clamp(raw.weeklyRemainingPct, 0, 100));
  }
  if (typeof raw.used === 'number') {
    clean.used = Math.round(clamp(raw.used, 0, 1_000_000) * 100) / 100;
  }
  if (typeof raw.limit === 'number') {
    clean.limit = Math.round(clamp(raw.limit, 0, 1_000_000) * 100) / 100;
  }
  if (typeof raw.exactPrimaryResetAt === 'string' || raw.exactPrimaryResetAt === null) {
    clean.exactPrimaryResetAt = raw.exactPrimaryResetAt;
  }
  if (typeof raw.exactWeeklyResetAt === 'string' || raw.exactWeeklyResetAt === null) {
    clean.exactWeeklyResetAt = raw.exactWeeklyResetAt;
  }
  if (typeof raw.verifiedSource === 'string' || raw.verifiedSource === null) {
    clean.verifiedSource = raw.verifiedSource;
  }
  if (typeof raw.freshnessState === 'string') {
    clean.freshnessState = raw.freshnessState.slice(0, 24);
  }
  if (typeof raw.subscriptionLabel === 'string') {
    clean.subscriptionLabel = raw.subscriptionLabel.slice(0, 64);
  }
  if (typeof raw.observedApiActivityUsd7d === 'number') {
    clean.observedApiActivityUsd7d = Math.round(clamp(raw.observedApiActivityUsd7d, 0, 100_000) * 100) / 100;
  }
  if (typeof raw.recentSessions24h === 'number') {
    clean.recentSessions24h = Math.round(clamp(raw.recentSessions24h, 0, 1000));
  }
  if (typeof raw.lastVerifiedAt === 'string' || raw.lastVerifiedAt === null) {
    clean.lastVerifiedAt = raw.lastVerifiedAt;
  }
  clean.lastUpdatedAt =
    typeof raw.lastUpdatedAt === 'string' ? raw.lastUpdatedAt : new Date().toISOString();
  return clean;
}

export async function readTelemetryState(filePath = getTelemetryStatePath()) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return createEmptyTelemetryState();
    return {
      ...createEmptyTelemetryState(),
      ...parsed,
      pools: parsed.pools && typeof parsed.pools === 'object' ? parsed.pools : {},
      poolFlags: parsed.poolFlags && typeof parsed.poolFlags === 'object' ? parsed.poolFlags : {},
      agentLogs: Array.isArray(parsed.agentLogs) ? parsed.agentLogs.slice(0, 40) : [],
    };
  } catch {
    return createEmptyTelemetryState();
  }
}

async function persistStateUnlocked(state, filePath) {
  const scrubbed = scrubSecretsDeep(state);
  const serialized = JSON.stringify(scrubbed, null, 2);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_STATE_BYTES) {
    throw new Error('Telemetry snapshot exceeds 128 KB safety limit.');
  }
  await writeFileAtomicUnlocked(filePath, serialized);
  return scrubbed;
}

export function writeTelemetryStateAtomic(state, filePath = getTelemetryStatePath()) {
  return withFileLock(filePath, () => persistStateUnlocked(state, filePath));
}

/**
 * Sample time of a pool reading. Verified readings (CLI / extension / bridge) are timed by when they
 * were observed (`lastVerifiedAt`); unverified manual/MCP edits (`verifiedSource` null) by when they
 * were written (`lastUpdatedAt`), since their `lastVerifiedAt` may describe an older verified value.
 */
function poolSampleMs(pool) {
  const order = pool?.verifiedSource
    ? [pool.lastVerifiedAt, pool.lastUpdatedAt]
    : [pool?.lastUpdatedAt, pool?.lastVerifiedAt];
  for (const iso of order) {
    const ms = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

/**
 * True when `incoming` must not overwrite the measurement in `existing`:
 * it was sampled earlier, or at the same moment from a lower-precedence source
 * (e.g. a browser DOM observer echo vs. live `agy` / Codex / Claude CLI telemetry).
 */
export function isStalePoolPatch(existing, incoming) {
  const existingMs = poolSampleMs(existing);
  if (!existingMs) return false;
  const incomingMs = poolSampleMs(incoming);
  if (incomingMs < existingMs - FRESHNESS_TIE_MS) return true;
  if (incomingMs > existingMs + FRESHNESS_TIE_MS) return false;
  return (
    AUTHORITATIVE_SOURCES.has(existing.verifiedSource) &&
    !AUTHORITATIVE_SOURCES.has(incoming.verifiedSource)
  );
}

function pickPoolMetadata(pool) {
  const out = {};
  for (const key of POOL_METADATA_FIELDS) {
    if (pool[key] !== undefined) out[key] = pool[key];
  }
  return out;
}

/** `null` or `{ depleted: false }` clears a pool flag; anything else (re)sets it. */
function isFlagClear(flag) {
  return flag === null || (typeof flag === 'object' && flag.depleted === false);
}

export function mergeTelemetryPatch(patch, filePath = getTelemetryStatePath()) {
  return withFileLock(filePath, () => mergeTelemetryPatchUnlocked(patch, filePath));
}

export function clearPoolFlags(poolIds, filePath = getTelemetryStatePath()) {
  const ids = (Array.isArray(poolIds) ? poolIds : [poolIds])
    .filter((id) => typeof id === 'string' && id.trim())
    .slice(0, 40);
  return mergeTelemetryPatch({ poolFlags: Object.fromEntries(ids.map((id) => [id.trim(), null])) }, filePath);
}

async function mergeTelemetryPatchUnlocked(patch, filePath) {
  const current = await readTelemetryState(filePath);
  const scrubbedPatch = scrubSecretsDeep(patch) || {};
  const nowIso = new Date().toISOString();

  const nextPools = { ...current.pools };
  if (scrubbedPatch.pools && typeof scrubbedPatch.pools === 'object') {
    for (const [poolId, rawPool] of Object.entries(scrubbedPatch.pools)) {
      const sanitized = sanitizePoolPatch(poolId, rawPool);
      if (!sanitized) continue;
      const existing = nextPools[poolId];
      nextPools[poolId] = {
        ...(existing || {}),
        ...(existing && isStalePoolPatch(existing, sanitized) ? pickPoolMetadata(sanitized) : sanitized),
      };
    }
  }

  const nextFlags = { ...current.poolFlags };
  if (scrubbedPatch.poolFlags && typeof scrubbedPatch.poolFlags === 'object') {
    for (const [poolId, flag] of Object.entries(scrubbedPatch.poolFlags)) {
      if (isFlagClear(flag)) {
        delete nextFlags[poolId];
      } else if (flag && typeof flag === 'object') {
        nextFlags[poolId] = {
          depleted: true,
          note: typeof flag.note === 'string' ? flag.note.slice(0, 240) : '',
          flaggedAt: typeof flag.flaggedAt === 'string' ? flag.flaggedAt : nowIso,
          source: typeof flag.source === 'string' ? flag.source : 'mcp_agent',
        };
      }
    }
  }

  let nextAgentLogs = Array.isArray(current.agentLogs) ? [...current.agentLogs] : [];
  if (Array.isArray(scrubbedPatch.agentLogs) && scrubbedPatch.agentLogs.length > 0) {
    const existingIds = new Set(nextAgentLogs.map((l) => l.id));
    for (const entry of scrubbedPatch.agentLogs) {
      if (entry && typeof entry === 'object' && entry.id && !existingIds.has(entry.id)) {
        nextAgentLogs.unshift(entry);
        existingIds.add(entry.id);
      }
    }
    nextAgentLogs = nextAgentLogs.slice(0, 40);
  }

  const merged = {
    ...current,
    schemaVersion: 2,
    updatedAt: nowIso,
    selectedTier:
      typeof scrubbedPatch.selectedTier === 'string'
        ? scrubbedPatch.selectedTier
        : current.selectedTier,
    billingDayOfMonth:
      typeof scrubbedPatch.billingDayOfMonth === 'number'
        ? Math.round(clamp(scrubbedPatch.billingDayOfMonth, 1, 31))
        : current.billingDayOfMonth,
    creditVault:
      scrubbedPatch.creditVault && typeof scrubbedPatch.creditVault === 'object'
        ? {
            ...current.creditVault,
            activeBalanceUsd:
              typeof scrubbedPatch.creditVault.activeBalanceUsd === 'number'
                ? Math.round(clamp(scrubbedPatch.creditVault.activeBalanceUsd, 0, 100_000) * 100) / 100
                : current.creditVault.activeBalanceUsd,
            unclaimedUsd:
              typeof scrubbedPatch.creditVault.unclaimedUsd === 'number'
                ? Math.round(clamp(scrubbedPatch.creditVault.unclaimedUsd, 0, 100_000) * 100) / 100
                : current.creditVault.unclaimedUsd,
            expiringSoonUsd:
              typeof scrubbedPatch.creditVault.expiringSoonUsd === 'number'
                ? Math.round(clamp(scrubbedPatch.creditVault.expiringSoonUsd, 0, 100_000) * 100) / 100
                : current.creditVault.expiringSoonUsd,
            currentMonthClaimed:
              typeof scrubbedPatch.creditVault.currentMonthClaimed === 'boolean'
                ? scrubbedPatch.creditVault.currentMonthClaimed
                : current.creditVault.currentMonthClaimed,
          }
        : current.creditVault,
    pools: nextPools,
    poolFlags: nextFlags,
    agentLogs: nextAgentLogs,
  };

  return persistStateUnlocked(merged, filePath);
}
