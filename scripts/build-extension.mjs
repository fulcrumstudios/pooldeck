#!/usr/bin/env node
/** Builds PoolDeck MV3 Chrome Extension into `extension/dist/` using esbuild + zero-dep PNG icons. */
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = path.join(ROOT, 'extension');
const DIST_DIR = path.join(EXT_DIR, 'dist');
const ICONS_DIR = path.join(DIST_DIR, 'icons');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const tb = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([tb, data])), 0);
  return Buffer.concat([len, tb, data, crc]);
}

function generateIconPng(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const r = size * 0.24, c = size / 2, rIn = size * 0.31, rOut = size * 0.38;
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    for (let x = 0; x < size; x++) {
      const px = row + 1 + x * 4;
      const dx = Math.max(0, Math.abs(x + 0.5 - c) - (c - r));
      const dy = Math.max(0, Math.abs(y + 0.5 - c) - (c - r));
      if (Math.hypot(dx, dy) > r) continue;
      const t = (x + y) / (2 * size);
      let R = Math.round(37 * (1 - t) + 16 * t), G = Math.round(99 * (1 - t) + 185 * t), B = Math.round(235 * (1 - t) + 129 * t);
      const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
      if (d >= rIn && d <= rOut) {
        [R, G, B] = Math.atan2(y + 0.5 - c, x + 0.5 - c) < Math.PI * 0.65 ? [248, 250, 252] : [15, 23, 42];
      }
      raw[px] = R; raw[px + 1] = G; raw[px + 2] = B; raw[px + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);
}

async function tryCreateZip(distDir, zipPath) {
  await fs.rm(zipPath, { force: true }); // `zip` would otherwise add to the old archive and keep removed files
  const quoted = (p) => `'${p.replace(/'/g, "''")}'`;
  const [cmd, args, opts] = process.platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-Command', `Compress-Archive -Path ${quoted(`${distDir}\\*`)} -DestinationPath ${quoted(zipPath)}`], { windowsHide: true, timeout: 15_000 }]
    : ['zip', ['-r', '-q', zipPath, '.'], { cwd: distDir, timeout: 15_000 }];
  return new Promise((resolve) => {
    execFile(cmd, args, opts, (err) => resolve(!err));
  });
}

await fs.rm(DIST_DIR, { recursive: true, force: true });
await fs.mkdir(ICONS_DIR, { recursive: true });
await Promise.all([
  build({ entryPoints: ['content-observer.ts', 'pooldeck-bridge.ts'].map((f) => path.join(EXT_DIR, 'src', f)), outdir: DIST_DIR, bundle: true, format: 'iife', target: 'chrome120', minify: true }),
  build({ entryPoints: ['background.ts', 'popup.ts'].map((f) => path.join(EXT_DIR, 'src', f)), outdir: DIST_DIR, bundle: true, format: 'esm', target: 'chrome120', minify: true }),
  fs.copyFile(path.join(EXT_DIR, 'manifest.json'), path.join(DIST_DIR, 'manifest.json')),
  fs.copyFile(path.join(EXT_DIR, 'popup.html'), path.join(DIST_DIR, 'popup.html')),
  ...[16, 48, 128].map((sz) => fs.writeFile(path.join(ICONS_DIR, `icon-${sz}.png`), generateIconPng(sz))),
]);
const zipPath = path.join(EXT_DIR, 'pooldeck-extension-v2.zip');
const zipped = await tryCreateZip(DIST_DIR, zipPath);
console.log(`Built PoolDeck Extension MV3 -> ${DIST_DIR}${zipped ? ` (+ ${zipPath})` : ''}`);
