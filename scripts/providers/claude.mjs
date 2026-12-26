/**
 * Read-only local activity & rolling window tracker for Anthropic Claude Code (`~/.claude/projects/`).
 * Reports API-equivalent USD activity + estimated 5h/7d reset timestamps using mtime+size tail caching.
 * Never reads `.credentials.json` or any auth files.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTailParseCache } from './fileTailCache.mjs';

const SEVEN_DAYS_MS = 7 * 24 * 3600 * 1000;
const FIVE_HOURS_MS = 5 * 3600 * 1000;
const ONE_DAY_MS = 24 * 3600 * 1000;
const MAX_FILES_TO_SCAN = 120;

const sessionParseCache = createTailParseCache({ tailBytes: 256 * 1024 });
const roundUsd = (n) => Math.round(Math.max(0, n) * 100) / 100;

/** Costs are cumulative per session, so the highest total counts; times and models accumulate over all its snapshots. */
function addSessionRecord(bySession, rec) {
  const prev = bySession.get(rec.sessionId);
  bySession.set(rec.sessionId, !prev ? rec : {
    sessionId: rec.sessionId,
    totalCostUSD: Math.max(prev.totalCostUSD, rec.totalCostUSD),
    activityMs: Math.max(prev.activityMs, rec.activityMs),
    earliestMs: Math.min(prev.earliestMs, rec.earliestMs),
    models: [...new Set([...prev.models, ...rec.models])],
  });
}

const positiveNumber = (n) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);

export function extractClaudeCostStatesFromText(jsonlText, fallbackSessionId = 'unknown', fallbackMs = 0) {
  const bySession = new Map();
  if (!jsonlText || typeof jsonlText !== 'string') return bySession;

  for (const rawLine of jsonlText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes('"cost-state"')) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (parsed?.type !== 'cost-state') continue;
    const startMs = positiveNumber(parsed.startTime) || fallbackMs;
    addSessionRecord(bySession, {
      sessionId: String(parsed.sessionId || fallbackSessionId),
      totalCostUSD: positiveNumber(parsed.totalCostUSD),
      // Sessions can run for many hours, so the last activity is the end of the session, not its start.
      activityMs: startMs + positiveNumber(parsed.totalDuration),
      earliestMs: startMs,
      models: parsed.modelUsage && typeof parsed.modelUsage === 'object' ? Object.keys(parsed.modelUsage) : [],
    });
  }
  return bySession;
}

export function aggregateClaudeSessions(sessionRecords, nowMs = Date.now()) {
  let usd5h = 0, usd7d = 0, s5h = 0, s24h = 0, s7d = 0, latestMs = 0;
  let earliest5h = Infinity, earliest7d = Infinity;
  const modelsSet = new Set();

  for (const rec of sessionRecords) {
    const ms = rec.activityMs;
    const ageMs = nowMs - ms;
    if (ageMs < -60_000 || ageMs > SEVEN_DAYS_MS) continue;
    const anchorMs = Math.min(ms, rec.earliestMs || ms);
    s7d += 1;
    usd7d += rec.totalCostUSD;
    if (anchorMs < earliest7d && nowMs - anchorMs <= SEVEN_DAYS_MS) earliest7d = anchorMs;
    if (ageMs <= ONE_DAY_MS) s24h += 1;
    if (ageMs <= FIVE_HOURS_MS) {
      s5h += 1;
      usd5h += rec.totalCostUSD;
      if (anchorMs < earliest5h && nowMs - anchorMs <= FIVE_HOURS_MS) earliest5h = anchorMs;
    }
    if (ms > latestMs) latestMs = ms;
    for (const m of rec.models || []) modelsSet.add(m);
  }

  return {
    available: s7d > 0,
    provider: 'anthropic',
    poolId: 'claude-code',
    subscriptionQuotaKnown: false,
    observedApiActivityUsd5h: roundUsd(usd5h),
    observedApiActivityUsd7d: roundUsd(usd7d),
    recentSessions5h: s5h,
    recentSessions24h: s24h,
    recentSessions7d: s7d,
    modelsObserved: Array.from(modelsSet).slice(0, 6),
    lastActivityAt: latestMs > 0 ? new Date(latestMs).toISOString() : null,
    estimatedPrimaryResetAt: Number.isFinite(earliest5h) ? new Date(earliest5h + FIVE_HOURS_MS).toISOString() : null,
    estimatedWeeklyResetAt: Number.isFinite(earliest7d) ? new Date(earliest7d + SEVEN_DAYS_MS).toISOString() : null,
    verifiedSource: s7d > 0 ? 'claude_local_activity' : null,
  };
}

export async function readClaudeTelemetry({ claudeHome = path.join(os.homedir(), '.claude'), nowMs = Date.now(), onReadError } = {}) {
  const projectsDir = path.join(claudeHome, 'projects');
  let projectDirs;
  try {
    projectDirs = await fs.readdir(projectsDir, { withFileTypes: true });
  } catch (err) {
    if (err?.code !== 'ENOENT') onReadError?.(err);
    return { available: false, provider: 'anthropic', poolId: 'claude-code', subscriptionQuotaKnown: false, reason: 'No ~/.claude/projects directory found.' };
  }

  const cutoffMs = nowMs - SEVEN_DAYS_MS;
  const dirResults = await Promise.all(
    projectDirs.filter((d) => d.isDirectory()).map(async (d) => {
      const subDir = path.join(projectsDir, d.name);
      try {
        const entries = await fs.readdir(subDir, { withFileTypes: true });
        const stats = await Promise.all(
          entries.filter((e) => e.isFile() && e.name.endsWith('.jsonl')).map(async (e) => {
            const full = path.join(subDir, e.name);
            try {
              const st = await fs.stat(full);
              return st.mtimeMs >= cutoffMs ? { full, mtimeMs: st.mtimeMs, size: st.size, fallbackSid: e.name.slice(0, -6) } : null;
            } catch (err) {
              if (err?.code !== 'ENOENT') onReadError?.(err);
              return null;
            }
          })
        );
        return stats.filter(Boolean);
      } catch (err) {
        if (err?.code !== 'ENOENT') onReadError?.(err);
        return [];
      }
    })
  );

  const files = dirResults.flat().sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (files.length === 0) return aggregateClaudeSessions([], nowMs);

  const parsedList = await Promise.all(
    files.slice(0, MAX_FILES_TO_SCAN).map((f) =>
      sessionParseCache.parse(f, (tail) => extractClaudeCostStatesFromText(tail, f.fallbackSid, f.mtimeMs), onReadError)
    )
  );

  const bySession = new Map();
  for (const rec of parsedList.flatMap((extracted) => [...extracted.values()])) addSessionRecord(bySession, rec);
  return aggregateClaudeSessions([...bySession.values()], nowMs);
}
