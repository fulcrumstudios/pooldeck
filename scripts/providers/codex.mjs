/**
 * Read-only local telemetry adapter for OpenAI Codex CLI (`~/.codex/sessions/`).
 *
 * Parses exact `rate_limits` objects from recent rollout JSONL logs without touching
 * credentials (`auth.json`) or making network requests. Tolerates concurrent writes,
 * partial trailing lines, Windows file-sharing locks, and expired reset windows.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTailParseCache } from './fileTailCache.mjs';

const TAIL_READ_BYTES = 512 * 1024;
const MAX_AGE_MS = 14 * 24 * 3600 * 1000;
const MAX_FILES_TO_SCAN = 24;
const ONE_DAY_MS = 24 * 3600 * 1000;
/**
 * A reading only counts as `live` while it can still describe the current 5h primary bucket
 * (5h window + 1h grace); older readings are `stale` even if their reset time hasn't passed.
 */
export const CODEX_LIVE_WINDOW_MS = 6 * 3600 * 1000;

const rolloutParseCache = createTailParseCache({ tailBytes: TAIL_READ_BYTES });

/**
 * Codex stores rollouts under `sessions/YYYY/MM/DD/`. Returns true when a date folder
 * (given its path segments relative to `sessions/`) ends before `cutoffMs`, so the walk can skip it.
 * One extra day of slack absorbs local-vs-UTC folder naming.
 */
export function isDateFolderBeforeCutoff(relSegments, cutoffMs) {
  const [y, m, d] = relSegments.map((s) => (/^\d+$/.test(s) ? Number(s) : Number.NaN));
  if (!Number.isFinite(y) || y < 2000) return false;
  const endMs =
    relSegments.length >= 3 && Number.isFinite(m) && Number.isFinite(d)
      ? Date.UTC(y, m - 1, d + 1)
      : relSegments.length === 2 && Number.isFinite(m)
        ? Date.UTC(y, m, 1)
        : relSegments.length === 1
          ? Date.UTC(y + 1, 0, 1)
          : Number.NaN;
  return Number.isFinite(endMs) && endMs + ONE_DAY_MS < cutoffMs;
}

function normalizeEpochMs(raw) {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  // Codex writes UNIX seconds (e.g. 1797060799); handle ms transparently if changed
  return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
}

function clampPct(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return 100;
  return Math.max(0, Math.min(100, Math.round(n)));
}

async function collectRecentJsonlFiles(dir, cutoffMs, acc = [], relSegments = []) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return acc;
  }

  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      const childSegments = [...relSegments, ent.name];
      if (isDateFolderBeforeCutoff(childSegments, cutoffMs)) continue;
      await collectRecentJsonlFiles(full, cutoffMs, acc, childSegments);
    } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
      try {
        const st = await fs.stat(full);
        if (st.mtimeMs >= cutoffMs) {
          acc.push({ full, mtimeMs: st.mtimeMs, size: st.size });
        }
      } catch {
        // Ignore transient locked/rotated file
      }
    }
  }
  return acc;
}

/**
 * Pure parser for Codex rollout JSONL text (also exported for unit testing).
 */
export function extractLatestCodexRateLimitsFromText(jsonlText) {
  if (!jsonlText || typeof jsonlText !== 'string') return null;
  const lines = jsonlText.split(/\r?\n/);
  let latest = null;
  let latestTsMs = -1;

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line || !line.includes('"rate_limits"')) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      // Tolerate truncated trailing line during concurrent writes
      continue;
    }

    const rl = parsed?.payload?.rate_limits;
    if (!rl || typeof rl !== 'object') continue;
    const hasWindow =
      (rl.primary && typeof rl.primary.used_percent === 'number') ||
      (rl.secondary && typeof rl.secondary.used_percent === 'number');
    if (!hasWindow) continue;

    const tsMs =
      typeof parsed.timestamp === 'string' && !Number.isNaN(Date.parse(parsed.timestamp))
        ? Date.parse(parsed.timestamp)
        : 0;
    if (tsMs >= latestTsMs) {
      latestTsMs = tsMs;
      latest = {
        observedAtMs: tsMs || Date.now(),
        rateLimits: rl,
      };
      // Since we iterate backwards in chronological rollout files, first valid hit with timestamp is newest
      if (tsMs > 0) break;
    }
  }

  return latest;
}

/**
 * Classifies Codex primary/secondary windows by duration (`window_minutes`)
 * rather than assuming primary is always 5h.
 */
export function normalizeCodexObservation(rawObs, nowMs = Date.now()) {
  if (!rawObs || !rawObs.rateLimits) return null;
  const rl = rawObs.rateLimits;
  const observedAtMs = rawObs.observedAtMs || nowMs;
  const candidates = [rl.primary, rl.secondary].filter(
    (w) => w && typeof w === 'object' && typeof w.used_percent === 'number'
  );
  if (candidates.length === 0) return null;

  let shortWin = null;
  let weeklyWin = null;
  for (const w of candidates) {
    const mins = typeof w.window_minutes === 'number' ? w.window_minutes : 0;
    if (mins >= 4320) {
      weeklyWin = w;
    } else if (mins > 0 && mins <= 720) {
      shortWin = w;
    }
  }
  if (!shortWin && rl.primary && rl.primary !== weeklyWin) shortWin = rl.primary;
  if (!weeklyWin && rl.secondary && rl.secondary !== shortWin) weeklyWin = rl.secondary;

  const primaryResetMs = normalizeEpochMs(shortWin?.resets_at);
  const weeklyResetMs = normalizeEpochMs(weeklyWin?.resets_at);

  const primaryExpired = Boolean(primaryResetMs && nowMs > primaryResetMs);
  const weeklyExpired = Boolean(weeklyResetMs && nowMs > weeklyResetMs);

  const rawPrimaryRemaining = shortWin ? clampPct(100 - shortWin.used_percent) : 100;
  const rawWeeklyRemaining = weeklyWin ? clampPct(100 - weeklyWin.used_percent) : 100;

  const primaryRemainingPct = primaryExpired ? 100 : rawPrimaryRemaining;
  const weeklyRemainingPct = weeklyExpired ? 100 : rawWeeklyRemaining;

  const staleAgeMs = nowMs - observedAtMs;
  const freshnessState =
    primaryExpired || weeklyExpired
      ? 'reset_expected'
      : staleAgeMs > CODEX_LIVE_WINDOW_MS
        ? 'stale'
        : 'live';

  const planRaw = String(rl.plan_type || '').toLowerCase();
  const codexTier = planRaw.includes('pro') ? 'pro' : 'plus';

  return {
    available: true,
    provider: 'openai',
    poolId: 'openai-codex',
    planType: codexTier,
    subscriptionLabel: codexTier === 'pro' ? 'ChatGPT Pro ($200/mo)' : 'ChatGPT Plus ($20/mo)',
    primaryRemainingPct,
    weeklyRemainingPct,
    primaryWindowMinutes: shortWin?.window_minutes ?? 300,
    weeklyWindowMinutes: weeklyWin?.window_minutes ?? 10080,
    exactPrimaryResetAt: primaryResetMs && !primaryExpired ? new Date(primaryResetMs).toISOString() : null,
    exactWeeklyResetAt: weeklyResetMs && !weeklyExpired ? new Date(weeklyResetMs).toISOString() : null,
    observedAt: new Date(observedAtMs).toISOString(),
    freshnessState,
    verifiedSource: 'codex_local_live',
    rateLimitReached: Boolean(rl.rate_limit_reached_type),
  };
}

export async function readCodexTelemetry({
  codexHome = path.join(os.homedir(), '.codex'),
  nowMs = Date.now(),
} = {}) {
  const sessionsDir = path.join(codexHome, 'sessions');
  const cutoffMs = nowMs - MAX_AGE_MS;
  const files = await collectRecentJsonlFiles(sessionsDir, cutoffMs);
  if (files.length === 0) {
    return { available: false, reason: 'No recent ~/.codex/sessions rollout logs found.' };
  }

  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  let best = null;

  for (const f of files.slice(0, MAX_FILES_TO_SCAN)) {
    const obs = await rolloutParseCache.parse(f, extractLatestCodexRateLimitsFromText);
    if (obs && (!best || obs.observedAtMs > best.observedAtMs)) {
      best = obs;
      // Files are sorted newest mtime first; once we find an observation newer than next file's mtime, stop
      break;
    }
  }

  if (!best) {
    return { available: false, reason: 'No rate_limits events found in recent Codex sessions.' };
  }

  const normalized = normalizeCodexObservation(best, nowMs);
  return normalized || { available: false, reason: 'Could not normalize Codex rate_limits.' };
}
