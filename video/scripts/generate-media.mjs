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
const TTS_FALLBACK_MODELS = process.env.POOLDECK_TTS_MODEL
  ? [process.env.POOLDECK_TTS_MODEL]
  : ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts', 'gemini-3.1-flash-tts-preview', 'gemini-2.5-pro-preview-tts'];

export const SCRIPT_BEATS = [
  {
    id: 'beat-1',
    title: 'Google AI Pool Chaos & Hidden Tools',
    padBeforeSec: 0.3,
    padAfterSec: 0.55,
    style:
      'warm, calm, relatable conversational product explainer, slightly empathetic, relaxed natural pace',
    script:
      "If you pay for Google AI Pro or Ultra, you don't have one usage limit. You have over a dozen separate pools — Flow, Colab GPUs, NotebookLM, AI Studio, and Antigravity — on different timers. It's easy to leave your best tools untouched.",
    captions: [
      { atRatio: 0.0, text: "If you pay for Google AI Pro or Ultra, you don't have one usage limit." },
      { atRatio: 0.36, text: 'Over a dozen pools — Flow, Colab GPUs, NotebookLM, AI Studio & Antigravity.' },
      { atRatio: 0.74, text: "All on different timers — it's easy to leave your best tools untouched." },
    ],
  },
  {
    id: 'beat-2',
    title: 'One Calm View + Unclaimed Credits + Optional Claude & GPT',
    padBeforeSec: 0.25,
    padAfterSec: 0.55,
    style: 'warm, clear, reassuring conversational explainer, calm relief and crisp diction',
    script:
      'So we built PoolDeck — a free, local command center for your whole Google AI plan. Flip on API Value Mode to see your dollar headroom, reset timers, and one-click links for monthly credits you might not even know were unclaimed — plus optional Claude and GPT pools right beside Google.',
    captions: [
      { atRatio: 0.0, text: 'So we built PoolDeck — a free, local command center for your Google AI plan.' },
      { atRatio: 0.32, text: 'Flip on API $ Value Mode for live dollar headroom and reset timers —' },
      { atRatio: 0.53, text: 'plus 1-click links for monthly credits you might not even know were unclaimed.' },
      { atRatio: 0.8, text: 'Optional: connect Claude & GPT pools to track them right beside Google.' },
    ],
  },
  {
    id: 'beat-3',
    title: 'Discover & Route Google Tools (Flow, Colab, NotebookLM, AI Studio)',
    padBeforeSec: 0.3,
    padAfterSec: 0.65,
    style: 'friendly, practical, helpful conversational explainer, natural upbeat clarity',
    script:
      "Not sure which Google tool fits? Type what you're building — like Veo clips in Google Flow or a 4K Colab GPU render. PoolDeck checks every live balance and routes you straight to the best open pool.",
    captions: [
      { atRatio: 0.0, text: "Not sure which Google tool fits? Just type what you're building —" },
      { atRatio: 0.3, text: 'like "veo" clips in Google Flow or a 4K "colab" GPU render.' },
      { atRatio: 0.64, text: 'PoolDeck checks every live balance and routes you to the best open pool.' },
    ],
  },
  {
    id: 'beat-4',
    title: 'One-Click Session Awareness',
    padBeforeSec: 0.3,
    padAfterSec: 0.6,
    style: 'warm, confident, clear conversational explainer highlighting a breakthrough quality-of-life feature',
    script:
      'Best of all — click once so your coding sessions know every tool your Google plan includes. Every new session gets a tiny Turn-Zero brief with your Flow credits, Colab GPUs, AI Studio credits, and open pools — so it stops settling for basic defaults.',
    captions: [
      { atRatio: 0.0, text: 'Click once so your coding sessions know every tool your Google plan includes.' },
      { atRatio: 0.36, text: 'Antigravity, Gemini CLI, Claude Code, Cursor & Codex — wired in 1 click.' },
      { atRatio: 0.62, text: 'Every session gets a Turn-0 brief with Flow, Colab, AI Studio & open pools.' },
    ],
  },
  {
    id: 'beat-5',
    title: 'Optional Multi-Lab Council & Predictive Next Moves',
    padBeforeSec: 0.3,
    padAfterSec: 0.5,
    style: 'warm, engaging, curious conversational tone, natural flow into the final idea',
    script:
      'Connect optional Claude or GPT pools alongside Gemini for a multi-lab council — and let PoolDeck scan your repos for Next Moves and idle Google pools, like using untouched Flow credits for a 1080p launch clip.',
    captions: [
      { atRatio: 0.0, text: 'Optional: connect Claude & GPT pools alongside Gemini for a multi-lab council.' },
      { atRatio: 0.42, text: 'Scan your repos for Next Moves & idle Google pools with Where-It-Left-Off briefs —' },
      { atRatio: 0.74, text: 'like using untouched Flow credits for a 1080p launch reveal clip.' },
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
      { atRatio: 0.5, text: "In fact, that's how we made this shot right here." },
    ],
  },
  {
    id: 'beat-7',
    title: 'Phone Sync QR & Open Source CTA',
    padBeforeSec: 0.25,
    padAfterSec: 1.9,
    style: 'calm, confident, warm closing product narrator',
    script:
      'Sync desktop to phone with an instant QR code or private Google Drive. No backend, no tracking — free and open source. Maximize your Google AI plan with PoolDeck at the link below.',
    captions: [
      { atRatio: 0.0, text: 'Sync desktop to phone with an instant QR code or private Google Drive.' },
      { atRatio: 0.4, text: 'No backend, no tracking — free and open source.' },
      { atRatio: 0.7, text: 'Maximize your Google AI plan at pooldeck.fulcrumstudios.dev' },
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

function runGeminiTts(beat, rawFile) {
  let lastErr = null;
  for (const model of TTS_FALLBACK_MODELS) {
    const supportsStyle = model.startsWith('gemini-3.8-');
    const args = [
      'tts',
      beat.script,
      '--voice',
      VOICE,
      '--model',
      model,
      '--language',
      'en-US',
      '--out',
      rawFile,
      '--output-format',
      'json',
    ];
    if (supportsStyle && beat.style) {
      args.push('--style', beat.style);
    }
    try {
      execFileSync('gemini-api', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      if (fs.existsSync(rawFile)) {
        return model;
      }
    } catch (err) {
      lastErr = err;
      const stderr = String(err?.stderr || err?.message || '');
      if (stderr.includes('429') || stderr.includes('too_many_requests') || stderr.includes('rate_limit')) {
        console.warn(`  [429] ${model} rate-limited on ${beat.id}, trying next TTS model...`);
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error(`All TTS models failed for ${beat.id}`);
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
        const usedModel = runGeminiTts(beat, rawFile);
        console.log(`  model: ${usedModel}`);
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
