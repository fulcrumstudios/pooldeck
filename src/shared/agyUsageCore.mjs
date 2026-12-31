/**
 * Canonical `agy usage --json` parsing rules shared by the PoolDeck web app
 * (`src/utils/agyUsageParser.ts`) and the local Node bridge / MCP (`scripts/providers/normalize.mjs`).
 * Plain dependency-free ESM so both Vite and Node import the exact same code.
 */

/** @returns {'antigravity' | 'antigravity-partner' | null} */
export function classifyAgyPoolId(groupName, buckets = []) {
  const lower = String(groupName || '').toLowerCase();
  const bucketIds = (Array.isArray(buckets) ? buckets : []).map((b) => String(b?.id || '').toLowerCase());
  if (
    lower.includes('claude') ||
    lower.includes('gpt') ||
    lower.includes('partner') ||
    bucketIds.some((id) => id.startsWith('3p-'))
  ) {
    return 'antigravity-partner';
  }
  if (lower.includes('gemini') || bucketIds.some((id) => id.startsWith('gemini-'))) {
    return 'antigravity';
  }
  return null;
}

export function clampPct(value) {
  return Math.min(100, Math.max(0, Math.round(value)));
}

const MIN_VALID_RESET_MS = Date.UTC(2020, 0, 1);

function toFiniteNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** `remaining_fraction` is 0..1; values > 1 are treated as an already-scaled percentage. Missing/invalid = full. */
export function remainingFractionToPct(fraction) {
  const num = toFiniteNumber(fraction);
  if (num === null) return 100;
  return clampPct(num <= 1 ? num * 100 : num);
}

/** Extracts remaining % from a bucket, falling back to camelCase / percent / used fields. */
export function extractBucketRemainingPct(bucket) {
  if (!bucket || typeof bucket !== 'object') return 100;
  const remFraction = toFiniteNumber(bucket.remaining_fraction ?? bucket.remainingFraction);
  if (remFraction !== null) return remainingFractionToPct(remFraction);
  const remPercent = toFiniteNumber(bucket.remaining_percent ?? bucket.remainingPercent);
  if (remPercent !== null) return clampPct(remPercent);
  const usedFraction = toFiniteNumber(bucket.used_fraction ?? bucket.usedFraction);
  if (usedFraction !== null) {
    return clampPct(usedFraction <= 1 ? (1 - usedFraction) * 100 : 100 - usedFraction);
  }
  const usedPercent = toFiniteNumber(bucket.used_percent ?? bucket.usedPercent);
  if (usedPercent !== null) return clampPct(100 - usedPercent);
  return 100;
}

export function parseIsoOrNull(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value.trim());
  // Reject Go/protobuf zero-value sentinel timestamps (e.g. 0001-01-01T00:00:00Z, 1970-01-01T00:00:00Z)
  if (!Number.isFinite(ms) || ms < MIN_VALID_RESET_MS) return null;
  return new Date(ms).toISOString();
}

/** @returns {'weekly' | 'five_hour' | null} */
export function classifyAgyBucketWindow(bucket) {
  const win = String(bucket?.window || bucket?.name || bucket?.id || '').toLowerCase();
  if (win.includes('week')) return 'weekly';
  if (win.includes('5h') || win.includes('five')) return 'five_hour';
  return null;
}

/** Returns `command.data` (or the root) of an `agy usage --json` payload. */
export function resolveAgyUsageData(root) {
  if (!root || typeof root !== 'object') return null;
  const data = root.command && typeof root.command === 'object' ? root.command.data : undefined;
  return data && typeof data === 'object' ? data : root;
}

/**
 * Extracts normalized quota groups from a parsed `agy usage --json` payload.
 * Returns `null` when the payload has no `groups` array at all.
 */
export function extractAgyUsageGroups(root) {
  const data = resolveAgyUsageData(root);
  if (!data || !Array.isArray(data.groups)) return null;

  const groups = [];
  for (const grp of data.groups) {
    const groupName = typeof grp?.name === 'string' ? grp.name.trim() : '';
    const buckets = Array.isArray(grp?.buckets) ? grp.buckets : [];
    const poolId = classifyAgyPoolId(groupName, buckets);
    if (!poolId) continue;

    const group = {
      poolId,
      groupName,
      description: typeof grp?.description === 'string' ? grp.description : undefined,
      fiveHourRemainingPct: 100,
      weeklyRemainingPct: 100,
      fiveHourResetAt: null,
      weeklyResetAt: null,
      fiveHourDescription: undefined,
      weeklyDescription: undefined,
    };

    for (const bucket of buckets) {
      const window = classifyAgyBucketWindow(bucket);
      if (!window) continue;
      const pct = extractBucketRemainingPct(bucket);
      const resetAt = parseIsoOrNull(
        bucket?.reset_time ?? bucket?.resetTime ?? bucket?.reset_at ?? bucket?.resets_at ?? bucket?.resetsAt
      );
      const description = typeof bucket?.description === 'string' ? bucket.description : undefined;
      if (window === 'weekly') {
        group.weeklyRemainingPct = pct;
        group.weeklyResetAt = resetAt;
        if (description) group.weeklyDescription = description;
      } else {
        group.fiveHourRemainingPct = pct;
        group.fiveHourResetAt = resetAt;
        if (description) group.fiveHourDescription = description;
      }
    }
    groups.push(group);
  }
  return groups;
}
