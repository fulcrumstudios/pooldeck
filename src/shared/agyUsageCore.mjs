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

/** `remaining_fraction` is 0..1; values > 1 are treated as an already-scaled percentage. Missing/invalid = full. */
export function remainingFractionToPct(fraction) {
  if (typeof fraction !== 'number' || !Number.isFinite(fraction)) return 100;
  return clampPct(fraction <= 1 ? fraction * 100 : fraction);
}

export function parseIsoOrNull(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value.trim());
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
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
      const pct = remainingFractionToPct(bucket?.remaining_fraction);
      const resetAt = parseIsoOrNull(bucket?.reset_time);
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
