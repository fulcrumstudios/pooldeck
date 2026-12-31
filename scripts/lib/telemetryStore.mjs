/**
 * `~/.pooldeck/live-state.json`: the secret-free snapshot shared by the web app (via the bridge), every agent's MCP
 * server, and the session hooks. Merges are freshness-based, bounded, and safe across processes.
 */
import { readJsonForUpdate, readJsonOrNull, withFileLock, writeFileAtomicUnlocked } from './atomicJson.mjs';
import { getTelemetryStatePath } from './localState.mjs';
import { ageTelemetryState, getTierCapabilitySpec } from './planState.mjs';

export { getTelemetryStatePath };

const SENSITIVE_KEY_RE = /(api[_-]?key|token|secret|password|authorization|cookie|credential)/i;
const SECRET_PATTERNS = [
  [/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]'],
  [/\bAQ\.[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]'],
  [/\bsk-[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]'],
  [/gh[pousr]_[0-9A-Za-z_]{20,}/g, '[REDACTED_GH_TOKEN]'],
  [/github_pat_[0-9A-Za-z_]{20,}/g, '[REDACTED_GH_TOKEN]'],
  [/\bya29\.[0-9A-Za-z_-]{20,}/g, '[REDACTED_OAUTH_TOKEN]'],
  [/\b1\/\/[0-9A-Za-z_-]{20,}/g, '[REDACTED_OAUTH_TOKEN]'],
  [/\beyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}/g, '[REDACTED_JWT]'],
];
const MAX_DEPTH = 8;
const MAX_STATE_BYTES = 128 * 1024;
const MAX_AGENT_LOGS = 40;
const MAX_POOLS = 64;
const POOL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const FRESHNESS_TIE_MS = 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60_000;
const AUTHORITATIVE_SOURCES = new Set(['agy_cli_live', 'codex_local_live']);
const POOL_METADATA_FIELDS = ['id', 'name', 'shortName', 'metering', 'officialUrl', 'visible', 'unit', 'limit'];
const QUOTA_VALUE_FIELDS = ['primaryRemainingPct', 'weeklyRemainingPct', 'used'];

const clamp = (n, min, max) => (typeof n !== 'number' || Number.isNaN(n) ? min : Math.min(max, Math.max(min, n)));
const round2 = (n, max = 100_000) => Math.round(clamp(n, 0, max) * 100) / 100;
const asRecord = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

export const isValidPoolId = (poolId) => POOL_ID_RE.test(poolId);

/** Copies JSON-like data without credential-looking keys or values. Anything nested deeper than 8 levels is dropped. */
export function scrubSecretsDeep(value, depth = 0) {
  if (typeof value === 'string') {
    return SECRET_PATTERNS.reduce((text, [pattern, label]) => text.replace(pattern, label), value).slice(0, 2000);
  }
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value !== 'object' || depth > MAX_DEPTH) return undefined;
  if (Array.isArray(value)) return value.slice(0, 80).map((item) => scrubSecretsDeep(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !SENSITIVE_KEY_RE.test(key))
      .map(([key, item]) => [key, scrubSecretsDeep(item, depth + 1)])
  );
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
const VALID_GROK_TIERS = new Set(['plus', 'premium', 'super', 'ultra']);

function sanitizeExternalSubscriptions(raw, fallback) {
  if (!raw || typeof raw !== 'object') {
    return fallback && typeof fallback === 'object' ? fallback : null;
  }
  const base = fallback && typeof fallback === 'object'
    ? fallback
    : { claudeEnabled: false, claudeTier: 'pro', codexEnabled: false, codexTier: 'plus', grokEnabled: false, grokTier: 'plus' };
  return {
    claudeEnabled: typeof raw.claudeEnabled === 'boolean' ? raw.claudeEnabled : Boolean(base.claudeEnabled),
    claudeTier: VALID_CLAUDE_TIERS.has(raw.claudeTier) ? raw.claudeTier : base.claudeTier || 'pro',
    codexEnabled: typeof raw.codexEnabled === 'boolean' ? raw.codexEnabled : Boolean(base.codexEnabled),
    codexTier: VALID_CODEX_TIERS.has(raw.codexTier) ? raw.codexTier : base.codexTier || 'plus',
    grokEnabled: typeof raw.grokEnabled === 'boolean' ? raw.grokEnabled : Boolean(base.grokEnabled),
    grokTier: VALID_GROK_TIERS.has(raw.grokTier) ? raw.grokTier : base.grokTier || 'plus',
  };
}

const STRING_LIMITS = { name: 80, shortName: 48, metering: 32, unit: 24, freshnessState: 24, subscriptionLabel: 64 };
const RESET_TIME_FIELDS = ['exactPrimaryResetAt', 'exactWeeklyResetAt', 'estimatedPrimaryResetAt', 'estimatedWeeklyResetAt'];

/** Sample time in ms, or NaN. A reading from the future would make every later one look stale, so it is not trusted. */
function parseSampleMs(iso) {
  const ms = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
  return ms <= Date.now() + MAX_CLOCK_SKEW_MS ? ms : Number.NaN;
}

export function sanitizePoolPatch(poolId, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const nowIso = new Date().toISOString();
  const sampleIso = (iso) => (Number.isNaN(parseSampleMs(iso)) ? nowIso : iso);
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
  if (typeof raw.lastResetAt === 'string' && !Number.isNaN(Date.parse(raw.lastResetAt))) clean.lastResetAt = raw.lastResetAt;
  for (const k of RESET_TIME_FIELDS) {
    if (typeof raw[k] === 'string' || raw[k] === null) clean[k] = Number.isNaN(Date.parse(raw[k])) ? null : raw[k];
  }
  if (typeof raw.verifiedSource === 'string' || raw.verifiedSource === null) clean.verifiedSource = raw.verifiedSource?.slice(0, 40) ?? null;
  if (typeof raw.lastVerifiedAt === 'string' || raw.lastVerifiedAt === null) clean.lastVerifiedAt = raw.lastVerifiedAt && sampleIso(raw.lastVerifiedAt);
  clean.lastUpdatedAt = sampleIso(raw.lastUpdatedAt);
  return clean;
}

function sanitizeAgentLog(entry) {
  if (!entry || typeof entry !== 'object' || !entry.id) return null;
  return {
    id: String(entry.id).slice(0, 80),
    timestamp: Number.isNaN(Date.parse(entry.timestamp)) ? new Date().toISOString() : entry.timestamp,
    poolId: String(entry.poolId ?? '').slice(0, 64),
    label: String(entry.label ?? '').slice(0, 240),
    delta: Number.isFinite(entry.delta) ? entry.delta : 0,
    ...(typeof entry.source === 'string' ? { source: entry.source.slice(0, 40) } : {}),
  };
}

/** Fills in whatever a stored file is missing and ages it to the present. */
function hydrateTelemetryState(stored) {
  const empty = createEmptyTelemetryState();
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return empty;
  const pools = asRecord(stored.pools);
  const inferredConfigured = Boolean(stored.updatedAt || Object.keys(pools).length > 0);
  return ageTelemetryState({
    ...empty,
    ...stored,
    tierConfigured: typeof stored.tierConfigured === 'boolean' ? stored.tierConfigured : inferredConfigured,
    selectedTier: getTierCapabilitySpec(stored.selectedTier) ? stored.selectedTier : empty.selectedTier,
    pools,
    creditVault: { ...empty.creditVault, ...asRecord(stored.creditVault) },
    poolFlags: asRecord(stored.poolFlags),
    agentLogs: Array.isArray(stored.agentLogs) ? stored.agentLogs.slice(0, MAX_AGENT_LOGS) : [],
  });
}

export async function readTelemetryState(filePath = getTelemetryStatePath()) {
  return hydrateTelemetryState(await readJsonOrNull(filePath));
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
  return order.map(parseSampleMs).find((ms) => !Number.isNaN(ms)) ?? 0;
}

/**
 * When a stored pool's numbers were measured. `lastVerifiedAt` does not move when an agent logs usage on top of a verified
 * reading, and activity or metadata patches move `lastUpdatedAt` without measuring anything, so `quotaObservedAt` comes
 * first. Files from before it existed only have the other two.
 */
const storedSampleMs = (pool) => parseSampleMs(pool?.quotaObservedAt) || poolSampleMs(pool);

export function isStalePoolPatch(existing, incoming) {
  const existingMs = storedSampleMs(existing);
  if (!existingMs) return false;
  const incomingMs = poolSampleMs(incoming);
  if (incomingMs < existingMs - FRESHNESS_TIE_MS) return true;
  if (incomingMs > existingMs + FRESHNESS_TIE_MS) return false;
  return AUTHORITATIVE_SOURCES.has(existing.verifiedSource) && !AUTHORITATIVE_SOURCES.has(incoming.verifiedSource);
}

const pickPoolMetadata = (pool) =>
  Object.fromEntries(POOL_METADATA_FIELDS.filter((k) => pool[k] !== undefined).map((k) => [k, pool[k]]));

const hasQuotaReading = (pool) => QUOTA_VALUE_FIELDS.some((k) => typeof pool?.[k] === 'number');

/** Combines a non-stale patch with the stored pool. Only a patch with quota numbers moves the measurement time. */
function combinePool(existing, incoming) {
  const sampleMs = hasQuotaReading(incoming) ? poolSampleMs(incoming) : hasQuotaReading(existing) ? storedSampleMs(existing) : 0;
  return { ...existing, ...incoming, ...(sampleMs ? { quotaObservedAt: new Date(sampleMs).toISOString() } : {}) };
}

function mergePools(current, patch) {
  const next = { ...current };
  for (const [poolId, rawPool] of Object.entries(asRecord(patch))) {
    const existing = next[poolId];
    const incoming = isValidPoolId(poolId) ? sanitizePoolPatch(poolId, rawPool) : null;
    if (!incoming || (!existing && Object.keys(next).length >= MAX_POOLS)) continue;
    // Activity-only Claude patches never carry subscription % — merge activity counters without
    // overwriting an extension or manual quota reading's verifiedSource or measurement timestamps.
    const isActivityOnlyPatch =
      incoming.verifiedSource === 'claude_local_activity' &&
      !hasQuotaReading(incoming) &&
      existing &&
      (existing.verifiedSource !== 'claude_local_activity' || hasQuotaReading(existing));
    if (isActivityOnlyPatch) {
      next[poolId] = {
        ...existing,
        ...pickPoolMetadata(incoming),
        ...(typeof incoming.observedApiActivityUsd5h === 'number'
          ? { observedApiActivityUsd5h: incoming.observedApiActivityUsd5h }
          : {}),
        ...(typeof incoming.observedApiActivityUsd7d === 'number'
          ? { observedApiActivityUsd7d: incoming.observedApiActivityUsd7d }
          : {}),
        ...(typeof incoming.recentSessions24h === 'number'
          ? { recentSessions24h: incoming.recentSessions24h }
          : {}),
        ...(incoming.estimatedPrimaryResetAt !== undefined
          ? { estimatedPrimaryResetAt: incoming.estimatedPrimaryResetAt }
          : {}),
        ...(incoming.estimatedWeeklyResetAt !== undefined
          ? { estimatedWeeklyResetAt: incoming.estimatedWeeklyResetAt }
          : {}),
      };
      continue;
    }
    const stale = hasQuotaReading(incoming) && isStalePoolPatch(existing, incoming);
    next[poolId] = stale ? { ...existing, ...pickPoolMetadata(incoming) } : combinePool(existing, incoming);
  }
  return next;
}

function mergeFlags(current, patch, nowIso) {
  const next = { ...current };
  for (const [poolId, flag] of Object.entries(asRecord(patch))) {
    if (flag === null || flag?.depleted === false) {
      delete next[poolId];
    } else if (flag && typeof flag === 'object' && isValidPoolId(poolId) && (next[poolId] || Object.keys(next).length < MAX_POOLS)) {
      next[poolId] = {
        depleted: true,
        note: typeof flag.note === 'string' ? flag.note.slice(0, 240) : '',
        flaggedAt: Number.isNaN(parseSampleMs(flag.flaggedAt)) ? nowIso : flag.flaggedAt,
        source: typeof flag.source === 'string' ? flag.source.slice(0, 40) : 'mcp_agent',
      };
    }
  }
  return next;
}

function mergeAgentLogs(current, patch) {
  const next = current.map(sanitizeAgentLog).filter(Boolean);
  const seen = new Set(next.map((log) => log.id));
  for (const entry of (Array.isArray(patch) ? patch : []).map(sanitizeAgentLog)) {
    if (!entry || seen.has(entry.id)) continue;
    next.unshift(entry);
    seen.add(entry.id);
  }
  return next.slice(0, MAX_AGENT_LOGS);
}

function mergeCreditVault(current, patch) {
  const next = { ...current };
  for (const key of ['activeBalanceUsd', 'unclaimedUsd', 'expiringSoonUsd']) {
    if (typeof patch?.[key] === 'number') next[key] = round2(patch[key]);
  }
  if (typeof patch?.currentMonthClaimed === 'boolean') next.currentMonthClaimed = patch.currentMonthClaimed;
  return next;
}

/**
 * Applies `patch` under the file lock and returns the stored result. Pass a function `(current) => patch` when the new
 * values depend on the stored ones (for example "add 100 credits"), so concurrent writers never lose an update.
 */
export const mergeTelemetryPatch = (patch, filePath = getTelemetryStatePath()) =>
  withFileLock(filePath, async () => {
    const current = hydrateTelemetryState(await readJsonForUpdate(filePath));
    const sp = asRecord(scrubSecretsDeep(typeof patch === 'function' ? patch(current) : patch));
    const nowIso = new Date().toISOString();
    const patchTier = getTierCapabilitySpec(sp.selectedTier) ? sp.selectedTier : null;
    const merged = {
      ...current,
      schemaVersion: 2,
      updatedAt: nowIso,
      tierConfigured: typeof sp.tierConfigured === 'boolean' ? sp.tierConfigured : Boolean(patchTier || current.tierConfigured),
      selectedTier: patchTier ?? current.selectedTier,
      billingDayOfMonth: typeof sp.billingDayOfMonth === 'number' ? Math.round(clamp(sp.billingDayOfMonth, 1, 31)) : current.billingDayOfMonth,
      externalSubscriptions: sanitizeExternalSubscriptions(sp.externalSubscriptions, current.externalSubscriptions),
      creditVault: mergeCreditVault(current.creditVault, sp.creditVault),
      pools: mergePools(current.pools, sp.pools),
      poolFlags: mergeFlags(current.poolFlags, sp.poolFlags, nowIso),
      agentLogs: mergeAgentLogs(current.agentLogs, sp.agentLogs),
    };
    return persistStateUnlocked(ageTelemetryState(merged), filePath);
  });

export function clearPoolFlags(poolIds, filePath = getTelemetryStatePath()) {
  const ids = (Array.isArray(poolIds) ? poolIds : [poolIds]).filter((id) => typeof id === 'string' && id.trim()).slice(0, 40);
  return mergeTelemetryPatch({ poolFlags: Object.fromEntries(ids.map((id) => [id.trim(), null])) }, filePath);
}
