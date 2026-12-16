import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { withFileLock, writeFileAtomicUnlocked } from './atomicJson.mjs';

const SENSITIVE_KEY_RE = /(api[_-]?key|token|secret|password|authorization|cookie|credential)/i;
const MAX_STATE_BYTES = 128 * 1024;
const FRESHNESS_TIE_MS = 1000;
const AUTHORITATIVE_SOURCES = new Set(['agy_cli_live', 'codex_local_live', 'claude_local_activity']);
const POOL_METADATA_FIELDS = ['id', 'name', 'shortName', 'metering', 'officialUrl', 'visible', 'unit'];

const clamp = (n, min, max) => (typeof n !== 'number' || Number.isNaN(n) ? min : Math.min(max, Math.max(min, n)));
const round2 = (n, max = 100_000) => Math.round(clamp(n, 0, max) * 100) / 100;

export function getTelemetryStatePath() {
  const custom = process.env.POOLDECK_STATE_FILE?.trim();
  return custom ? path.resolve(custom) : path.join(os.homedir(), '.pooldeck', 'live-state.json');
}

export function scrubSecretsDeep(value, depth = 0) {
  if (depth > 8 || value == null) return value;
  if (typeof value === 'string') {
    return value
      .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]')
      .replace(/gh[pousr]_[0-9A-Za-z_]{20,}/g, '[REDACTED_GH_TOKEN]')
      .replace(/github_pat_[0-9A-Za-z_]{20,}/g, '[REDACTED_GH_TOKEN]')
      .slice(0, 2000);
  }
  if (typeof value !== 'object') return typeof value === 'number' || typeof value === 'boolean' ? value : undefined;
  if (Array.isArray(value)) return value.slice(0, 80).map((item) => scrubSecretsDeep(item, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (!SENSITIVE_KEY_RE.test(k)) out[k] = scrubSecretsDeep(v, depth + 1);
  }
  return out;
}

export function createEmptyTelemetryState() {
  return {
    schemaVersion: 2,
    updatedAt: null,
    tierConfigured: false,
    selectedTier: 'ai_ultra_20x',
    billingDayOfMonth: 15,
    externalSubscriptions: null,
    pools: {},
    creditVault: { activeBalanceUsd: 0, unclaimedUsd: 0, expiringSoonUsd: 0, currentMonthClaimed: false },
    poolFlags: {},
    agentLogs: [],
  };
}

const VALID_CLAUDE_TIERS = new Set(['pro', 'max_5x', 'max_20x']);
const VALID_CODEX_TIERS = new Set(['plus', 'pro']);

function sanitizeExternalSubscriptions(raw, fallback) {
  if (!raw || typeof raw !== 'object') {
    return fallback && typeof fallback === 'object' ? fallback : null;
  }
  const base = fallback && typeof fallback === 'object'
    ? fallback
    : { claudeEnabled: false, claudeTier: 'pro', codexEnabled: false, codexTier: 'plus' };
  return {
    claudeEnabled: typeof raw.claudeEnabled === 'boolean' ? raw.claudeEnabled : Boolean(base.claudeEnabled),
    claudeTier: VALID_CLAUDE_TIERS.has(raw.claudeTier) ? raw.claudeTier : base.claudeTier || 'pro',
    codexEnabled: typeof raw.codexEnabled === 'boolean' ? raw.codexEnabled : Boolean(base.codexEnabled),
    codexTier: VALID_CODEX_TIERS.has(raw.codexTier) ? raw.codexTier : base.codexTier || 'plus',
  };
}

const STRING_LIMITS = { name: 80, shortName: 48, metering: 32, unit: 24, freshnessState: 24, subscriptionLabel: 64 };
const NULLABLE_STRINGS = ['exactPrimaryResetAt', 'exactWeeklyResetAt', 'estimatedPrimaryResetAt', 'estimatedWeeklyResetAt', 'verifiedSource', 'lastVerifiedAt'];

export function sanitizePoolPatch(poolId, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const clean = { id: String(poolId) };
  for (const [k, max] of Object.entries(STRING_LIMITS)) {
    if (typeof raw[k] === 'string') clean[k] = raw[k].slice(0, max);
  }
  if (typeof raw.officialUrl === 'string' && /^https?:\/\//i.test(raw.officialUrl)) clean.officialUrl = raw.officialUrl.slice(0, 256);
  if (typeof raw.visible === 'boolean') clean.visible = raw.visible;
  if (typeof raw.primaryRemainingPct === 'number') clean.primaryRemainingPct = Math.round(clamp(raw.primaryRemainingPct, 0, 100));
  if (typeof raw.weeklyRemainingPct === 'number') clean.weeklyRemainingPct = Math.round(clamp(raw.weeklyRemainingPct, 0, 100));
  if (typeof raw.used === 'number') clean.used = round2(raw.used, 1_000_000);
  if (typeof raw.limit === 'number') clean.limit = round2(raw.limit, 1_000_000);
  if (typeof raw.observedApiActivityUsd5h === 'number') clean.observedApiActivityUsd5h = round2(raw.observedApiActivityUsd5h);
  if (typeof raw.observedApiActivityUsd7d === 'number') clean.observedApiActivityUsd7d = round2(raw.observedApiActivityUsd7d);
  if (typeof raw.recentSessions24h === 'number') clean.recentSessions24h = Math.round(clamp(raw.recentSessions24h, 0, 1000));
  for (const k of NULLABLE_STRINGS) {
    if (typeof raw[k] === 'string' || raw[k] === null) clean[k] = raw[k];
  }
  clean.lastUpdatedAt = typeof raw.lastUpdatedAt === 'string' ? raw.lastUpdatedAt : new Date().toISOString();
  return clean;
}

export async function readTelemetryState(filePath = getTelemetryStatePath()) {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return createEmptyTelemetryState();
    const parsedPools = parsed.pools && typeof parsed.pools === 'object' ? parsed.pools : {};
    const inferredConfigured = Boolean(parsed.updatedAt || Object.keys(parsedPools).length > 0);
    return {
      ...createEmptyTelemetryState(),
      ...parsed,
      tierConfigured: typeof parsed.tierConfigured === 'boolean' ? parsed.tierConfigured : inferredConfigured,
      pools: parsedPools,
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
  if (Buffer.byteLength(serialized, 'utf8') > MAX_STATE_BYTES) throw new Error('Telemetry snapshot exceeds 128 KB safety limit.');
  await writeFileAtomicUnlocked(filePath, serialized);
  return scrubbed;
}

export const writeTelemetryStateAtomic = (state, filePath = getTelemetryStatePath()) =>
  withFileLock(filePath, () => persistStateUnlocked(state, filePath));

function poolSampleMs(pool) {
  const order = pool?.verifiedSource ? [pool.lastVerifiedAt, pool.lastUpdatedAt] : [pool?.lastUpdatedAt, pool?.lastVerifiedAt];
  for (const iso of order) {
    const ms = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

export function isStalePoolPatch(existing, incoming) {
  const existingMs = poolSampleMs(existing);
  if (!existingMs) return false;
  const incomingMs = poolSampleMs(incoming);
  if (incomingMs < existingMs - FRESHNESS_TIE_MS) return true;
  if (incomingMs > existingMs + FRESHNESS_TIE_MS) return false;
  return AUTHORITATIVE_SOURCES.has(existing.verifiedSource) && !AUTHORITATIVE_SOURCES.has(incoming.verifiedSource);
}

const pickPoolMetadata = (pool) =>
  Object.fromEntries(POOL_METADATA_FIELDS.filter((k) => pool[k] !== undefined).map((k) => [k, pool[k]]));

const isFlagClear = (flag) => flag === null || (typeof flag === 'object' && flag.depleted === false);

export const mergeTelemetryPatch = (patch, filePath = getTelemetryStatePath()) =>
  withFileLock(filePath, () => mergeTelemetryPatchUnlocked(patch, filePath));

export function clearPoolFlags(poolIds, filePath = getTelemetryStatePath()) {
  const ids = (Array.isArray(poolIds) ? poolIds : [poolIds]).filter((id) => typeof id === 'string' && id.trim()).slice(0, 40);
  return mergeTelemetryPatch({ poolFlags: Object.fromEntries(ids.map((id) => [id.trim(), null])) }, filePath);
}

async function mergeTelemetryPatchUnlocked(patch, filePath) {
  const current = await readTelemetryState(filePath);
  const sp = scrubSecretsDeep(patch) || {};
  const nowIso = new Date().toISOString();

  const nextPools = { ...current.pools };
  if (sp.pools && typeof sp.pools === 'object') {
    for (const [poolId, rawPool] of Object.entries(sp.pools)) {
      const sanitized = sanitizePoolPatch(poolId, rawPool);
      if (!sanitized) continue;
      const existing = nextPools[poolId];
      nextPools[poolId] = { ...(existing || {}), ...(existing && isStalePoolPatch(existing, sanitized) ? pickPoolMetadata(sanitized) : sanitized) };
    }
  }

  const nextFlags = { ...current.poolFlags };
  if (sp.poolFlags && typeof sp.poolFlags === 'object') {
    for (const [poolId, flag] of Object.entries(sp.poolFlags)) {
      if (isFlagClear(flag)) delete nextFlags[poolId];
      else if (flag && typeof flag === 'object') {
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
  if (Array.isArray(sp.agentLogs) && sp.agentLogs.length > 0) {
    const seen = new Set(nextAgentLogs.map((l) => l.id));
    for (const entry of sp.agentLogs) {
      if (entry && typeof entry === 'object' && entry.id && !seen.has(entry.id)) {
        nextAgentLogs.unshift(entry);
        seen.add(entry.id);
      }
    }
    nextAgentLogs = nextAgentLogs.slice(0, 40);
  }

  const cv = sp.creditVault && typeof sp.creditVault === 'object' ? sp.creditVault : null;
  const merged = {
    ...current,
    schemaVersion: 2,
    updatedAt: nowIso,
    tierConfigured:
      typeof sp.tierConfigured === 'boolean'
        ? sp.tierConfigured
        : typeof sp.selectedTier === 'string'
          ? true
          : Boolean(current.tierConfigured),
    selectedTier: typeof sp.selectedTier === 'string' ? sp.selectedTier : current.selectedTier,
    billingDayOfMonth: typeof sp.billingDayOfMonth === 'number' ? Math.round(clamp(sp.billingDayOfMonth, 1, 31)) : current.billingDayOfMonth,
    externalSubscriptions: sanitizeExternalSubscriptions(sp.externalSubscriptions, current.externalSubscriptions),
    creditVault: cv
      ? {
          ...current.creditVault,
          activeBalanceUsd: typeof cv.activeBalanceUsd === 'number' ? round2(cv.activeBalanceUsd) : current.creditVault.activeBalanceUsd,
          unclaimedUsd: typeof cv.unclaimedUsd === 'number' ? round2(cv.unclaimedUsd) : current.creditVault.unclaimedUsd,
          expiringSoonUsd: typeof cv.expiringSoonUsd === 'number' ? round2(cv.expiringSoonUsd) : current.creditVault.expiringSoonUsd,
          currentMonthClaimed: typeof cv.currentMonthClaimed === 'boolean' ? cv.currentMonthClaimed : current.creditVault.currentMonthClaimed,
        }
      : current.creditVault,
    pools: nextPools,
    poolFlags: nextFlags,
    agentLogs: nextAgentLogs,
  };
  return persistStateUnlocked(merged, filePath);
}
