/**
 * Shared read-only helpers for the Codex / Claude local session adapters:
 * bounded tail reads plus an mtime+size keyed parse cache so repeated bridge/MCP polls
 * skip re-reading and re-parsing session logs that have not changed.
 */
import fs from 'node:fs/promises';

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
    return '';
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

/**
 * Creates a bounded cache of `parse(tailText)` results keyed by file path and invalidated
 * whenever the file's mtime or size changes.
 */
export function createTailParseCache({ maxEntries = 256, tailBytes }) {
  const entries = new Map();

  return {
    async parse(file, parseFn) {
      const hit = entries.get(file.full);
      if (hit && hit.mtimeMs === file.mtimeMs && hit.size === file.size) return hit.value;
      const value = parseFn(await readTailUtf8(file.full, file.size, tailBytes));
      if (entries.size >= maxEntries) entries.delete(entries.keys().next().value);
      entries.set(file.full, { mtimeMs: file.mtimeMs, size: file.size, value });
      return value;
    },
    clear() {
      entries.clear();
    },
    get size() {
      return entries.size;
    },
  };
}
