import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIDEO_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(VIDEO_DIR, 'out');
const RAW_MP4 = path.join(OUT_DIR, 'pooldeck-explainer-raw.mp4');
const FINAL_MP4 = path.join(OUT_DIR, 'pooldeck-explainer-1080p.mp4');
const FRAMES_DIR = path.join(OUT_DIR, 'keyframes');

function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(FRAMES_DIR, { recursive: true });

  const entryPoint = path.join(VIDEO_DIR, 'src', 'index.ts');
  console.log('Bundling Remotion composition...');
  const bundleLocation = await bundle({
    entryPoint,
    publicDir: path.join(VIDEO_DIR, 'public'),
  });

  const browserExecutable = findChromeExecutable();
  console.log('Using browser:', browserExecutable || 'Remotion default');

  const composition = await selectComposition({
    serveUrl: bundleLocation,
    id: 'PoolDeckExplainer',
    browserExecutable,
  });

  console.log(
    `Rendering ${composition.id}: ${composition.width}x${composition.height} @ ${composition.fps}fps (${composition.durationInFrames} frames = ${(composition.durationInFrames / composition.fps).toFixed(2)}s)...`
  );

  await renderMedia({
    composition,
    serveUrl: bundleLocation,
    codec: 'h264',
    pixelFormat: 'yuv420p',
    crf: 18,
    audioCodec: 'aac',
    audioBitrate: '192k',
    outputLocation: RAW_MP4,
    browserExecutable,
    onProgress: ({ progress }) => {
      const pct = Math.round(progress * 100);
      if (pct % 20 === 0) process.stdout.write(`\rRender progress: ${pct}%`);
    },
  });
  console.log('\nRaw render complete.');

  // Broadcast loudness normalization (-14 LUFS) + faststart moov atom for instant web playback
  console.log('Mastering audio (-14 LUFS) and optimizing MP4 for web streaming...');
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-i',
      RAW_MP4,
      '-c:v',
      'copy',
      '-af',
      'loudnorm=I=-14:TP=-1.5:LRA=11',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '48000',
      '-movflags',
      '+faststart',
      FINAL_MP4,
    ],
    { stdio: 'inherit' }
  );

  // Clean intermediate raw file
  if (fs.existsSync(RAW_MP4)) fs.unlinkSync(RAW_MP4);

  // Probe final output metadata
  const probe = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration,size:stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate',
      '-of',
      'json',
      FINAL_MP4,
    ],
    { encoding: 'utf8' }
  );
  console.log('\nFinal MP4 metadata:\n', probe);

  // Extract 15 representative inspection keyframes covering every beat, click, and spotlight
  const durationSec = Number(JSON.parse(probe).format.duration);
  const ratios = [0.05, 0.21, 0.25, 0.29, 0.33, 0.39, 0.44, 0.51, 0.56, 0.62, 0.68, 0.76, 0.83, 0.89, 0.96];
  for (let i = 0; i < ratios.length; i += 1) {
    const ts = Math.max(0.2, Math.min(durationSec - 0.2, durationSec * ratios[i])).toFixed(2);
    const framePath = path.join(FRAMES_DIR, `keyframe-${i + 1}.png`);
    execFileSync(
      'ffmpeg',
      ['-y', '-ss', ts, '-i', FINAL_MP4, '-frames:v', '1', framePath],
      { stdio: 'pipe' }
    );
  }
  console.log(`Extracted ${ratios.length} inspection keyframes into ${FRAMES_DIR}`);
  console.log(`DONE: ${FINAL_MP4}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
