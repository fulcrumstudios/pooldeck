/**
 * Read-only local activity adapter for Anthropic Claude Code (`~/.claude/projects/`).
 *
 * IMPORTANT ARCHITECTURAL BOUNDARY:
 * Claude Code's local `cost-state` records measure API-equivalent dollar spend — NOT
 * Anthropic subscription quota percentage. This adapter strictly reports:
 *   - Observed rolling 5h & 7d API-equivalent USD activity (deduplicated per sessionId)
 *   - Session counts & active model mix
 *   - Recent sanitized project basenames
 * Subscription % remaining stays cleanly separate (Chrome Extension or Quick Match).
 * Never reads `.credentials.json` or any auth files.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTailParseCache } from './fileTailCache.mjs';

const SEVEN_DAYS_MS = 7 * 24 * 3600 * 1000;
const FIVE_HOURS_MS = 5 * 3600 * 1000;
const ONE_DAY_MS = 24 * 3600 * 1000;
const MAX_FILES_TO_SCAN = 40;
const TAIL_BYTES = 256 * 1024;

const sessionParseCache = createTailParseCache({ tailBytes: TAIL_BYTES });

function roundUsd(n) {
  return Math.round(Math.max(0, n) * 100) / 100;
}

/**
 * Pure extractor for `cost-state` lines inside a Claude Code session JSONL.
 * Deduplicates cumulative snapshots by keeping the max `totalCostUSD` per `sessionId`.
 */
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
    const cost = typeof parsed.totalCostUSD === 'number' && Number.isFinite(parsed.totalCostUSD)
      ? Math.max(0, parsed.totalCostUSD)
      : 0;
    const startMs =
      typeof parsed.startTime === 'number' && Number.isFinite(parsed.startTime)
        ? parsed.startTime
        : fallbackMs;
    const models =
      parsed.modelUsage && typeof parsed.modelUsage === 'object'
        ? Object.keys(parsed.modelUsage)
        : [];

    const prev = bySession.get(sid);
    if (!prev || cost >= prev.totalCostUSD) {
      bySession.set(sid, {
        sessionId: sid,
        totalCostUSD: cost,
        activityMs: startMs || fallbackMs,
        models: Array.from(new Set([...(prev?.models || []), ...models])),
      });
    }
  }

  return bySession;
}

/**
 * Aggregates deduplicated Claude session maps into honest 5h/24h/7d activity metrics.
 */
export function aggregateClaudeSessions(sessionRecords, nowMs = Date.now()) {
  let observedApiUsd5h = 0;
  let observedApiUsd7d = 0;
  let sessions5h = 0;
  let sessions24h = 0;
  let sessions7d = 0;
  let latestActivityMs = 0;
  const modelsSet = new Set();

  for (const rec of sessionRecords) {
    const ageMs = nowMs - rec.activityMs;
    if (ageMs < -60_000 || ageMs > SEVEN_DAYS_MS) continue;
    sessions7d += 1;
    observedApiUsd7d += rec.totalCostUSD;
    if (ageMs <= ONE_DAY_MS) sessions24h += 1;
    if (ageMs <= FIVE_HOURS_MS) {
      sessions5h += 1;
      observedApiUsd5h += rec.totalCostUSD;
    }
    if (rec.activityMs > latestActivityMs) latestActivityMs = rec.activityMs;
    for (const m of rec.models || []) modelsSet.add(m);
  }

  return {
    available: sessions7d > 0,
    provider: 'anthropic',
    poolId: 'claude-code',
    subscriptionQuotaKnown: false,
    observedApiActivityUsd5h: roundUsd(observedApiUsd5h),
    observedApiActivityUsd7d: roundUsd(observedApiUsd7d),
    recentSessions5h: sessions5h,
    recentSessions24h: sessions24h,
    recentSessions7d: sessions7d,
    modelsObserved: Array.from(modelsSet).slice(0, 6),
    lastActivityAt: latestActivityMs > 0 ? new Date(latestActivityMs).toISOString() : null,
    verifiedSource: sessions7d > 0 ? 'claude_local_activity' : null,
  };
}

export async function readClaudeTelemetry({
  claudeHome = path.join(os.homedir(), '.claude'),
  nowMs = Date.now(),
} = {}) {
  const projectsDir = path.join(claudeHome, 'projects');
  let projectDirs;
  try {
    projectDirs = await fs.readdir(projectsDir, { withFileTypes: true });
  } catch {
    return {
      available: false,
      provider: 'anthropic',
      poolId: 'claude-code',
      subscriptionQuotaKnown: false,
      reason: 'No ~/.claude/projects directory found.',
    };
  }

  const cutoffMs = nowMs - SEVEN_DAYS_MS;
  const files = [];
  for (const d of projectDirs) {
    if (!d.isDirectory()) continue;
    const subDir = path.join(projectsDir, d.name);
    let entries;
    try {
      entries = await fs.readdir(subDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith('.jsonl')) continue;
      const full = path.join(subDir, ent.name);
      try {
        const st = await fs.stat(full);
        if (st.mtimeMs >= cutoffMs) {
          files.push({ full, mtimeMs: st.mtimeMs, size: st.size, fallbackSid: ent.name.replace(/\.jsonl$/, '') });
        }
      } catch {
        // Ignore transient locked file
      }
    }
  }

  if (files.length === 0) {
    return {
      available: false,
      provider: 'anthropic',
      poolId: 'claude-code',
      subscriptionQuotaKnown: false,
      observedApiActivityUsd5h: 0,
      observedApiActivityUsd7d: 0,
      recentSessions5h: 0,
      recentSessions24h: 0,
      recentSessions7d: 0,
      modelsObserved: [],
      lastActivityAt: null,
      verifiedSource: null,
    };
  }

  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const mergedBySession = new Map();

  for (const f of files.slice(0, MAX_FILES_TO_SCAN)) {
    // Cache is keyed by mtime+size, and fallbackSid/mtimeMs derive from the same file, so hits stay exact
    const extracted = await sessionParseCache.parse(f, (tail) =>
      extractClaudeCostStatesFromText(tail, f.fallbackSid, f.mtimeMs)
    );
    for (const [sid, rec] of extracted.entries()) {
      const prev = mergedBySession.get(sid);
      if (!prev || rec.totalCostUSD >= prev.totalCostUSD) {
        mergedBySession.set(sid, {
          ...rec,
          activityMs: Math.max(rec.activityMs, prev?.activityMs || 0),
          models: Array.from(new Set([...(prev?.models || []), ...rec.models])),
        });
      }
    }
  }

  return aggregateClaudeSessions(Array.from(mergedBySession.values()), nowMs);
}
