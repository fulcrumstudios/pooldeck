/**
 * Shared crash-safe file access for PoolDeck's local JSON stores and the client configs its installer edits.
 *
 * - Unique temp file per write (`<file>.<pid>.<uuid>.tmp`) + rename, so a crash never leaves a truncated file.
 * - `withFileLock` serializes read-modify-write cycles: a FIFO queue inside this process, plus a lock directory against
 *   the other PoolDeck processes (the bridge and one MCP server per agent session share `~/.pooldeck`).
 * - Brief retry on transient Windows `EPERM` / `EBUSY` / `EACCES` failures
 *   (antivirus scanners, indexers, or another reader briefly holding the target open).
 */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { stripBom } from './localState.mjs';

const TRANSIENT_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RETRY_DELAYS_MS = [15, 40, 90, 180, 350];
const LOCK_STALE_MS = 10_000;
const LOCK_MAX_WAIT_MS = 4_000;
const LOCK_POLL_MS = 20;
const fileLocks = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function retryTransient(operation) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      const delay = RETRY_DELAYS_MS[attempt];
      if (!TRANSIENT_FS_CODES.has(err?.code) || delay === undefined) throw err;
      await sleep(delay);
    }
  }
}

/**
 * Takes the cross-process lock `<file>.lock` (a directory, the same convention as `proper-lockfile`, which other tools
 * use on shared configs) and returns its release function. Best effort: a crashed holder is evicted after 10s, and a
 * caller that cannot get the lock proceeds without it instead of failing the user's action.
 */
async function acquireProcessLock(filePath) {
  const lockPath = `${filePath}.lock`;
  const deadline = Date.now() + LOCK_MAX_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      await fs.mkdir(lockPath);
      const { mtimeMs } = await fs.stat(lockPath);
      return async () => {
        // After a long stall the lock may have been evicted and now belong to someone else.
        const current = await fs.stat(lockPath).catch(() => null);
        if (current?.mtimeMs === mtimeMs) await fs.rmdir(lockPath).catch(() => {});
      };
    } catch (err) {
      if (err?.code === 'ENOENT') {
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        continue;
      }
      // Windows reports a lock directory that is just being removed as EPERM rather than EEXIST.
      if (err?.code !== 'EEXIST' && !TRANSIENT_FS_CODES.has(err?.code)) break;
      const held = await fs.stat(lockPath).catch(() => null);
      if (held && Date.now() - held.mtimeMs > LOCK_STALE_MS) await fs.rmdir(lockPath).catch(() => {});
      await sleep(LOCK_POLL_MS);
    }
  }
  return async () => {};
}

/**
 * Runs `task` exclusively for `filePath` (FIFO within this process, then against other processes).
 * Never nest two locks on the same path — the inner call would wait on the outer one forever.
 */
export function withFileLock(filePath, task) {
  const resolved = path.resolve(filePath);
  const key = resolved.toLowerCase();
  const previous = fileLocks.get(key) ?? Promise.resolve();
  const run = previous.then(async () => {
    const release = await acquireProcessLock(resolved);
    try {
      return await task();
    } finally {
      await release();
    }
  });
  const tail = run.catch(() => {});
  fileLocks.set(key, tail);
  tail.then(() => {
    if (fileLocks.get(key) === tail) fileLocks.delete(key);
  });
  return run;
}

/** Writes `text` to `filePath` via a unique temp file + rename. Caller must hold the file lock. */
export async function writeFileAtomicUnlocked(filePath, text) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  // The rename replaces the old file, so a private client config (0600) must not come back world-readable.
  const existing = await fs.stat(filePath).catch(() => null);
  try {
    await fs.writeFile(tmpPath, text, { encoding: 'utf8', mode: existing ? existing.mode & 0o777 : undefined });
    await retryTransient(() => fs.rename(tmpPath, filePath));
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

/** Serialized atomic write (acquires the per-file lock). */
export function writeFileAtomic(filePath, text) {
  return withFileLock(filePath, () => writeFileAtomicUnlocked(filePath, text));
}

export function writeJsonFileAtomic(filePath, data) {
  return writeFileAtomic(filePath, JSON.stringify(data, null, 2));
}

/** File text without a BOM, or `null` when the file does not exist. Any other failure is thrown. */
export async function readTextIfExists(filePath) {
  try {
    return stripBom(await retryTransient(() => fs.readFile(filePath, 'utf8')));
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

/** Parsed JSON for display-only readers; `null` when the file is missing, unreadable, or damaged. */
export async function readJsonOrNull(filePath) {
  try {
    return JSON.parse((await readTextIfExists(filePath)) ?? 'null');
  } catch {
    return null;
  }
}

/**
 * Parsed JSON object for a read-modify-write cycle, or `null` to start fresh. Defaults must never silently replace data
 * that is merely hard to read, so an unreadable file throws and a damaged one is kept as `<file>.corrupt-<date>`.
 */
export async function readJsonForUpdate(filePath) {
  const text = await readTextIfExists(filePath);
  if (!text?.trim()) return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    /* damaged: kept below */
  }
  const keptPath = `${filePath}.corrupt-${new Date().toISOString().slice(0, 10)}`;
  await fs.copyFile(filePath, keptPath, constants.COPYFILE_EXCL).catch(() => {});
  return null;
}
