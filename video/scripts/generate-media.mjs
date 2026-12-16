import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIDEO_DIR = path.resolve(__dirname, '..');
const GEN_DIR = path.join(VIDEO_DIR, 'public', 'generated');
const TIMING_PATH = path.join(VIDEO_DIR, 'src', 'timing.json');

const FPS = 30;
const VOICE = process.env.POOLDECK_VOICE || 'Puck';

export const SCRIPT_BEATS = [
  {
    id: 'beat-1',
    title: 'Multi-Lab Quota Chaos',
    padBeforeSec: 0.3,
    padAfterSec: 0.55,
    style:
      'warm, calm, relatable conversational product explainer, slightly empathetic, relaxed natural pace',
    script:
      "If you pay for Google AI — plus Codex or Claude — you don't have one usage limit. You have over a dozen separate pools on different timers. It's way too easy to lose track, or leave your best tools untouched.",
    captions: [
      { atRatio: 0.0, text: "If you pay for Google AI — plus Codex or Claude — you don't have one limit." },
      { atRatio: 0.4, text: 'You have over a dozen separate pools on different timers.' },
      { atRatio: 0.72, text: "It's easy to lose track — or leave your best tools untouched." },
    ],
  },
  {
    id: 'beat-2',
    title: 'One Calm View + API Value Mode',
    padBeforeSec: 0.25,
    padAfterSec: 0.55,
    style: 'warm, clear, reassuring conversational explainer, calm relief and crisp diction',
    script:
      'So I built PoolDeck — a free, local command center that puts every subscription in one calm view. Flip on API Value Mode to see over sixteen thousand dollars in monthly headroom, live timers, and one-click credit claims.',
    captions: [
      { atRatio: 0.0, text: 'So I built PoolDeck — a free, local command center for every AI plan.' },
      { atRatio: 0.48, text: 'Flip on API $ Value Mode to see $16.5K/mo in monthly headroom —' },
      { atRatio: 0.76, text: 'plus live reset timers and one-click credit claims.' },
    ],
  },
  {
    id: 'beat-3',
    title: 'Instant Task Router + Colab GPU & Flow',
    padBeforeSec: 0.3,
    padAfterSec: 0.65,
    style: 'friendly, practical, helpful conversational explainer, natural upbeat clarity',
    script:
      "Not sure which tool to open? Type what you're building — like Veo clips or a 4K Colab GPU render. PoolDeck checks what's open right now and routes you to the coolest pool.",
    captions: [
      { atRatio: 0.0, text: "Not sure which tool to open? Just type what you're building —" },
      { atRatio: 0.34, text: 'like "veo" clips or a 4K "colab" GPU render.' },
      { atRatio: 0.64, text: 'PoolDeck checks live balances and routes you to the coolest open pool.' },
    ],
  },
  {
    id: 'beat-4',
    title: 'One-Click Session Awareness',
    padBeforeSec: 0.3,
    padAfterSec: 0.6,
    style: 'warm, confident, clear conversational explainer highlighting a breakthrough quality-of-life feature',
    script:
      'Best of all — click once to make your coding sessions automatically aware of your plan. Every new Antigravity, Claude Code, Cursor, or Codex session gets a tiny Turn-Zero brief with your Flow credits, Colab GPUs, and open pools — so it stops settling for basic defaults.',
    captions: [
      { atRatio: 0.0, text: 'Click once to make your coding sessions automatically aware of your plan.' },
      { atRatio: 0.31, text: 'Antigravity, Claude Code, Cursor, Gemini CLI & Codex — wired in 1 click.' },
      { atRatio: 0.58, text: 'Every new session gets a Turn-0 brief with your Flow, Colab & open pools.' },
    ],
  },
  {
    id: 'beat-5',
    title: 'Multi-Lab Council & Predictive Next Moves',
    padBeforeSec: 0.3,
    padAfterSec: 0.5,
    style: 'warm, engaging, curious conversational tone, natural flow into the final idea',
    script:
      'PoolDeck even convenes a multi-lab council across Gemini, Codex, and Claude to keep your workflows sharp — and scans your local repos to surface Next Moves with Where-It-Left-Off briefs, like using idle Flow credits for a 1080p launch clip.',
    captions: [
      { atRatio: 0.0, text: 'Convene a high-effort council across Gemini, Codex & Claude.' },
      { atRatio: 0.47, text: 'Scan local repos for Next Moves with Where-It-Left-Off briefs —' },
      { atRatio: 0.76, text: 'like using idle Flow credits for a 1080p launch reveal clip.' },
    ],
  },
  {
    id: 'beat-6',
    title: 'Meta Flow Punchline',
    padBeforeSec: 0.25,
    padAfterSec: 2.1,
    style: 'warm, light amused smile in voice, playful and natural — not cheesy',
    script:
      "Wait… that's actually not a bad idea. In fact, that's how we made this shot right here.",
    captions: [
      { atRatio: 0.0, text: "Wait… that's actually not a bad idea." },
      { atRatio: 0.48, text: "In fact, that's how we made this shot right here." },
    ],
  },
  {
    id: 'beat-7',
    title: 'Phone Sync QR & Open Source CTA',
    padBeforeSec: 0.25,
    padAfterSec: 1.9,
    style: 'calm, confident, warm closing product narrator',
    script:
      'Sync desktop to phone with an instant QR code or private Google Drive. No backend, no tracking — completely free and open source. Try PoolDeck at the link below.',
    captions: [
      { atRatio: 0.0, text: 'Sync desktop to phone with an instant QR code or private Google Drive.' },
      { atRatio: 0.44, text: 'No backend, no tracking — completely free and open source.' },
      { atRatio: 0.82, text: 'Try PoolDeck at pooldeck.fulcrumstudios.dev' },
    ],
  },
];

function probeDurationSec(filePath) {
  const out = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      filePath,
    ],
    { encoding: 'utf8' }
  ).trim();
  const parsed = Number.parseFloat(out);
  if (Number.isNaN(parsed) || parsed <= 0) {
    throw new Error(`Could not probe duration for ${filePath}: "${out}"`);
  }
  return parsed;
}

function normalizeVoiceWav(rawWavPath, finalWavPath) {
  const rawDur = probeDurationSec(rawWavPath);
  const fadeOutStart = Math.max(0, rawDur - 0.04);
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-i',
      rawWavPath,
      '-af',
      `afade=t=in:st=0:d=0.03,afade=t=out:st=${fadeOutStart.toFixed(3)}:d=0.04`,
      '-ar',
      '48000',
      '-ac',
      '2',
      finalWavPath,
    ],
    { stdio: 'pipe' }
  );
}

function generateTtsBeats() {
  const results = [];
  const regen = process.env.FORCE_REGEN === '1' || process.env.FORCE_REGEN_TTS === '1';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pooldeck-tts-'));

  try {
    for (const beat of SCRIPT_BEATS) {
      const outFile = path.join(GEN_DIR, `${beat.id}.wav`);
      if (!fs.existsSync(outFile) || regen) {
        const rawFile = path.join(tmpDir, `${beat.id}-raw.wav`);
        console.log(`Generating TTS (${VOICE}) for ${beat.id}...`);
        execFileSync(
          'gemini-api',
          [
            'tts',
            beat.script,
            '--voice',
            VOICE,
            '--style',
            beat.style,
            '--language',
            'en-US',
            '--out',
            rawFile,
            '--output-format',
            'json',
          ],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
        );
        if (!fs.existsSync(rawFile)) {
          throw new Error(`gemini-api tts did not produce ${rawFile}`);
        }
        normalizeVoiceWav(rawFile, outFile);
      } else {
        console.log(`Reusing existing ${beat.id}.wav`);
      }

      const audioSec = probeDurationSec(outFile);
      results.push({ beat, audioSec });
      console.log(`  ${beat.id}: ${audioSec.toFixed(2)}s`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  return results;
}

function main() {
  fs.mkdirSync(GEN_DIR, { recursive: true });

  const beatResults = generateTtsBeats();

  let musicFile = null;
  for (const cand of ['bg-music.mp3', 'bg-music.wav', 'bg-music.m4a']) {
    if (fs.existsSync(path.join(GEN_DIR, cand))) {
      musicFile = `generated/${cand}`;
      break;
    }
  }
  if (!musicFile) {
    throw new Error(`Missing background music in ${GEN_DIR} (expected bg-music.mp3).`);
  }
  console.log(`Using background music: ${musicFile} (${probeDurationSec(path.join(VIDEO_DIR, 'public', musicFile)).toFixed(1)}s)`);

  const metaVideoPath = path.join(GEN_DIR, 'meta-flow-clip.mp4');
  const hasMetaVideo = fs.existsSync(metaVideoPath);
  const metaVideoDurationSec = hasMetaVideo ? probeDurationSec(metaVideoPath) : 6.0;
  console.log(`Meta Flow clip: ${hasMetaVideo ? `${metaVideoDurationSec.toFixed(2)}s real Flow clip` : 'fallback 3D CSS'}`);

  let cursorFrame = 0;
  const beats = beatResults.map(({ beat, audioSec }) => {
    const rawSec = beat.padBeforeSec + audioSec + beat.padAfterSec;
    // Keep Beat 6 cleanly within the real Flow video clip so there is zero static end-frame freeze
    const minSec =
      beat.id === 'beat-6' && hasMetaVideo
        ? Math.min(metaVideoDurationSec - 0.05, Math.max(beat.padBeforeSec + audioSec + 0.9, rawSec))
        : rawSec;
    const durationFrames = Math.ceil(minSec * FPS);
    const audioStartFrame = Math.round(beat.padBeforeSec * FPS);
    const audioFrames = Math.ceil(audioSec * FPS);
    const entry = {
      id: beat.id,
      title: beat.title,
      startFrame: cursorFrame,
      durationFrames,
      audioStartFrame,
      audioFrames,
      audioSec: Math.round(audioSec * 1000) / 1000,
      audioFile: `generated/${beat.id}.wav`,
      captions: beat.captions,
    };
    cursorFrame += durationFrames;
    return entry;
  });

  const timing = {
    fps: FPS,
    width: 1920,
    height: 1080,
    voice: VOICE,
    hasMusic: Boolean(musicFile),
    musicFile,
    hasMetaVideo,
    metaVideoFile: hasMetaVideo ? 'generated/meta-flow-clip.mp4' : null,
    metaVideoDurationSec: Math.round(metaVideoDurationSec * 1000) / 1000,
    totalFrames: cursorFrame,
    totalSeconds: Math.round((cursorFrame / FPS) * 100) / 100,
    beats,
  };

  fs.writeFileSync(TIMING_PATH, JSON.stringify(timing, null, 2) + '\n');
  console.log(`\nWrote ${TIMING_PATH}`);
  console.log(`Total timeline: ${timing.totalSeconds}s (${timing.totalFrames} frames @ ${FPS}fps)`);
}

main();
