/**
 * Shared crash-safe file writes for PoolDeck's local `~/.pooldeck/*.json` stores.
 *
 * - Unique temp file per write (`<file>.<pid>.<uuid>.tmp`) so concurrent writers never collide.
 * - Per-file async mutex queue so read-modify-write cycles in one process never interleave.
 * - Brief retry on transient Windows `EPERM` / `EBUSY` / `EACCES` rename failures
 *   (antivirus scanners, indexers, or another reader briefly holding the target open).
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const TRANSIENT_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_RETRY_DELAYS_MS = [15, 40, 90, 180, 350];
const fileLocks = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `task` exclusively for `filePath` within this process (FIFO queue per resolved path).
 * Never nest two locks on the same path — the inner call would wait on the outer one forever.
 */
export function withFileLock(filePath, task) {
  const key = path.resolve(filePath).toLowerCase();
  const previous = fileLocks.get(key) ?? Promise.resolve();
  const run = previous.then(() => task());
  const tail = run.catch(() => {});
  fileLocks.set(key, tail);
  tail.then(() => {
    if (fileLocks.get(key) === tail) fileLocks.delete(key);
  });
  return run;
}

async function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(from, to);
      return;
    } catch (err) {
      const delay = RENAME_RETRY_DELAYS_MS[attempt];
      if (!TRANSIENT_FS_CODES.has(err?.code) || delay === undefined) throw err;
      await sleep(delay);
    }
  }
}

/** Writes `text` to `filePath` via a unique temp file + rename. Caller must hold the file lock. */
export async function writeFileAtomicUnlocked(filePath, text) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmpPath, text, 'utf8');
    await renameWithRetry(tmpPath, filePath);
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
