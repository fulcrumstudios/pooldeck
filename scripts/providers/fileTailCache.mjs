/**
 * Shared read-only helpers for append-only JSONL logs: bounded tail reads plus an mtime+size keyed parse cache, so
 * repeated bridge/MCP polls skip re-reading and re-parsing session logs that have not changed.
 */
import fs from 'node:fs/promises';

/** The last `maxBytes` of a file as text, or `null` when it cannot be read. The first line may be cut off. */
export async function readTailUtf8(filePath, fileSize, maxBytes) {
  let fh;
  try {
    fh = await fs.open(filePath, 'r');
    const length = Math.min(fileSize, maxBytes);
    const start = Math.max(0, fileSize - length);
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, start);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

/** Bounded cache of `parse(tailText)` results per file. A changed mtime or size, or a failed read, is never served from it. */
export function createTailParseCache({ maxEntries = 256, tailBytes }) {
  const entries = new Map();

  return {
    async parse(file, parseFn, onReadError) {
      const hit = entries.get(file.full);
      if (hit && hit.mtimeMs === file.mtimeMs && hit.size === file.size) return hit.value;
      const text = await readTailUtf8(file.full, file.size, tailBytes);
      if (text === null) {
        onReadError?.();
        return parseFn('');
      }
      const value = parseFn(text);
      entries.delete(file.full); // re-inserting keeps the oldest parse first in line for eviction
      entries.set(file.full, { mtimeMs: file.mtimeMs, size: file.size, value });
      if (entries.size > maxEntries) entries.delete(entries.keys().next().value);
      return value;
    },
  };
}
