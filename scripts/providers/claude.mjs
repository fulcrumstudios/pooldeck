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
    const sid = String(parsed.sessionId || fallbackSessionId);
    const cost = typeof parsed.totalCostUSD === 'number' && Number.isFinite(parsed.totalCostUSD) ? Math.max(0, parsed.totalCostUSD) : 0;
    const startMs = typeof parsed.startTime === 'number' && Number.isFinite(parsed.startTime) ? parsed.startTime : fallbackMs;
    const models = parsed.modelUsage && typeof parsed.modelUsage === 'object' ? Object.keys(parsed.modelUsage) : [];

    const prev = bySession.get(sid);
    const earliestMs = prev ? Math.min(prev.earliestMs || Infinity, startMs || fallbackMs) : (startMs || fallbackMs);
    if (!prev || cost >= prev.totalCostUSD) {
      bySession.set(sid, {
        sessionId: sid,
        totalCostUSD: cost,
        activityMs: startMs || fallbackMs,
        earliestMs,
        models: Array.from(new Set([...(prev?.models || []), ...models])),
      });
    } else if (earliestMs < prev.earliestMs) {
      prev.earliestMs = earliestMs;
    }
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

export async function readClaudeTelemetry({ claudeHome = path.join(os.homedir(), '.claude'), nowMs = Date.now() } = {}) {
  const projectsDir = path.join(claudeHome, 'projects');
  let projectDirs;
  try {
    projectDirs = await fs.readdir(projectsDir, { withFileTypes: true });
  } catch {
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
            } catch {
              return null;
            }
          })
        );
        return stats.filter(Boolean);
      } catch {
        return [];
      }
    })
  );

  const files = dirResults.flat().sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (files.length === 0) return aggregateClaudeSessions([], nowMs);

  const parsedList = await Promise.all(
    files.slice(0, MAX_FILES_TO_SCAN).map((f) =>
      sessionParseCache.parse(f, (tail) => extractClaudeCostStatesFromText(tail, f.fallbackSid, f.mtimeMs))
    )
  );

  const mergedBySession = new Map();
  for (const extracted of parsedList) {
    for (const [sid, rec] of extracted.entries()) {
      const prev = mergedBySession.get(sid);
      const earliestMs = prev ? Math.min(prev.earliestMs || Infinity, rec.earliestMs || rec.activityMs) : (rec.earliestMs || rec.activityMs);
      if (!prev || rec.totalCostUSD >= prev.totalCostUSD) {
        mergedBySession.set(sid, {
          ...rec,
          activityMs: Math.max(rec.activityMs, prev?.activityMs || 0),
          earliestMs,
          models: Array.from(new Set([...(prev?.models || []), ...rec.models])),
        });
      } else {
        prev.earliestMs = earliestMs;
      }
    }
  }
  return aggregateClaudeSessions(Array.from(mergedBySession.values()), nowMs);
}
