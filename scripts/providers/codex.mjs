/**
 * Read-only local telemetry adapter for OpenAI Codex CLI (`~/.codex/sessions/`).
 * Parses `rate_limits` from recent rollout JSONL logs without touching credentials or making network calls.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTailParseCache } from './fileTailCache.mjs';

const MAX_AGE_MS = 14 * 24 * 3600 * 1000;
const MAX_FILES_TO_SCAN = 24;
const ONE_DAY_MS = 24 * 3600 * 1000;
export const CODEX_LIVE_WINDOW_MS = 6 * 3600 * 1000;

const MIN_VALID_EPOCH_MS = Date.UTC(2020, 0, 1);
const rolloutParseCache = createTailParseCache({ tailBytes: 512 * 1024 });
const normalizeEpochMs = (raw) => {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  const ms = Math.round(raw < 1e12 ? raw * 1000 : raw);
  return ms >= MIN_VALID_EPOCH_MS ? ms : null;
};
const clampPct = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 100);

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

async function collectRecentJsonlFiles(dir, cutoffMs, relSegments = [], onReadError) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err?.code !== 'ENOENT') onReadError?.(err);
    return [];
  }
  const results = await Promise.all(
    entries.map(async (ent) => {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        const child = [...relSegments, ent.name];
        return isDateFolderBeforeCutoff(child, cutoffMs) ? [] : collectRecentJsonlFiles(full, cutoffMs, child, onReadError);
      }
      if (ent.isFile() && ent.name.endsWith('.jsonl')) {
        try {
          const st = await fs.stat(full);
          return st.mtimeMs >= cutoffMs ? [{ full, mtimeMs: st.mtimeMs, size: st.size }] : [];
        } catch (err) {
          if (err?.code !== 'ENOENT') onReadError?.(err);
          return [];
        }
      }
      return [];
    })
  );
  return results.flat();
}

/** `fallbackMs` dates an event that carries no timestamp of its own. */
export function extractLatestCodexRateLimitsFromText(jsonlText, fallbackMs = Date.now()) {
  if (!jsonlText || typeof jsonlText !== 'string') return null;
  const lines = jsonlText.split(/\r?\n/);
  let latest = null, latestTsMs = -1;

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line || !line.includes('"rate_limits"')) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const rl = parsed?.payload?.rate_limits;
    if (!rl || typeof rl !== 'object') continue;
    if (typeof rl.primary?.used_percent !== 'number' && typeof rl.secondary?.used_percent !== 'number') continue;
    const tsMs = typeof parsed.timestamp === 'string' && !Number.isNaN(Date.parse(parsed.timestamp)) ? Date.parse(parsed.timestamp) : 0;
    if (tsMs >= latestTsMs) {
      latestTsMs = tsMs;
      latest = { observedAtMs: tsMs || fallbackMs, rateLimits: rl };
      if (tsMs > 0) break;
    }
  }
  return latest;
}

export function normalizeCodexObservation(rawObs, nowMs = Date.now()) {
  const rl = rawObs?.rateLimits;
  if (!rl) return null;
  const observedAtMs = rawObs.observedAtMs || nowMs;
  const candidates = [rl.primary, rl.secondary].filter((w) => w && typeof w === 'object' && typeof w.used_percent === 'number');
  if (candidates.length === 0) return null;

  let shortWin = null, weeklyWin = null;
  for (const w of candidates) {
    const mins = typeof w.window_minutes === 'number' ? w.window_minutes : 0;
    if (mins >= 4320) weeklyWin = w;
    else if (mins > 0 && mins <= 720) shortWin = w;
  }
  if (!shortWin && rl.primary && rl.primary !== weeklyWin) shortWin = rl.primary;
  if (!weeklyWin && rl.secondary && rl.secondary !== shortWin) weeklyWin = rl.secondary;

  const primaryResetMs = normalizeEpochMs(shortWin?.resets_at);
  const weeklyResetMs = normalizeEpochMs(weeklyWin?.resets_at);
  const primaryExpired = Boolean(primaryResetMs && nowMs > primaryResetMs);
  const weeklyExpired = Boolean(weeklyResetMs && nowMs > weeklyResetMs);
  const codexTier = String(rl.plan_type || '').toLowerCase().includes('pro') ? 'pro' : 'plus';

  return {
    available: true,
    provider: 'openai',
    poolId: 'openai-codex',
    planType: codexTier,
    subscriptionLabel: codexTier === 'pro' ? 'ChatGPT Pro ($200/mo)' : 'ChatGPT Plus ($20/mo)',
    primaryRemainingPct: primaryExpired ? 100 : (shortWin ? clampPct(100 - shortWin.used_percent) : 100),
    weeklyRemainingPct: weeklyExpired ? 100 : (weeklyWin ? clampPct(100 - weeklyWin.used_percent) : 100),
    primaryWindowMinutes: shortWin?.window_minutes ?? 300,
    weeklyWindowMinutes: weeklyWin?.window_minutes ?? 10080,
    exactPrimaryResetAt: primaryResetMs && !primaryExpired ? new Date(primaryResetMs).toISOString() : null,
    exactWeeklyResetAt: weeklyResetMs && !weeklyExpired ? new Date(weeklyResetMs).toISOString() : null,
    observedAt: new Date(observedAtMs).toISOString(),
    freshnessState: primaryExpired || weeklyExpired ? 'reset_expected' : nowMs - observedAtMs > CODEX_LIVE_WINDOW_MS ? 'stale' : 'live',
    verifiedSource: 'codex_local_live',
    rateLimitReached: Boolean(rl.rate_limit_reached_type),
  };
}

export async function readCodexTelemetry({ codexHome = path.join(os.homedir(), '.codex'), nowMs = Date.now(), onReadError } = {}) {
  const files = await collectRecentJsonlFiles(path.join(codexHome, 'sessions'), nowMs - MAX_AGE_MS, [], onReadError);
  if (files.length === 0) return { available: false, reason: 'No recent ~/.codex/sessions rollout logs found.' };
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  let best = null;
  for (const f of files.slice(0, MAX_FILES_TO_SCAN)) {
    // The most recently written log need not hold the newest reading, but no reading is newer than its file (with 5s fs slack).
    if (best && f.mtimeMs < best.observedAtMs - 5000) break;
    const obs = await rolloutParseCache.parse(f, (tail) => extractLatestCodexRateLimitsFromText(tail, f.mtimeMs), onReadError);
    if (obs && (!best || obs.observedAtMs > best.observedAtMs)) best = obs;
  }
  return (best && normalizeCodexObservation(best, nowMs)) || { available: false, reason: 'No rate_limits events found in recent Codex sessions.' };
}
