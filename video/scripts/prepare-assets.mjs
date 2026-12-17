import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIDEO_DIR = path.resolve(__dirname, '..');
const GEN_DIR = path.join(VIDEO_DIR, 'public', 'generated');
const TIMING_PATH = path.join(VIDEO_DIR, 'src', 'timing.json');
const FPS = 30;

const BEAT_DEFS = [
  {
    id: 'beat-1',
    title: 'Google AI Pool Chaos & Hidden Tools',
    padBeforeSec: 0.3,
    padAfterSec: 0.55,
    fallbackSec: 15.0,
    captions: [
      { atRatio: 0.0, text: "If you pay for Google AI Pro or Ultra, you don't have one usage limit." },
      { atRatio: 0.36, text: 'Over a dozen pools — Google Flow, Colab GPUs, NotebookLM, AI Studio & Antigravity.' },
      { atRatio: 0.72, text: "It's easy to lose track — or miss tools your plan already includes." },
    ],
  },
  {
    id: 'beat-2',
    title: 'One Calm View + Unclaimed Credits + Optional Claude & GPT',
    padBeforeSec: 0.25,
    padAfterSec: 0.55,
    fallbackSec: 19.0,
    captions: [
      { atRatio: 0.0, text: 'So we built PoolDeck — a free, local command center for your whole Google AI plan.' },
      { atRatio: 0.3, text: 'Flip on API $ Value Mode for live dollar headroom and reset timers —' },
      { atRatio: 0.56, text: 'plus 1-click links for monthly credits you might not even know were unclaimed.' },
      { atRatio: 0.8, text: 'Optional: connect Claude & GPT subscriptions to track every pool side by side.' },
    ],
  },
  {
    id: 'beat-3',
    title: 'Discover & Route Google Tools (Flow, Colab, NotebookLM, AI Studio)',
    padBeforeSec: 0.3,
    padAfterSec: 0.65,
    fallbackSec: 14.0,
    captions: [
      { atRatio: 0.0, text: "Not sure which Google tool fits the job? Just type what you're building —" },
      { atRatio: 0.34, text: 'like "veo" clips in Google Flow or a 4K "colab" GPU render.' },
      { atRatio: 0.66, text: 'PoolDeck checks Flow, Colab, NotebookLM & AI Studio — routing to the best pool.' },
    ],
  },
  {
    id: 'beat-4',
    title: 'One-Click Session Awareness',
    padBeforeSec: 0.3,
    padAfterSec: 0.6,
    fallbackSec: 16.5,
    captions: [
      { atRatio: 0.0, text: 'Click once so your coding sessions know every tool your Google plan includes.' },
      { atRatio: 0.34, text: 'Antigravity, Gemini CLI, Claude Code, Cursor & Codex — wired in 1 click.' },
      { atRatio: 0.66, text: 'Every session gets a Turn-0 brief with Flow, Colab, AI Studio & open pools.' },
    ],
  },
  {
    id: 'beat-5',
    title: 'Optional Multi-Lab Council & Predictive Next Moves',
    padBeforeSec: 0.3,
    padAfterSec: 0.5,
    fallbackSec: 13.5,
    captions: [
      { atRatio: 0.0, text: 'Optional: connect Claude & GPT alongside Gemini for a multi-lab council.' },
      { atRatio: 0.42, text: 'Scan local repos for Next Moves & idle Google pools with Where-It-Left-Off briefs —' },
      { atRatio: 0.74, text: 'like using untouched Google Flow credits for a 1080p launch reveal clip.' },
    ],
  },
  {
    id: 'beat-6',
    title: 'Meta Flow Punchline',
    padBeforeSec: 0.25,
    padAfterSec: 2.1,
    fallbackSec: 5.8,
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
    fallbackSec: 11.5,
    captions: [
      { atRatio: 0.0, text: 'Sync desktop to phone with an instant QR code or private Google Drive.' },
      { atRatio: 0.42, text: 'No backend, no tracking — completely free and open source.' },
      { atRatio: 0.76, text: 'Maximize your Google AI plan at pooldeck.fulcrumstudios.dev' },
    ],
  },
];

function probeDurationSec(filePath) {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
    { encoding: 'utf8' }
  ).trim();
  return Number.parseFloat(out);
}

/**
 * Generates a gentle, warm ambient pad + soft pentatonic pluck bed locally (pure PCM WAV)
 * as a clean fallback if no external Lyria / MusicFX track is present.
 */
function synthesizeFallbackAmbientMusic(outPath, durationSec = 90) {
  const sampleRate = 48000;
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * 4; // 16-bit stereo
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  // Warm Cmaj9 -> Am9 -> Fmaj7 -> G6 chord progression (4 seconds each)
  const chords = [
    [130.81, 196.0, 246.94, 293.66, 329.63],
    [110.0, 164.81, 196.0, 246.94, 261.63],
    [87.31, 174.61, 220.0, 261.63, 329.63],
    [98.0, 196.0, 246.94, 293.66, 329.63],
  ];
  const plucks = [523.25, 587.33, 659.25, 783.99, 659.25, 587.33, 523.25, 493.88];

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const barPos = (t % 16) / 4;
    const chordIdx = Math.floor(barPos) % chords.length;
    const nextIdx = (chordIdx + 1) % chords.length;
    const chordFrac = barPos - Math.floor(barPos);
    const cross = chordFrac > 0.85 ? (chordFrac - 0.85) / 0.15 : 0;

    let padL = 0;
    let padR = 0;
    const cNow = chords[chordIdx];
    const cNext = chords[nextIdx];
    for (let n = 0; n < cNow.length; n += 1) {
      const f = cNow[n] * (1 - cross) + cNext[n] * cross;
      const w = 2 * Math.PI * f * t;
      const amp = n === 0 ? 0.14 : 0.065;
      padL += Math.sin(w + n * 0.4) * amp;
      padR += Math.sin(w * 1.0015 + n * 0.9) * amp;
    }

    // Soft muted marimba pluck every 0.625s (~96 BPM eighth feel)
    const stepDur = 0.625;
    const stepIdx = Math.floor(t / stepDur);
    const localT = t - stepIdx * stepDur;
    const pluckFreq = plucks[stepIdx % plucks.length];
    const env = Math.exp(-localT * 7.5) * (localT < 0.008 ? localT / 0.008 : 1);
    const pluck = Math.sin(2 * Math.PI * pluckFreq * localT) * env * 0.12;
    const pan = stepIdx % 2 === 0 ? 0.65 : 0.35;

    const fade = Math.min(1, t / 1.5, Math.max(0, (durationSec - t) / 2.5));
    const sampleL = Math.max(-0.95, Math.min(0.95, (padL + pluck * pan) * fade));
    const sampleR = Math.max(-0.95, Math.min(0.95, (padR + pluck * (1 - pan)) * fade));

    buf.writeInt16LE(Math.round(sampleL * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(sampleR * 32767), 44 + i * 4 + 2);
  }

  fs.writeFileSync(outPath, buf);
}

function main() {
  fs.mkdirSync(GEN_DIR, { recursive: true });

  // Detect optional master voiceover to split
  const masterVoiceArg = process.argv.find((a) => a.startsWith('--voice='))?.slice('--voice='.length);
  const metaClipArg = process.argv.find((a) => a.startsWith('--video='))?.slice('--video='.length);
  const musicArg = process.argv.find((a) => a.startsWith('--music='))?.slice('--music='.length);

  if (metaClipArg && fs.existsSync(metaClipArg)) {
    fs.copyFileSync(metaClipArg, path.join(GEN_DIR, 'meta-flow-clip.mp4'));
    console.log('Copied real Google Flow meta clip -> public/generated/meta-flow-clip.mp4');
  }

  if (musicArg && fs.existsSync(musicArg)) {
    const ext = path.extname(musicArg) || '.mp3';
    fs.copyFileSync(musicArg, path.join(GEN_DIR, `bg-music${ext}`));
    console.log(`Copied background music -> public/generated/bg-music${ext}`);
  }

  if (masterVoiceArg && fs.existsSync(masterVoiceArg)) {
    console.log(`Master voiceover provided (${masterVoiceArg}) — detecting paragraph pauses...`);
    const res = spawnSync(
      'ffmpeg',
      ['-i', masterVoiceArg, '-af', 'silencedetect=noise=-32dB:d=0.30', '-f', 'null', '-'],
      { encoding: 'utf8' }
    );
    const log = res.stderr || '';
    const totalDur = probeDurationSec(masterVoiceArg);
    const starts = [...log.matchAll(/silence_start:\s*([\d.]+)/g)].map((m) => Number(m[1]));
    const ends = [...log.matchAll(/silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/g)].map((m) => ({
      end: Number(m[1]),
      dur: Number(m[2]),
    }));

    const gaps = [];
    for (let i = 0; i < Math.min(starts.length, ends.length); i += 1) {
      const mid = (starts[i] + ends[i].end) / 2;
      if (mid > 3 && mid < totalDur - 3) {
        gaps.push({ start: starts[i], end: ends[i].end, mid, dur: ends[i].dur });
      }
    }
    // Pick the 5 widest pauses spaced across the track
    gaps.sort((a, b) => b.dur - a.dur);
    const chosen = [];
    for (const g of gaps) {
      if (chosen.every((c) => Math.abs(c.mid - g.mid) >= 3.5)) {
        chosen.push(g);
        if (chosen.length === 5) break;
      }
    }
    chosen.sort((a, b) => a.mid - b.mid);
    console.log(`Detected ${chosen.length} paragraph split points (total ${totalDur.toFixed(2)}s):`, chosen.map((c) => c.mid.toFixed(2)));

    if (chosen.length === 5) {
      const slices = [
        { start: 0, end: Math.min(totalDur, chosen[0].start + 0.15) },
        { start: Math.max(0, chosen[0].end - 0.1), end: Math.min(totalDur, chosen[1].start + 0.15) },
        { start: Math.max(0, chosen[1].end - 0.1), end: Math.min(totalDur, chosen[2].start + 0.15) },
        { start: Math.max(0, chosen[2].end - 0.1), end: Math.min(totalDur, chosen[3].start + 0.15) },
        { start: Math.max(0, chosen[3].end - 0.1), end: Math.min(totalDur, chosen[4].start + 0.15) },
        { start: Math.max(0, chosen[4].end - 0.1), end: totalDur },
      ];
      for (let i = 0; i < 6; i += 1) {
        const s = slices[i].start;
        const d = Math.max(0.5, slices[i].end - s);
        const fadeOutStart = Math.max(0, d - 0.04);
        const outWav = path.join(GEN_DIR, `beat-${i + 1}.wav`);
        execFileSync(
          'ffmpeg',
          [
            '-y',
            '-ss',
            s.toFixed(3),
            '-t',
            d.toFixed(3),
            '-i',
            masterVoiceArg,
            '-af',
            `afade=t=in:st=0:d=0.03,afade=t=out:st=${fadeOutStart.toFixed(3)}:d=0.04`,
            '-ar',
            '48000',
            '-ac',
            '2',
            outWav,
          ],
          { stdio: 'pipe' }
        );
        console.log(`  Split beat-${i + 1}.wav (${s.toFixed(2)}s -> ${slices[i].end.toFixed(2)}s = ${probeDurationSec(outWav).toFixed(2)}s)`);
      }
    } else {
      console.warn('Could not find 5 distinct paragraph pauses; keeping full master voiceover.');
    }
  }

  // Optional single-beat override (--beat2=path/to/new-beat2.wav)
  const beat2Arg = process.argv.find((a) => a.startsWith('--beat2='))?.slice('--beat2='.length);
  if (beat2Arg && fs.existsSync(beat2Arg)) {
    const outWav = path.join(GEN_DIR, 'beat-2.wav');
    const dur = probeDurationSec(beat2Arg);
    const fadeOutStart = Math.max(0, dur - 0.04);
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-i',
        beat2Arg,
        '-af',
        `afade=t=in:st=0:d=0.03,afade=t=out:st=${fadeOutStart.toFixed(3)}:d=0.04`,
        '-ar',
        '48000',
        '-ac',
        '2',
        outWav,
      ],
      { stdio: 'pipe' }
    );
    console.log(`Replaced beat-2.wav cleanly (${probeDurationSec(outWav).toFixed(2)}s)`);
  }

  // Ensure music file exists (prefer real Lyria/MusicFX track; synthesize calm ambient fallback if missing)
  let musicFile = null;
  for (const cand of ['bg-music.mp3', 'bg-music.wav', 'bg-music.m4a']) {
    if (fs.existsSync(path.join(GEN_DIR, cand))) {
      musicFile = `generated/${cand}`;
      break;
    }
  }
  if (!musicFile) {
    const fallbackMusic = path.join(GEN_DIR, 'bg-music.wav');
    synthesizeFallbackAmbientMusic(fallbackMusic, 95);
    musicFile = 'generated/bg-music.wav';
    console.log('Synthesized calm ambient background music bed -> public/generated/bg-music.wav');
  }

  const metaVideoPath = path.join(GEN_DIR, 'meta-flow-clip.mp4');
  const hasMetaVideo = fs.existsSync(metaVideoPath);
  const metaVideoDurationSec = hasMetaVideo ? probeDurationSec(metaVideoPath) : 6.0;

  let cursorFrame = 0;
  const beats = BEAT_DEFS.map((def) => {
    const wavPath = path.join(GEN_DIR, `${def.id}.wav`);
    const hasAudio = fs.existsSync(wavPath);
    const audioSec = hasAudio ? probeDurationSec(wavPath) : def.fallbackSec;
    const minSec =
      def.id === 'beat-6'
        ? Math.min(metaVideoDurationSec - 0.05, Math.max(def.padBeforeSec + audioSec + 0.9, def.padBeforeSec + audioSec + def.padAfterSec))
        : def.padBeforeSec + audioSec + def.padAfterSec;
    const durationFrames = Math.ceil(minSec * FPS);
    const audioStartFrame = Math.round(def.padBeforeSec * FPS);
    const audioFrames = Math.ceil(audioSec * FPS);

    const entry = {
      id: def.id,
      title: def.title,
      startFrame: cursorFrame,
      durationFrames,
      audioStartFrame,
      audioFrames,
      audioSec: Math.round(audioSec * 1000) / 1000,
      audioFile: hasAudio ? `generated/${def.id}.wav` : null,
      captions: def.captions,
    };
    cursorFrame += durationFrames;
    return entry;
  });

  const timing = {
    fps: FPS,
    width: 1920,
    height: 1080,
    voice: 'Puck',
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
  console.log(`Timeline: ${timing.totalSeconds}s (${timing.totalFrames} frames @ ${FPS}fps)`);
  console.log(`Meta Video: ${hasMetaVideo ? `${metaVideoDurationSec.toFixed(2)}s real Flow clip` : 'fallback 3D CSS'}`);
  console.log(`Music: ${musicFile}`);
}

main();
