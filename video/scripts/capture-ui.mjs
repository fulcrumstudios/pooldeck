import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIDEO_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(VIDEO_DIR, '..');
const OUT_DIR = path.join(VIDEO_DIR, 'public', 'ui');
const COORDS_PATH = path.join(VIDEO_DIR, 'src', 'capture-coords.json');
const PORT = 5189;
const BASE_URL = `http://127.0.0.1:${PORT}/`;
const VIEWPORT = { width: 1440, height: 810, deviceScaleFactor: 2 };
const SCALE_TO_1080P = 1920 / VIEWPORT.width; // exact 4/3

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
  throw new Error('Chrome/Edge executable not found.');
}

async function waitForServer(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for Vite server at ${url}`);
}

async function measureRect1080p(page, evalFn) {
  const r = await page.evaluate((fnStr) => {
    const fn = eval(`(${fnStr})`);
    const rect = fn();
    if (!rect) return null;
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }, evalFn.toString());
  if (!r) return null;
  return {
    left: Math.round(r.left * SCALE_TO_1080P),
    top: Math.round(r.top * SCALE_TO_1080P),
    width: Math.round(r.width * SCALE_TO_1080P),
    height: Math.round(r.height * SCALE_TO_1080P),
    cx: Math.round((r.left + r.width / 2) * SCALE_TO_1080P),
    cy: Math.round((r.top + r.height / 2) * SCALE_TO_1080P),
  };
}

const DEMO_BRIEF = [
  '[PoolDeck Session Brief · Google AI Ultra (20x) + Codex Pro + Claude Pro]',
  "Better tools already included in this user's plan — prefer/suggest them over generic fallbacks:",
  '- Media / Images / Video: Google Flow (22,600/25,000 cr left — Veo 3.1 cinema, Nano Banana 3 Studio, Whisk, 4K upscale) + `gemini-api` plugin',
  '- Cloud GPU Offload: Google Colab via `colab-mcp` (1,985/2,000 CU left — L4/A100 for 4K NVENC video, Whisper QA, Blender 3D, OCR)',
  '- API / Batch / TTS / Music: AI Studio & Vertex ($200 stacked, $100 unclaimed) + Gemini App (1M ctx, Deep Research, Lyria)',
  '- Grounded Docs & Synthesis: NotebookLM (up to 600 sources, Audio & Cinematic Video Overviews)',
  '- Coding & Audit Pools: AGY Gemini (78% 5h / 71% wk) · AGY Claude/GPT (100% 5h / 100% wk) · Codex GPT-6.3-Astra (100% 5h / 84% wk) · Claude Pro ($48 7d activity) · Gemini CLI (2,000/day)',
  'Action: Before heavy media, GPU, batch API, research, or large coding/review tasks — or on any 402/429 — call `pooldeck_route_task` (and log spend or 402/429 via `pooldeck_log_usage`).',
].join('\n');

function buildMockSessionStatus(aware) {
  const clients = [
    {
      id: 'antigravity',
      name: 'Antigravity',
      mechanisms: ['MCP Server', 'SessionStart Hook', '3 Skills'],
      detail: 'Injects your live plan brief at Turn 0 + wires pooldeck-mcp and routing skills.',
      detected: true,
      mcpConfigured: aware,
      hookConfigured: aware,
      skillsInstalled: aware,
      aware,
    },
    {
      id: 'claude',
      name: 'Claude Code',
      mechanisms: ['MCP Server', 'SessionStart Hook', '3 Skills'],
      detail: 'Injects your live plan brief on startup & compact + wires pooldeck-mcp.',
      detected: true,
      mcpConfigured: aware,
      hookConfigured: aware,
      skillsInstalled: aware,
      aware,
    },
    {
      id: 'cursor',
      name: 'Cursor',
      mechanisms: ['MCP Server + Instructions'],
      detail: 'Connects pooldeck-mcp with plan-aware initialize instructions.',
      detected: true,
      mcpConfigured: aware,
      hookConfigured: false,
      skillsInstalled: false,
      aware,
    },
    {
      id: 'gemini-cli',
      name: 'Gemini CLI',
      mechanisms: ['MCP Server + Instructions'],
      detail: 'Connects pooldeck-mcp to ~/.gemini/settings.json.',
      detected: true,
      mcpConfigured: aware,
      hookConfigured: false,
      skillsInstalled: false,
      aware,
    },
    {
      id: 'codex',
      name: 'OpenAI Codex',
      mechanisms: ['MCP Server + Instructions'],
      detail: 'Adds [mcp_servers.pooldeck] to ~/.codex/config.toml.',
      detected: true,
      mcpConfigured: aware,
      hookConfigured: false,
      skillsInstalled: false,
      aware,
    },
  ];
  return {
    ok: true,
    allDetectedAware: aware,
    detectedCount: 5,
    awareCount: aware ? 5 : 0,
    tierConfigured: true,
    selectedTier: 'ai_ultra_20x',
    briefPreview: DEMO_BRIEF,
    briefTokensEstimate: Math.ceil(DEMO_BRIEF.length / 4),
    detectedTools: { hasColabMcp: true, hasGeminiApiPlugin: true },
    runtimeReady: true,
    clients,
  };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const coords = {};
  let sessionAwareFlag = false;

  console.log(`Starting temporary Vite server on 127.0.0.1:${PORT}...`);
  const viteProc = spawn(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['vite', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: REPO_ROOT, stdio: 'pipe', shell: process.platform === 'win32' }
  );

  let browser;
  try {
    await waitForServer(BASE_URL);
    console.log('Vite ready. Launching headless Chrome (2x retina)...');

    browser = await puppeteer.launch({
      executablePath: findChromeExecutable(),
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--font-render-hinting=none'],
    });

    const page = await browser.newPage();
    page.on('pageerror', (err) => console.error('[PAGEERROR]', err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.error('[CONSOLE ERROR]', msg.text());
    });
    await page.setViewport(VIEWPORT);

    // Deterministic loopback mock for 127.0.0.1:47321 so captures never depend on live machine state
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = req.url();
      if (!url.startsWith('http://127.0.0.1:47321')) {
        req.continue();
        return;
      }
      if (req.method() === 'OPTIONS') {
        req.respond({
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Accept, Content-Type',
          },
        });
        return;
      }
      const cors = { 'Access-Control-Allow-Origin': '*' };
      if (url.endsWith('/health')) {
        req.respond({
          status: 200,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify({
            ok: true,
            version: '5.0.0',
            service: 'pooldeck-agy-bridge',
            features: ['sync', 'agy-usage', 'agy-chat', 'pool-telemetry', 'session-awareness'],
          }),
        });
        return;
      }
      if (url.endsWith('/session-awareness/status')) {
        req.respond({
          status: 200,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify(buildMockSessionStatus(sessionAwareFlag)),
        });
        return;
      }
      if (url.endsWith('/session-awareness/install')) {
        sessionAwareFlag = true;
        req.respond({
          status: 200,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify({
            ok: true,
            installedClients: ['antigravity', 'claude', 'cursor', 'gemini-cli', 'codex'],
            results: [],
            status: buildMockSessionStatus(true),
          }),
        });
        return;
      }
      if (url.endsWith('/pool-telemetry')) {
        req.respond({
          status: 200,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify({ ok: true, state: { schemaVersion: 2, pools: {}, poolFlags: {} } }),
        });
        return;
      }
      req.respond({ status: 404, contentType: 'application/json', headers: cors, body: '{"error":"mock 404"}' });
    });

    await page.goto(BASE_URL, { waitUntil: 'networkidle0' });
    // Load clean demo state first via Zustand (open My Plan modal -> click Explore Ultra 20x Demo)
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('header button')).find((b) =>
        /Ultra|Pro|Plus|Free/i.test(b.textContent || '')
      );
      btn?.click();
    });
    await new Promise((r) => setTimeout(r, 300));
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) =>
        /Explore Ultra 20x Demo/i.test(b.textContent || '')
      );
      btn?.click();
    });
    await new Promise((r) => setTimeout(r, 400));

    // Polish persisted state for public product video (zero personal info, crisp multi-lab balances)
    await page.evaluate(() => {
      const raw = localStorage.getItem('pooldeck-google-ai-v1');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      const st = parsed.state;
      const nowIso = new Date().toISOString();
      st.isDemoData = false;
      st.onboarded = true;
      st.valueDisplayMode = 'usage';
      st.externalSubscriptions = {
        codexEnabled: true,
        codexTier: 'pro',
        claudeEnabled: true,
        claudeTier: 'pro',
      };
      if (st.pools['antigravity']) {
        st.pools['antigravity'].primaryRemainingPct = 78;
        st.pools['antigravity'].weeklyRemainingPct = 71;
        st.pools['antigravity'].verifiedSource = 'agy_cli_live';
        st.pools['antigravity'].lastVerifiedAt = nowIso;
      }
      if (st.pools['antigravity-partner']) {
        st.pools['antigravity-partner'].primaryRemainingPct = 100;
        st.pools['antigravity-partner'].weeklyRemainingPct = 100;
        st.pools['antigravity-partner'].verifiedSource = 'agy_cli_live';
        st.pools['antigravity-partner'].lastVerifiedAt = nowIso;
      }
      if (st.pools['openai-codex']) {
        st.pools['openai-codex'].visible = true;
        st.pools['openai-codex'].primaryRemainingPct = 100;
        st.pools['openai-codex'].weeklyRemainingPct = 84;
        st.pools['openai-codex'].verifiedSource = 'codex_local_live';
        st.pools['openai-codex'].lastVerifiedAt = nowIso;
      }
      if (st.pools['claude-code']) {
        st.pools['claude-code'].visible = true;
        st.pools['claude-code'].primaryRemainingPct = 92;
        st.pools['claude-code'].weeklyRemainingPct = 88;
        st.pools['claude-code'].observedApiActivityUsd7d = 48.2;
        st.pools['claude-code'].verifiedSource = 'claude_local_activity';
        st.pools['claude-code'].lastVerifiedAt = nowIso;
      }
      if (st.pools['google-flow']) {
        st.pools['google-flow'].used = 2400; // 22,600 left
      }
      if (st.pools['google-colab']) {
        st.pools['google-colab'].visible = true;
        st.pools['google-colab'].used = 15; // 1,985 / 2,000 CU left
        st.pools['google-colab'].limit = 2000;
      }
      // Realistic Meta-Analysis Coach metrics for the Council screenshot (zero personal info)
      st.promptOutcomes = [
        { v: 1, eventId: 'e1', cardId: 'c1', fingerprint: 'f1', projectId: 'proj-pooldeck', projectName: 'pooldeck', at: nowIso, event: 'copied', archetype: 'flow_video_visuals', targetAgent: 'google_flow', targetPoolId: 'google-flow', policyVersion: 1, rank: 1, exploration: true },
        { v: 1, eventId: 'e2', cardId: 'c1', fingerprint: 'f1', projectId: 'proj-pooldeck', projectName: 'pooldeck', at: nowIso, event: 'completed', archetype: 'flow_video_visuals', targetAgent: 'google_flow', targetPoolId: 'google-flow', policyVersion: 1, rank: 1, exploration: true },
        { v: 1, eventId: 'e3', cardId: 'c2', fingerprint: 'f2', projectId: 'proj-pooldeck', projectName: 'pooldeck', at: nowIso, event: 'copied', archetype: 'fresh_perspective_review', targetAgent: 'codex_astra', targetPoolId: 'openai-codex', policyVersion: 1, rank: 1, exploration: false },
        { v: 1, eventId: 'e4', cardId: 'c2', fingerprint: 'f2', projectId: 'proj-pooldeck', projectName: 'pooldeck', at: nowIso, event: 'completed', archetype: 'fresh_perspective_review', targetAgent: 'codex_astra', targetPoolId: 'openai-codex', policyVersion: 1, rank: 1, exploration: false },
        { v: 1, eventId: 'e5', cardId: 'c3', fingerprint: 'f3', projectId: 'proj-pixelforge', projectName: 'pixel-forge', at: nowIso, event: 'copied', archetype: 'regression_tests', targetAgent: 'antigravity_claude', targetPoolId: 'antigravity-partner', policyVersion: 1, rank: 2, exploration: false },
        { v: 1, eventId: 'e6', cardId: 'c3', fingerprint: 'f3', projectId: 'proj-pixelforge', projectName: 'pixel-forge', at: nowIso, event: 'completed', archetype: 'regression_tests', targetAgent: 'antigravity_claude', targetPoolId: 'antigravity-partner', policyVersion: 1, rank: 2, exploration: false },
        { v: 1, eventId: 'e7', cardId: 'c4', fingerprint: 'f4', projectId: 'proj-pixelforge', projectName: 'pixel-forge', at: nowIso, event: 'copied', archetype: 'docs_launch_polish', targetAgent: 'antigravity_gemini', targetPoolId: 'antigravity', policyVersion: 1, rank: 3, exploration: false },
      ];
      st.localProjectSignals = [
        {
          projectId: 'proj-pooldeck',
          name: 'pooldeck',
          source: 'local_git',
          branch: 'main',
          lastActivityAt: nowIso,
          recentCommits7d: 14,
          dirtyFileCount: 0,
          handoffBrief: {
            whereLeftOff: 'Shipped 1-Click Session Awareness & Colab GPU offload; 22,600 monthly Flow credits are untouched with 9 days until reset.',
            recentCommits: [
              'feat: add one-click Session Awareness across 5 AI clients',
              'perf: streamline PoolDeck to 5 tabs (-67% bundle)',
              'feat(colab): sync google-colab MCP router & L4 video pipeline',
            ],
            keyPoints: ['24/24 test suites green', '11 MCP tools + SessionStart hook live'],
            openDecisions: [
              {
                id: 'dec-video',
                question: 'Use idle Google Flow credits to generate a 1080p launch reveal clip?',
                optionsHint: 'Veo 3.1 cinema (100 cr) vs static screenshots',
              },
              {
                id: 'dec-release',
                question: 'Publish v5.0.0 GitHub release with updated explainer video?',
                optionsHint: 'Tag v5.0.0 + attach 1080p MP4',
              },
            ],
          },
          signals: [
            {
              id: 'sig-flow-vid',
              kind: 'visual_flow_opportunity',
              confidence: 'high',
              summary: 'Recent UI overhaul in PoolDeck — 22,600 Flow credits expire in 9d',
              files: ['src/App.tsx', 'src/components/McpServerCard.tsx'],
              evidence: '22,600 / 25,000 monthly Flow credits untouched',
            },
            {
              id: 'sig-audit',
              kind: 'subsystem_concentration',
              confidence: 'high',
              summary: 'Concentrated edits across sessionAwarenessInstaller.mjs & agy-bridge.mjs',
              files: ['scripts/lib/sessionAwarenessInstaller.mjs', 'scripts/agy-bridge.mjs'],
              evidence: 'Cross-lab audit ideal for open Codex GPT-6.3-Astra weekly headroom',
            },
          ],
        },
        {
          projectId: 'proj-pixelforge',
          name: 'pixel-forge',
          source: 'local_git',
          branch: 'feat/shader-pass',
          lastActivityAt: nowIso,
          recentCommits7d: 7,
          dirtyFileCount: 2,
          handoffBrief: {
            whereLeftOff: 'Completed PBR shader pipeline; needs automated regression tests and sprite atlas icons.',
            recentCommits: ['feat: add bloom post-processing pass', 'fix: normal map tangent basis'],
            keyPoints: ['60fps target met on mid-tier GPUs'],
            openDecisions: [
              {
                id: 'dec-tests',
                question: 'Offload unit test suite generation to Codex Astra or AGY Partner?',
                optionsHint: 'Codex Astra 84% wk · AGY Partner 100% wk',
              },
            ],
          },
          signals: [
            {
              id: 'sig-tests',
              kind: 'code_without_tests',
              confidence: 'medium',
              summary: '3 shader utility modules modified without unit tests',
              files: ['src/shaders/bloom.ts', 'src/shaders/tangents.ts'],
              evidence: '0 matching *.test.ts edits in last 7d',
            },
          ],
        },
      ];
      localStorage.setItem('pooldeck-google-ai-v1', JSON.stringify(parsed));
    });

    await page.reload({ waitUntil: 'networkidle0' });
    await page.evaluate(() => document.fonts.ready);
    await new Promise((r) => setTimeout(r, 500));

    // Measure Pool Deck hero rects
    coords.apiToggleBtn = await measureRect1080p(page, () => {
      const btn = Array.from(document.querySelectorAll('header button')).find((b) =>
        /API \$/i.test(b.textContent || '')
      );
      return btn?.getBoundingClientRect() || null;
    });
    coords.sessionBanner = await measureRect1080p(page, () => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) =>
        /Make Sessions Aware \(1 Click\)/i.test(b.textContent || '')
      );
      return btn?.closest('div.rounded-2xl')?.getBoundingClientRect() || null;
    });
    coords.poolCards = {
      antigravity: await measureRect1080p(page, () => document.getElementById('pool-card-antigravity')?.getBoundingClientRect() || null),
      partner: await measureRect1080p(page, () => document.getElementById('pool-card-antigravity-partner')?.getBoundingClientRect() || null),
      codex: await measureRect1080p(page, () => document.getElementById('pool-card-openai-codex')?.getBoundingClientRect() || null),
      flow: await measureRect1080p(page, () => document.getElementById('pool-card-google-flow')?.getBoundingClientRect() || null),
      colab: await measureRect1080p(page, () => document.getElementById('pool-card-google-colab')?.getBoundingClientRect() || null),
    };

    // 1. Clean v5 Pool Deck (Usage mode + Session Awareness strip)
    await page.screenshot({ path: path.join(OUT_DIR, '01-pool-deck.png') });
    console.log('Captured 01-pool-deck.png');

    // 2. Flip ON API $ Value Mode ($15.6k/mo!)
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('header button')).find((b) =>
        /API \$/i.test(b.textContent || '')
      );
      btn?.click();
    });
    await new Promise((r) => setTimeout(r, 350));
    await page.screenshot({ path: path.join(OUT_DIR, '02-pool-deck-api-value.png') });
    console.log('Captured 02-pool-deck-api-value.png');

    // Flip API $ back to clean Usage mode for Task Router
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('header button')).find((b) =>
        /\/mo|API \$/i.test(b.textContent || '')
      );
      btn?.click();
    });
    await new Promise((r) => setTimeout(r, 250));

    // 3. Task Router empty focused
    const searchSel = 'input[placeholder*="What are you doing"]';
    await page.click(searchSel);
    await new Promise((r) => setTimeout(r, 150));
    coords.searchInput = await measureRect1080p(
      page,
      () => document.querySelector('input[placeholder*="What are you doing"]')?.getBoundingClientRect() || null
    );
    await page.screenshot({ path: path.join(OUT_DIR, '03-task-router-empty.png') });
    console.log('Captured 03-task-router-empty.png');

    // 4a. Type "veo" -> Google Flow · Veo 3.1
    await page.type(searchSel, 'veo', { delay: 10 });
    await new Promise((r) => setTimeout(r, 250));
    coords.routeResult = await measureRect1080p(page, () => {
      const span = Array.from(document.querySelectorAll('span')).find((el) =>
        /Best open pool for/i.test(el.textContent || '')
      );
      return span?.closest('div.rounded-xl')?.getBoundingClientRect() || null;
    });
    await page.screenshot({ path: path.join(OUT_DIR, '04-task-router-veo.png') });
    console.log('Captured 04-task-router-veo.png');

    // 4b. Clear and type "colab" -> Google Colab via colab-mcp
    await page.click('button[aria-label="Clear search"]');
    await new Promise((r) => setTimeout(r, 120));
    await page.type(searchSel, 'colab', { delay: 10 });
    await new Promise((r) => setTimeout(r, 250));
    await page.screenshot({ path: path.join(OUT_DIR, '04b-task-router-colab.png') });
    console.log('Captured 04b-task-router-colab.png');
    await page.click('button[aria-label="Clear search"]');

    // 5. Sync & Setup -> One-Click Session Awareness (Unwired)
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('nav button')).find((b) =>
        /Sync & Setup/i.test(b.textContent || '')
      );
      btn?.click();
    });
    await page.waitForSelector('#session-awareness-card', { timeout: 10000 });
    await new Promise((r) => setTimeout(r, 450));
    coords.oneClickBtn = await measureRect1080p(page, () => {
      const btn = Array.from(document.querySelectorAll('#session-awareness-card button')).find((b) =>
        /Make Sessions Aware \(1 Click\)/i.test(b.textContent || '')
      );
      return btn?.getBoundingClientRect() || null;
    });
    coords.briefBox = await measureRect1080p(
      page,
      () => document.querySelector('#session-awareness-card pre')?.getBoundingClientRect() || null
    );
    await page.screenshot({ path: path.join(OUT_DIR, '05-session-awareness-unwired.png') });
    console.log('Captured 05-session-awareness-unwired.png');

    // 6. Click "Make Sessions Aware (1 Click)" -> All 5 Clients Aware!
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('#session-awareness-card button')).find((b) =>
        /Make Sessions Aware \(1 Click\)/i.test(b.textContent || '')
      );
      btn?.click();
    });
    await page.waitForFunction(
      () => document.body.innerText.includes('5 Clients Aware'),
      { timeout: 8000 }
    );
    await new Promise((r) => setTimeout(r, 450));
    await page.screenshot({ path: path.join(OUT_DIR, '06-session-awareness-wired.png') });
    console.log('Captured 06-session-awareness-wired.png');

    // 7. Dismiss toast, then Next Moves -> Expand "Brief & Decisions" on Card #1
    await page.evaluate(() => {
      const dismiss = document.querySelector('button[aria-label="Dismiss"]');
      if (dismiss instanceof HTMLElement) dismiss.click();
    });
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('nav button')).find((b) =>
        /Next Moves/i.test(b.textContent || '')
      );
      btn?.click();
    });
    await page.waitForFunction(
      () => document.body.innerText.includes('Brief & Decisions'),
      { timeout: 10000 }
    );
    await new Promise((r) => setTimeout(r, 350));
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) =>
        /Brief & Decisions/i.test(b.textContent || '')
      );
      btn?.click();
    });
    await new Promise((r) => setTimeout(r, 350));
    coords.firstMoveCard = await measureRect1080p(
      page,
      () => document.querySelector('article')?.getBoundingClientRect() || null
    );
    await page.screenshot({ path: path.join(OUT_DIR, '07-next-moves-expanded.png') });
    console.log('Captured 07-next-moves-expanded.png');

    // 8. Meta Coach & Council sub-tab inside Next Moves + convene instant synthesis
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) =>
        /Meta Coach & Council/i.test(b.textContent || '')
      );
      btn?.click();
    });
    await new Promise((r) => setTimeout(r, 350));
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) =>
        /Convene Council/i.test(b.textContent || '')
      );
      btn?.click();
    });
    await new Promise((r) => setTimeout(r, 500));
    await page.evaluate(() => {
      const dismiss = document.querySelector('button[aria-label="Dismiss"]');
      if (dismiss instanceof HTMLElement) dismiss.click();
    });
    await new Promise((r) => setTimeout(r, 150));
    await page.screenshot({ path: path.join(OUT_DIR, '08-meta-council.png') });
    console.log('Captured 08-meta-council.png');

    // 9. Return to Pool Deck & open Phone Sync QR modal
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('nav button')).find((b) =>
        /^Pool Deck$/i.test((b.textContent || '').trim())
      );
      btn?.click();
    });
    await new Promise((r) => setTimeout(r, 300));
    await page.click('button[aria-label="Phone Sync"]');
    await page.waitForFunction(
      () => {
        const img = document.querySelector('img[alt="Phone sync QR code"]');
        return img && img.complete && img.naturalWidth > 0;
      },
      { timeout: 8000 }
    );
    // Display canonical public domain in the readOnly link box for the public promo video
    await page.evaluate(() => {
      const inp = document.querySelector('input[readonly]');
      if (inp instanceof HTMLInputElement) {
        inp.value = inp.value.replace(/^http:\/\/127\.0\.0\.1:\d+\//, 'https://pooldeck.fulcrumstudios.dev/');
      }
      const dismiss = document.querySelector('button[aria-label="Dismiss"]');
      if (dismiss instanceof HTMLElement) dismiss.click();
    });
    await new Promise((r) => setTimeout(r, 250));
    await page.screenshot({ path: path.join(OUT_DIR, '09-phone-sync-qr.png') });
    console.log('Captured 09-phone-sync-qr.png');

    // 10. Close modal & capture 390x844 mobile deck
    await page.click('button[aria-label="Close"]');
    await new Promise((r) => setTimeout(r, 200));
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
    await new Promise((r) => setTimeout(r, 350));
    await page.screenshot({ path: path.join(OUT_DIR, '10-mobile-deck.png') });
    console.log('Captured 10-mobile-deck.png');

    fs.writeFileSync(COORDS_PATH, JSON.stringify(coords, null, 2) + '\n');
    console.log(`Saved exact measured coordinates -> ${COORDS_PATH}`);
    console.log('All 11 retina v5 UI frames captured cleanly!');
  } finally {
    if (browser) await browser.close();
    if (viteProc && !viteProc.killed) {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', String(viteProc.pid), '/f', '/t'], { stdio: 'ignore' });
      } else {
        viteProc.kill('SIGTERM');
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
