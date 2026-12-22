/**
 * Dependency-light, synchronous access to `~/.pooldeck/live-state.json` and hook stdin.
 * The SessionStart / PreToolUse hooks run on every session or tool call, so this file must stay tiny.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ageTelemetryState } from './planState.mjs';

/** Windows PowerShell 5.1 prefixes UTF-8 files and pipes with a BOM, which `JSON.parse` rejects. */
export const stripBom = (text) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

export function getTelemetryStatePath() {
  const custom = process.env.POOLDECK_STATE_FILE?.trim();
  return custom ? path.resolve(custom) : path.join(os.homedir(), '.pooldeck', 'live-state.json');
}

/** Parsed JSON, or `null` when the file is missing, unreadable, or damaged. */
export function readJsonOrNullSync(filePath) {
  try {
    return JSON.parse(stripBom(fs.readFileSync(filePath, 'utf8')));
  } catch {
    return null;
  }
}

/** The stored telemetry as it stands now, or `null` when there is none (hooks must never fail a session). */
export function readTelemetryStateSync(filePath = getTelemetryStatePath()) {
  const parsed = readJsonOrNullSync(filePath);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? ageTelemetryState(parsed) : null;
}

/** Reads one JSON document from stdin. Returns `null` for a terminal or empty input; throws on malformed JSON. */
export function readStdinJsonSync() {
  if (process.stdin.isTTY) return null;
  const raw = stripBom(fs.readFileSync(0, 'utf8'));
  return raw.trim() ? JSON.parse(raw) : null;
}
