// Both edits share the same first and final voice takes. The horizontal edit
// inserts the detailed walkthrough at the natural pause before the search.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import ffmpeg from '@ffmpeg-installer/ffmpeg';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const ff = (args) => execFileSync(ffmpeg.path, ['-v', 'error', '-y', ...args], { stdio: 'inherit' });
mkdirSync('out/flow', { recursive: true });
const portrait = process.argv.includes('--social');
const still = process.argv.includes('--proof');
const extra = portrait ? 0 : 30;
const duration = 30 + extra,
  fps = 30;
const W = portrait ? 1080 : 1920,
  H = portrait ? 1920 : 1080;
const name = 'out/pooldeck-' + (portrait ? 'social-30s' : 'explainer-1080p');
const canvas = createCanvas(W, H),
  c = canvas.getContext('2d');
const white = '#f6faff',
  muted = '#a9bbd4',
  mint = '#58f1c3',
  blue = '#78b4ff',
  gold = '#ffca65',
  lilac = '#c2a5ff';
const clamp = (x) => Math.max(0, Math.min(1, x));
const ease = (x) => 1 - (1 - clamp(x)) ** 3;
const PI = Math.PI;
const lead = [
  [0, 1.65, 'How much of your Google AI plan'],
  [1.65, 3.24, 'do you actually use?'],
  [3.24, 4.5, 'Gemini, Flow,'],
  [4.5, 6.25, 'NotebookLM, Colab.'],
  [6.25, 8.65, 'One subscription,\nso many different limits.'],
  [8.65, 10.48, 'PoolDeck puts the balances'],
  [10.48, 13.35, 'you enter or sync in one place.'],
];
const detail = [
  [0, 1.5, 'Here’s why that matters.'],
  [1.5, 3.7, 'You could be running low on Gemini'],
  [3.7, 5.94, 'and still have plenty of Flow credits.'],
  [5.94, 8, 'Check when each one resets,'],
  [8, 10.85, 'or add a reminder to your calendar.'],
  [10.85, 13.95, 'For research, check your audio\noverviews in NotebookLM.'],
  [13.95, 16.06, 'For compute, check Colab.'],
  [16.06, 18.49, 'If your plan includes Cloud credits,'],
  [18.49, 21.24, 'follow the link to claim them through Google.'],
  [21.24, 25.05, 'Scan a code for a one-time copy on your phone,'],
  [25.05, 29.65, 'or use Google Drive to keep your dashboard in sync.'],
];
const end = [
  [13.35, 14.97, 'Want to make a trailer?'],
  [14.97, 16.1, 'Type it in,'],
  [16.1, 18.55, 'and PoolDeck suggests\nGoogle Flow.'],
  [18.55, 20.54, 'Look at all those credits left.'],
  [20.54, 23.1, 'What could you make\nbefore they reset?'],
  [26, 27.85, 'Try the free PoolDeck demo.'],
  [27.85, 29.65, 'No sign-in needed.'],
];
const shift = (list, n) => list.map(([a, b, t]) => [a + n, b + n, t]);
const titles = [...lead, ...(portrait ? [] : shift(detail, 13.35)), ...shift(end, extra)];
const stamp = (t) => new Date(Math.round(t * 1000)).toISOString().slice(11, 23).replace('.', ',');
writeFileSync(
  name + '.srt',
  titles.map(([a, b, s], i) => i + 1 + '\n' + stamp(a) + ' --> ' + stamp(b) + '\n' + s + '\n').join('\n'),
);
function rect(x, y, w, h, r, fill, edge) {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fillStyle = fill;
  c.fill();
  if (edge) {
    c.lineWidth = 2;
    c.strokeStyle = edge;
    c.stroke();
  }
}
function label(s, x, y, size, color = white, weight = 700, align = 'left', max = 1800) {
  c.font = weight + ' ' + size + 'px "Avenir Next", "Arial", sans-serif';
  c.textAlign = align;
  c.textBaseline = 'middle';
  c.fillStyle = color;
  c.fillText(s, x, y, max);
}
function gradient(x, y, w) {
  const g = c.createLinearGradient(x, y, x + w, y);
  [blue, mint, gold].forEach((a, i) => g.addColorStop(i / 2, a));
  return g;
}
function logo(x, y, k = 1) {
  c.save();
  c.translate(x, y);
  c.scale(k, k);
  rect(0, 0, 66, 66, 20, gradient(0, 0, 66));
  rect(4, 4, 58, 58, 17, '#0b1628');
  for (let i = 0; i < 3; i++) rect(15 + i * 13, 34 - [0, 13, 6][i], 9, 15 + [0, 13, 6][i], 4, [blue, mint, gold][i]);
  label('PoolDeck', 84, 35, 47, white, 800);
  c.restore();
}
function ribbon(t, y, amp, strong = false) {
  c.save();
  c.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 32; i++) {
    const u = i / 31,
      s = amp * (0.44 + u * 0.52);
    c.beginPath();
    for (let x = -20; x <= W + 20; x += 14) {
      const a = (x / W) * PI * 2;
      c.lineTo(x, y + s * (Math.sin(a + t * 0.65 + u * 1.35) + 0.42 * Math.cos(a * 1.85 - t * 0.8 - u * 2.6)));
    }
    c.strokeStyle = gradient(0, 0, W);
    c.lineWidth = i % 10 === 0 ? 2.5 : 1.25;
    c.globalAlpha = (strong ? 0.34 : 0.11) * (0.45 + u);
    c.stroke();
  }
  c.restore();
}
const base = createCanvas(W, H),
  bg = base.getContext('2d');
bg.fillStyle = '#07101f';
bg.fillRect(0, 0, W, H);
for (const [x, y, r, hue] of [
  [0.15, 0.2, 950, '#143364'],
  [0.88, 0.7, 990, '#0b4144'],
]) {
  let g = bg.createRadialGradient(x * W, y * H, 0, x * W, y * H, r);
  g.addColorStop(0, hue);
  g.addColorStop(1, '#07101f00');
  bg.fillStyle = g;
  bg.fillRect(0, 0, W, H);
}
for (let x = 0; x < W; x += 38)
  for (let y = 0; y < H; y += 38) {
    bg.fillStyle = '#b6d6ff16';
    bg.fillRect(x, y, 2, 2);
  }
const data = [
  ['Gemini', '18%', '5-hour window', 0.18, blue, 'G'],
  ['Google Flow', '22,600', 'of 25,000 credits', 0.904, gold, 'F'],
  ['NotebookLM', '200', 'audio overviews', 1, mint, 'N'],
  ['Colab', '1,880', 'compute units', 0.94, lilac, 'C'],
];
function card(row, x, y, w, p, active = true) {
  const [title, num, unit, val, color, initial] = row;
  c.save();
  c.translate(x, y + 28 * (1 - p));
  c.globalAlpha *= p * (active ? 1 : 0.62);
  rect(0, 0, w, 174, 32, '#101f35', active ? color + '88' : '#385071');
  rect(25, 27, 66, 66, 22, color + '20');
  label(initial, 58, 62, 36, color, 800, 'center');
  label(title, 112, 53, 39, white, 700, 'left', w * 0.45);
  label(unit, 112, 97, 30, muted, 500);
  label(num, w - 31, 62, 46, color, 700, 'right', w * 0.32);
  rect(30, 131, w - 60, 13, 7, '#2a3d55');
  rect(30, 131, Math.max(14, (w - 60) * val * p), 13, 7, color);
  c.restore();
}
function caption(t) {
  const cue = titles.find(([a, b]) => t >= a && t < b);
  if (!cue) return;
  const lines = cue[2].split('\n'),
    size = portrait ? 52 : 47;
  const y = portrait ? 1502 : 976;
  c.save();
  c.shadowColor = '#000b';
  c.shadowBlur = 9;
  lines.forEach((l, i) =>
    label(l, W / 2, y + (i - (lines.length - 1) / 2) * 60, size, white, 600, 'center', portrait ? 910 : 1680),
  );
  c.restore();
}
function heading(a, b, t) {
  const x = portrait ? 78 : 115,
    y = portrait ? 353 : 427;
  const size = portrait ? 82 : 84;
  c.save();
  c.translate(0, 24 * (1 - ease(t * 2.6)));
  label(a, x, y, size, white, 800, 'left', portrait ? 930 : 745);
  label(b, x, y + 100, size, gradient(x, y, 775), 800, 'left', portrait ? 930 : 745);
  c.restore();
}
function panelTitle(s, x, y, color = mint) {
  label(s, x, y, 27, color, 700);
}
function panel(x, y, w, lines, p) {
  c.save();
  c.translate(x, y + 28 * (1 - p));
  c.globalAlpha *= p;
  rect(0, 0, w, 412, 42, '#0e1c32', '#395175');
  panelTitle(lines[0], 44, 60);
  label(lines[1], 44, 152, 62, white, 700, 'left', w - 88);
  label(lines[2], 44, 226, 36, muted, 500, 'left', w - 88);
  rect(44, 292, w - 88, 74, 20, '#183956');
  label(lines[3], 72, 330, 33, mint, 700, 'left', w - 145);
  c.restore();
}
const demoX = portrait ? 78 : 918,
  width = portrait ? 924 : 895;
const deck = await loadImage('public/launch/deck.png');
function dashboard(t) {
  if (t >= 8.65) {
    const scale = 1 + 0.035 * ease((t - 8.65) / 4.7);
    if (portrait) {
      heading('One place to', 'check them all.', t - 8.65);
      c.drawImage(deck, 323, 686, 331, 211, 540 - 458 * scale, 901 - 292 * scale, 916 * scale, 584 * scale);
      label('Google AI Ultra  ·  Example balance', 540, 1270, 38, muted, 600, 'center');
    } else {
      const w = 1180 * scale;
      c.drawImage(deck, 321, 445, 1026, 452, (W - w) / 2, 292, w, (w * 452) / 1026);
      label('One place to check them all.', 960, 208, 64, white, 800, 'center');
    }
    return;
  }
  const highlight = t < 3.15 ? -1 : t < 3.9 ? 0 : t < 4.5 ? 1 : t < 5.45 ? 2 : t < 6.25 ? 3 : -1;
  heading(
    t < 6.25 ? 'Your Google AI' : 'One plan.',
    t < 6.25 ? 'subscription.' : 'Different limits.',
    t < 6.25 ? t : t - 6.25,
  );
  data.forEach((r, i) =>
    card(
      r,
      demoX,
      (portrait ? 588 : 165) + i * (portrait ? 197 : 185),
      width,
      ease(0.45 + (t - i * 0.16) * 1.75),
      highlight < 0 || i === highlight,
    ),
  );
  if (!portrait) label('Gemini  /  Flow  /  NotebookLM  /  Colab', 115, 648, 34, muted, 600);
}
function walkthrough(t) {
  const x = demoX,
    w = width;
  if (t < 5.94) {
    heading('Low on Gemini?', 'Check Flow.', t);
    card(data[0], x, 325, w, ease(t * 2.5));
    card(data[1], x, 525, w, ease((t - 0.24) * 2.5));
  } else if (t < 10.85) {
    heading('Catch the', 'next reset.', t - 5.94);
    panel(
      x,
      330,
      w,
      [
        'CYCLE RADAR',
        'Gemini   ·   3h left',
        'Google Flow   ·   Monthly reset',
        t < 8 ? 'View all reset times' : '↓   Download calendar reminders  (.ics)',
      ],
      ease((t - 5.94) * 3),
    );
  } else if (t < 16.06) {
    heading('Research', 'and compute.', t - 10.85);
    card(data[2], x, 325, w, ease((t - 10.85) * 3), t < 13.95);
    card(data[3], x, 525, w, ease((t - 11.1) * 3), t >= 13.95);
  } else if (t < 21.24) {
    heading('Check your', 'Cloud credits.', t - 16.06);
    panel(
      x,
      330,
      w,
      ['CLOUD  /  AI STUDIO', '$100 unclaimed', 'Monthly grant  ·  Ultra 20× example', 'Claim on Google   ↗'],
      ease((t - 16.06) * 3),
    );
  } else {
    const drive = t >= 25.05;
    heading('Take it to', 'your phone.', t - 21.24);
    panel(
      x,
      330,
      w,
      drive
        ? ['PHONE SYNC', 'Google Drive', 'Keep devices up to date', 'Sign in to sync   →']
        : ['PHONE TRANSFER', 'QR snapshot', 'A one-time copy of your balances', 'Scan with your phone camera'],
      ease((t - (drive ? 25.05 : 21.24)) * 3),
    );
  }
}
function search(t) {
  const x = demoX,
    y = portrait ? 697 : 341,
    w = width;
  heading(
    t < 18.52 ? 'Which tool' : 'Before the',
    t < 18.52 ? 'has room?' : 'next reset.',
    t - (t < 18.52 ? 13.35 : 18.52),
  );
  const q = 'make a trailer'.slice(0, Math.max(0, Math.floor((t - 14.5) * 9.4)));
  rect(x, y, w, 112, 30, '#10213b', '#739dd7');
  c.strokeStyle = blue;
  c.lineWidth = 5;
  c.beginPath();
  c.arc(x + 57, y + 51, 17, 0, 2 * PI);
  c.moveTo(x + 69, y + 63);
  c.lineTo(x + 82, y + 76);
  c.stroke();
  label(q + (t < 16.2 ? '|' : ''), x + 111, y + 57, 42, white, 600);
  const p = ease((t - 15.85) * 2.4);
  c.save();
  c.globalAlpha = p;
  panelTitle('SUGGESTED TOOL   /   VIDEO', x + 4, y + 177, mint);
  card(data[1], x, y + 220, w, p);
  if (t >= 18.52) label('Monthly reset   ·   14 days left', x + 4, y + 464, 39, gold, 600);
  c.restore();
}
async function frame(i) {
  const t = i / fps,
    u = t >= 13.35 + extra ? t - extra : t;
  const detailMode = !portrait && t >= 13.35 && t < 43.35,
    reveal = !detailMode && u >= 21.5 && u < 26;
  c.drawImage(base, 0, 0);
  if (reveal) {
    const n = Math.floor((u - 21.5) * 30) + 1;
    const im = await loadImage('out/flow/' + String(n).padStart(3, '0') + '.jpg');
    const h = portrait ? 1160 : 1080,
      w = (h * 960) / 418;
    c.globalAlpha = ease((u - 21.5) * 2) * 0.84;
    c.drawImage(im, (W - w) / 2, (H - h) / 2, w, h);
    c.globalAlpha = 1;
    const g = c.createLinearGradient(0, 0, 0, H);
    for (let [a, b] of [
      [0, '#07101f'],
      [0.35, '#07101f22'],
      [0.65, '#07101f33'],
      [1, '#07101f'],
    ])
      g.addColorStop(a, b);
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
    ribbon(t * 1.5, H * 0.51, 125, true);
    c.globalAlpha = ease((u - 22.5) * 2);
    label('Google Flow', W / 2, H * 0.49, portrait ? 108 : 139, white, 800, 'center');
    label('Example video', W / 2, H * 0.49 + 121, 40, white, 600, 'center');
    c.globalAlpha = 1;
  } else if (!detailMode && u >= 26) {
    ribbon(t, H * 0.55, 200);
    const s = portrait ? 2.14 : 2.4;
    logo(W / 2 - 155 * s, H * 0.31, s);
    label('Try the free demo', W / 2, H * 0.54, portrait ? 78 : 90, white, 800, 'center');
    label('pooldeck.fulcrumstudios.dev', W / 2, H * 0.54 + 116, portrait ? 54 : 61, mint, 700, 'center', W - 120);
  } else {
    ribbon(t, H * 0.79, 102);
    logo(portrait ? 78 : 115, portrait ? 174 : 70, 1);
    label('EXAMPLE WORKSPACE', W - (portrait ? 78 : 110), portrait ? 209 : 103, 25, muted, 700, 'right');
    if (detailMode) walkthrough(t - 13.35);
    else if (t < 13.35) dashboard(t);
    else search(u);
  }
  if (process.argv.includes('--thumbnail')) {
    label('pooldeck.fulcrumstudios.dev', W / 2, portrait ? 1500 : 968, 48, mint, 700, 'center');
    return;
  }
  caption(t);
  rect(0, 0, (W * (i + 1)) / (duration * fps), 7, 2, gradient(0, 0, W));
}
if (process.argv.includes('--cover')) {
  c.drawImage(base, 0, 0);
  ribbon(5, 790, 144);
  logo(104, 106, 1.35);
  label('Your Google AI plan,', 104, 400, 76, white, 800, 'left', 835);
  label('in one place.', 104, 507, 96, gradient(104, 0, 710), 800);
  label('Track balances and reset times.', 104, 648, 46, muted, 600);
  label('pooldeck.fulcrumstudios.dev', 104, 903, 40, mint, 700);
  panelTitle('EXAMPLE WORKSPACE', 1010, 190);
  for (const [i, row] of data.slice(0, 3).entries()) card(row, 1010, 250 + i * 206, 790, 1);
  const cover = createCanvas(1200, 630);
  cover.getContext('2d').drawImage(canvas, 0, 0, 1920, 1008, 0, 0, 1200, 630);
  writeFileSync('../public/og-preview.png', cover.toBuffer('image/png'));
} else if (process.argv.includes('--thumbnail')) {
  await frame(2 * fps);
  writeFileSync(name + '-cover.png', canvas.toBuffer('image/png'));
} else if (still) {
  for (const sec of [2, 9, 17, 20, 24, 28, ...(portrait ? [] : [34, 39, 48, 54, 58])]) {
    await frame(sec * fps);
    const proof = createCanvas(W / 2, H / 2);
    proof.getContext('2d').drawImage(canvas, 0, 0, W / 2, H / 2);
    writeFileSync(name + '-' + sec + '.jpg', proof.toBuffer('image/jpeg', 92));
  }
} else {
  ff(['-i', 'public/launch/flow.mp4', '-q:v', '2', 'out/flow/%03d.jpg']);
  const speech = portrait
    ? '[0:a]anull[vo]'
    : '[0:a]asplit=2[a][b];[a]atrim=end=13.35,asetpts=PTS-STARTPTS[start];[b]atrim=start=13.35,asetpts=PTS-STARTPTS[end];[start][1:a][end]concat=n=3:v=0:a=1[vo]';
  ff([
    '-i',
    'public/launch/social.flac',
    '-i',
    'public/launch/detail.flac',
    '-i',
    'public/launch/music.flac',
    '-filter_complex',
    speech +
      ';[2:a]atrim=end=' +
      duration +
      ',volume=0.24,afade=t=out:st=' +
      (duration - 1.6) +
      ':d=1.6[bed];[vo][bed]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14:TP=-1.8:LRA=8[mix]',
    '-map',
    '[mix]',
    '-ar',
    '48000',
    name + '.wav',
  ]);
  const proc = spawn(
    ffmpeg.path,
    [
      '-v',
      'error',
      '-y',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      W + 'x' + H,
      '-r',
      String(fps),
      '-i',
      '-',
      '-i',
      name + '.wav',
      '-c:v',
      'libx264',
      '-threads',
      '4',
      '-crf',
      '17',
      '-preset',
      'veryfast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-t',
      String(duration),
      '-movflags',
      '+faststart',
      name + '.mp4',
    ],
    { stdio: ['pipe', 'inherit', 'inherit'] },
  );
  const closed = once(proc, 'close');
  for (let i = 0; i < duration * fps; i++) {
    await frame(i);
    if (!proc.stdin.write(canvas.data())) await once(proc.stdin, 'drain');
    if (i % 150 === 0) console.log('Rendered', i / fps, 'seconds');
  }
  proc.stdin.end();
  if ((await closed)[0] !== 0) throw new Error('Encoding failed');
}
