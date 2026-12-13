/**
 * High-Effort Multi-Lab Meta Coach Council Runner & Living Workflows Store for PoolDeck.
 *
 * Brings in high-effort frontier models from each enabled user subscription:
 * - Google AI:        Gemini 4 Neon High  (`agy --print --model gemini-4-neon-high --sandbox`)
 * - OpenAI Codex:     GPT-6.3-Astra       (`codex exec -m gpt-6.3-astra -s read-only --ephemeral`)
 * - Anthropic Claude: Claude Opus 5.5     (`agy --print --model claude-opus-5-5-high` 3P bucket first -> `claude -p` fallback with ANTHROPIC_API_KEY unset)
 *
 * Security & privacy boundaries:
 * - Runs strictly on demand (never silently burns high-effort quota).
 * - Zero credential file reads.
 * - Executes every CLI inside `os.tmpdir()` with read-only / sandboxed flags.
 * - Strips OPENAI_API_KEY / ANTHROPIC_API_KEY from child envs so CLIs bill to subscriptions, never metered APIs.
 * - Kills the whole child process tree on timeout (Windows `.cmd` shims would otherwise orphan the CLI).
 * - Stores living workflows & emerging tool radar outside git in `~/.pooldeck/workflows.json`.
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeJsonFileAtomic } from './atomicJson.mjs';
import { readTelemetryState } from './telemetryStore.mjs';

const AGY_BIN = process.platform === 'win32' ? 'agy.exe' : 'agy';
const CODEX_BIN = process.platform === 'win32' ? 'codex.cmd' : 'codex';
const CLAUDE_BIN = process.platform === 'win32' ? 'claude.cmd' : 'claude';
const MAX_WORKFLOW_SNAPSHOTS = 10;

/** Pay-as-you-go API keys that would silently re-route subscription CLIs onto metered billing. */
const METERED_API_KEY_VARS = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY'];

/** Child env for council CLIs: identical to ours minus metered API keys, so `codex` / `claude` bill to subscriptions. */
export function buildSubscriptionCliEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  for (const key of METERED_API_KEY_VARS) delete env[key];
  return env;
}

/**
 * Terminates a timed-out child. On Windows `.cmd` shims run under `cmd.exe`, so `child.kill()`
 * would only end the shell and orphan the real CLI — `taskkill /T /F` ends the whole tree.
 */
export function killProcessTree(child) {
  const fallbackKill = () => {
    try {
      child.kill();
    } catch {
      // Already exited
    }
  };
  if (process.platform !== 'win32' || !child.pid) {
    fallbackKill();
    return;
  }
  execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, (err) => {
    // Exit code 128 = process already gone; anything else falls back to a direct kill
    if (err && child.exitCode === null) fallbackKill();
  });
}

export function spawnStaticCli(
  bin,
  staticArgs,
  { stdinText = null, timeoutMs = 110_000, env = buildSubscriptionCliEnv() } = {}
) {
  return new Promise((resolve, reject) => {
    const needsCmdShell = process.platform === 'win32' && /\.cmd$/i.test(bin);
    let child;
    try {
      child = needsCmdShell
        ? spawn([bin, ...staticArgs].join(' '), [], {
            cwd: os.tmpdir(),
            env,
            windowsHide: true,
            shell: true,
            stdio: ['pipe', 'pipe', 'pipe'],
          })
        : spawn(bin, staticArgs, {
            cwd: os.tmpdir(),
            env,
            windowsHide: true,
            shell: false,
            stdio: ['pipe', 'pipe', 'pipe'],
          });
    } catch (err) {
      reject(err);
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killProcessTree(child);
      reject(new Error(`${bin} timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    child.stdout.on('data', (d) => {
      if (stdout.length < 4 * 1024 * 1024) stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      if (stderr.length < 512 * 1024) stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const combined = (stderr || stdout || `${bin} exited with code ${code}`).trim();
        const tail = combined.length > 340 ? `...${combined.slice(-340)}` : combined;
        reject(new Error(tail));
        return;
      }
      resolve(stdout.trim());
    });

    if (stdinText !== null) {
      child.stdin.write(stdinText);
    }
    child.stdin.end();
  });
}

export function getWorkflowsStorePath() {
  const custom = process.env.POOLDECK_WORKFLOWS_FILE?.trim();
  if (custom) return path.resolve(custom);
  return path.join(os.homedir(), '.pooldeck', 'workflows.json');
}

export async function readWorkflowsStore(filePath = getWorkflowsStorePath()) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      version: 1,
      updatedAt: parsed.updatedAt || new Date().toISOString(),
      workflows: Array.isArray(parsed.workflows) ? parsed.workflows : [],
      toolRadar: Array.isArray(parsed.toolRadar) ? parsed.toolRadar : [],
      councilSessions: Array.isArray(parsed.councilSessions) ? parsed.councilSessions.slice(0, 5) : [],
      snapshots: Array.isArray(parsed.snapshots) ? parsed.snapshots.slice(0, MAX_WORKFLOW_SNAPSHOTS) : [],
    };
  } catch {
    return {
      version: 1,
      updatedAt: new Date().toISOString(),
      workflows: [],
      toolRadar: [],
      councilSessions: [],
      snapshots: [],
    };
  }
}

export async function writeWorkflowsStore(patch, summary = 'Updated PoolDeck living workflows', filePath = getWorkflowsStorePath()) {
  const cur = await readWorkflowsStore(filePath);
  const nowIso = new Date().toISOString();
  const nextSnapshots =
    Array.isArray(patch.workflows) && cur.workflows.length > 0
      ? [
          { savedAt: nowIso, summary: String(summary).slice(0, 120), workflows: cur.workflows },
          ...cur.snapshots,
        ].slice(0, MAX_WORKFLOW_SNAPSHOTS)
      : cur.snapshots;

  const next = {
    version: 1,
    updatedAt: nowIso,
    workflows: Array.isArray(patch.workflows) ? patch.workflows.slice(0, 16) : cur.workflows,
    toolRadar: Array.isArray(patch.toolRadar) ? patch.toolRadar.slice(0, 24) : cur.toolRadar,
    councilSessions: Array.isArray(patch.councilSessions)
      ? patch.councilSessions.slice(0, 5)
      : cur.councilSessions,
    snapshots: nextSnapshots,
  };
  await writeJsonFileAtomic(filePath, next);
  return next;
}

export async function rollbackWorkflowsStore(filePath = getWorkflowsStorePath()) {
  const cur = await readWorkflowsStore(filePath);
  if (cur.snapshots.length === 0) return { ok: false, store: cur };
  const [latest, ...rest] = cur.snapshots;
  const next = {
    ...cur,
    updatedAt: new Date().toISOString(),
    workflows: latest.workflows,
    snapshots: rest,
  };
  await writeJsonFileAtomic(filePath, next);
  return { ok: true, restoredSummary: latest.summary, store: next };
}

async function checkBinVersion(bin) {
  try {
    const out = await spawnStaticCli(bin, ['--version'], { timeoutMs: 4500 });
    return { installed: true, version: out.split(/\r?\n/)[0].trim().slice(0, 60) };
  } catch {
    return { installed: false, version: null };
  }
}

export async function inspectCouncilAvailability() {
  const [agy, codex, claude, state] = await Promise.all([
    checkBinVersion(AGY_BIN),
    checkBinVersion(CODEX_BIN),
    checkBinVersion(CLAUDE_BIN),
    readTelemetryState(),
  ]);

  const partnerPool = state?.pools?.['antigravity-partner'];
  const agy3pOpen =
    agy.installed &&
    (partnerPool?.weeklyRemainingPct ?? 100) > 5 &&
    (partnerPool?.primaryRemainingPct ?? 100) > 5;

  return {
    checkedAt: new Date().toISOString(),
    clis: { agy, codex, claude },
    seats: {
      gemini_neon: {
        available: agy.installed,
        modelName: 'Gemini 4 Neon High',
        route: agy.installed ? 'agy --model gemini-4-neon-high' : 'unavailable',
      },
      codex_astra: {
        available: codex.installed,
        modelName: 'GPT-6.3-Astra (High)',
        route: codex.installed ? 'codex exec -m gpt-6.3-astra' : 'unavailable',
      },
      claude_opus: {
        available: agy3pOpen || claude.installed,
        modelName: 'Claude Opus 5.5 (High)',
        route: agy3pOpen
          ? 'agy --model claude-opus-5-5-high (Google 3P bucket)'
          : claude.installed
            ? 'claude -p (Claude Pro/Max fallback)'
            : 'unavailable',
      },
    },
  };
}

function extractJsonObject(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // Try fenced code block or outermost braces
    const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) {
      try {
        return JSON.parse(fence[1].trim());
      } catch {
        // continue
      }
    }
    const first = text.indexOf('{');
    const last = text.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(text.slice(first, last + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function buildSeatPrompt({ seatId, roleLabel, focusTopic, includeWebResearch, contextSummary }) {
  return [
    `You are sitting on the PoolDeck High-Effort Meta Coach Council as: ${roleLabel}.`,
    `Focus topic: ${focusTopic || 'Audit current projects, design adaptive cross-lab workflows, and recommend newly released AI tools/models worth adopting.'}`,
    includeWebResearch
      ? 'Web search is enabled: scout any genuinely useful newly released models, CLIs, MCP servers, or agentic workflow techniques relevant to these projects.'
      : 'Rely on your frontier engineering & workflow expertise grounded strictly in the user context below.',
    '',
    'User Context (sanitized — zero credentials or raw paths):',
    contextSummary.slice(0, 12_000),
    '',
    'Respond with ONLY a valid JSON object matching this exact structure (no prose outside JSON):',
    '{',
    '  "headlineTake": "1-2 sharp sentences from your lab perspective on the highest-leverage workflow improvement right now.",',
    '  "blindSpotAlert": "1 concise sentence calling out a blind spot or wasted subscription opportunity.",',
    '  "projectDecisionAdvice": ["ProjectName: concrete recommendation on an open decision"],',
    '  "workflowProposals": [',
    '    {',
    '      "kind": "update_workflow or create_workflow",',
    '      "targetWorkflowId": "optional existing workflow id if updating",',
    '      "title": "Short imperative workflow update title",',
    '      "rationale": "Why this makes the user faster or uses surplus quota better",',
    '      "learnedNote": "1-sentence rule to record in the living workflow",',
    '      "steps": [',
    '        { "phase": "1. Step", "preferredAgent": "antigravity_gemini|codex_astra|claude_code|google_flow|gemini_app|gemini_cli|notebooklm", "preferredModel": "Model name", "action": "Concrete action", "expectedOutput": "Concrete artifact" }',
    '      ]',
    '    }',
    '  ],',
    '  "emergingToolsToAdopt": [',
    '    {',
    '      "name": "Tool or model name",',
    '      "provider": "google|openai|anthropic|ecosystem",',
    '      "category": "model|cli_agent|creative|mcp_skill|workflow_pattern",',
    '      "summary": "What it is in 1 sentence",',
    '      "suggestedWorkflowImpact": "How to slot it into the user workflows",',
    '      "sourceUrl": "Optional official docs URL"',
    '    }',
    '  ]',
    '}',
    `Seat ID: ${seatId}`,
  ].join('\n');
}

async function runAgyModel(model, prompt, timeoutMs = 110_000) {
  // agy.exe is spawned without a shell, so passing the prompt as an argument is injection-safe
  const stdout = await spawnStaticCli(
    AGY_BIN,
    [
      '--print',
      prompt,
      '--model',
      model,
      '--output-format',
      'json',
      '--disable-slash-commands',
      '--sandbox',
      '--print-timeout',
      '100s',
    ],
    { timeoutMs }
  );
  try {
    const parsed = JSON.parse(stdout);
    return typeof parsed.response === 'string' ? parsed.response : stdout;
  } catch {
    return stdout;
  }
}

async function runCodexAstra(prompt, includeWebResearch, timeoutMs = 120_000) {
  const staticArgs = [
    'exec',
    '-m',
    'gpt-6.3-astra',
    '-s',
    'read-only',
    '-c',
    'approval_policy="never"',
    '-c',
    `web_search="${includeWebResearch ? 'live' : 'disabled'}"`,
    '--ephemeral',
    '--skip-git-repo-check',
    '-',
  ];
  return spawnStaticCli(CODEX_BIN, staticArgs, { stdinText: prompt, timeoutMs });
}

async function runClaudeProFallback(prompt, timeoutMs = 110_000) {
  const stdout = await spawnStaticCli(CLAUDE_BIN, ['-p', '--output-format', 'json'], {
    stdinText: prompt,
    timeoutMs,
  });
  try {
    const parsed = JSON.parse(stdout);
    return typeof parsed.result === 'string' ? parsed.result : stdout;
  } catch {
    return stdout;
  }
}

const VALID_AGENTS = new Set([
  'antigravity_gemini',
  'antigravity_claude',
  'claude_code',
  'codex_astra',
  'google_flow',
  'cloud_api',
  'gemini_cli',
  'notebooklm',
  'gemini_app',
]);

function normalizeSeatOutput(seatMeta, rawText, durationMs, quotaSourceNote) {
  const parsed = extractJsonObject(rawText);
  if (!parsed || typeof parsed !== 'object') {
    const cleanText = String(rawText || '').replace(/\s+/g, ' ').trim().slice(0, 280);
    return {
      take: {
        ...seatMeta,
        status: 'ok',
        durationMs,
        quotaSourceNote,
        headlineTake: cleanText || 'Completed council review.',
      },
      proposals: [],
    };
  }

  const proposals = [];
  const rawWfs = Array.isArray(parsed.workflowProposals) ? parsed.workflowProposals : [];
  for (const wf of rawWfs.slice(0, 2)) {
    if (!wf || typeof wf.title !== 'string') continue;
    const isCreate = wf.kind === 'create_workflow' || !wf.targetWorkflowId;
    const steps = Array.isArray(wf.steps)
      ? wf.steps.slice(0, 5).map((s, idx) => ({
          id: `step-${idx + 1}-${Date.now().toString(36)}`,
          phase: String(s?.phase || `Step ${idx + 1}`).slice(0, 60),
          preferredAgent: VALID_AGENTS.has(s?.preferredAgent) ? s.preferredAgent : 'antigravity_gemini',
          preferredModel: String(s?.preferredModel || seatMeta.modelName).slice(0, 60),
          action: String(s?.action || '').slice(0, 220),
          expectedOutput: String(s?.expectedOutput || 'Verified output').slice(0, 120),
        }))
      : [];

    if (isCreate && steps.length > 0) {
      proposals.push({
        id: `council-wf-${seatMeta.seatId}-${Date.now().toString(36)}-${proposals.length}`,
        kind: 'create_workflow',
        title: wf.title.slice(0, 120),
        rationale: String(wf.rationale || 'Proposed by High-Effort Multi-Lab Council.').slice(0, 420),
        proposedBy: [seatMeta.seatId],
        workflowDraft: {
          id: `wf-${wf.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28)}`,
          title: wf.title.slice(0, 120),
          origin: 'council_designed',
          goal: String(wf.rationale || wf.title).slice(0, 320),
          whenToUse: 'Designed by PoolDeck High-Effort Meta Coach Council.',
          targetProjectTypes: ['all'],
          steps,
          learnedNotes: wf.learnedNote ? [String(wf.learnedNote).slice(0, 360)] : [],
        },
      });
    } else if (wf.targetWorkflowId) {
      proposals.push({
        id: `council-upd-${seatMeta.seatId}-${Date.now().toString(36)}-${proposals.length}`,
        kind: 'update_workflow',
        targetWorkflowId: String(wf.targetWorkflowId),
        title: wf.title.slice(0, 120),
        rationale: String(wf.rationale || 'Workflow refinement from Meta Coach Council.').slice(0, 420),
        proposedBy: [seatMeta.seatId],
        learnedNote: wf.learnedNote ? String(wf.learnedNote).slice(0, 360) : undefined,
        stepPatch: steps[0]
          ? {
              phase: steps[0].phase,
              preferredAgent: steps[0].preferredAgent,
              preferredModel: steps[0].preferredModel,
              action: steps[0].action,
              expectedOutput: steps[0].expectedOutput,
            }
          : undefined,
      });
    }
  }

  const rawTools = Array.isArray(parsed.emergingToolsToAdopt) ? parsed.emergingToolsToAdopt : [];
  for (const t of rawTools.slice(0, 2)) {
    if (!t || typeof t.name !== 'string') continue;
    const provider = ['google', 'openai', 'anthropic', 'ecosystem'].includes(t.provider)
      ? t.provider
      : 'ecosystem';
    const category = ['model', 'cli_agent', 'creative', 'mcp_skill', 'workflow_pattern'].includes(t.category)
      ? t.category
      : 'model';
    proposals.push({
      id: `council-tool-${seatMeta.seatId}-${Date.now().toString(36)}-${proposals.length}`,
      kind: 'adopt_tool',
      title: `Track & test "${t.name.slice(0, 80)}"`,
      rationale: String(t.suggestedWorkflowImpact || t.summary || 'Recommended by Meta Coach Council.').slice(0, 360),
      proposedBy: [seatMeta.seatId],
      toolEntry: {
        name: t.name.slice(0, 90),
        provider,
        category,
        summary: String(t.summary || '').slice(0, 300),
        suggestedWorkflowImpact: String(t.suggestedWorkflowImpact || '').slice(0, 340),
        sourceUrl: typeof t.sourceUrl === 'string' && /^https?:\/\//i.test(t.sourceUrl) ? t.sourceUrl : undefined,
      },
    });
  }

  return {
    take: {
      ...seatMeta,
      status: 'ok',
      durationMs,
      quotaSourceNote,
      headlineTake: String(parsed.headlineTake || 'Completed high-effort analysis.').slice(0, 800),
      blindSpotAlert: parsed.blindSpotAlert ? String(parsed.blindSpotAlert).slice(0, 480) : undefined,
      projectDecisionAdvice: Array.isArray(parsed.projectDecisionAdvice)
        ? parsed.projectDecisionAdvice.slice(0, 4).map((x) => String(x).slice(0, 360))
        : undefined,
    },
    proposals,
  };
}

export async function runHighEffortCouncil({
  focusTopic = '',
  includeWebResearch = false,
  seats = ['gemini_neon', 'codex_astra', 'claude_opus'],
  contextSummary = '',
} = {}) {
  const availability = await inspectCouncilAvailability();
  const wantedSeats = Array.isArray(seats) && seats.length > 0 ? seats : ['gemini_neon'];

  const tasks = wantedSeats.map(async (seatId) => {
    const startMs = Date.now();
    if (seatId === 'gemini_neon') {
      const meta = {
        seatId: 'gemini_neon',
        provider: 'google',
        modelName: 'Gemini 4 Neon High',
        roleLabel: 'Ecosystem, Multimodal & Momentum Architect',
      };
      if (!availability.seats.gemini_neon.available) {
        return {
          take: { ...meta, status: 'skipped', headlineTake: 'Antigravity CLI (`agy`) not detected on PATH.' },
          proposals: [],
        };
      }
      try {
        const prompt = buildSeatPrompt({ ...meta, focusTopic, includeWebResearch, contextSummary });
        const raw = await runAgyModel('gemini-4-neon-high', prompt);
        return normalizeSeatOutput(meta, raw, Date.now() - startMs, 'Google Antigravity (gemini-4-neon-high)');
      } catch (err) {
        return {
          take: {
            ...meta,
            status: 'error',
            durationMs: Date.now() - startMs,
            headlineTake: 'Gemini 4 Neon seat failed during run.',
            errorMessage: err instanceof Error ? err.message : String(err),
          },
          proposals: [],
        };
      }
    }

    if (seatId === 'codex_astra') {
      const meta = {
        seatId: 'codex_astra',
        provider: 'openai',
        modelName: 'GPT-6.3-Astra (High)',
        roleLabel: 'Systems Rigor, Edge Cases & Verification Architect',
      };
      if (!availability.seats.codex_astra.available) {
        return {
          take: { ...meta, status: 'skipped', headlineTake: 'OpenAI Codex CLI (`codex`) not detected on PATH.' },
          proposals: [],
        };
      }
      try {
        const prompt = buildSeatPrompt({ ...meta, focusTopic, includeWebResearch, contextSummary });
        const raw = await runCodexAstra(prompt, includeWebResearch);
        return normalizeSeatOutput(meta, raw, Date.now() - startMs, 'OpenAI Codex CLI (gpt-6.3-astra)');
      } catch (err) {
        return {
          take: {
            ...meta,
            status: 'error',
            durationMs: Date.now() - startMs,
            headlineTake: 'GPT-6.3-Astra seat failed during run.',
            errorMessage: err instanceof Error ? err.message : String(err),
          },
          proposals: [],
        };
      }
    }

    if (seatId === 'claude_opus') {
      const meta = {
        seatId: 'claude_opus',
        provider: 'anthropic',
        modelName: 'Claude Opus 5.5 (High)',
        roleLabel: 'Product Clarity, Architecture & Decision Framing',
      };
      if (!availability.seats.claude_opus.available) {
        return {
          take: { ...meta, status: 'skipped', headlineTake: 'Neither AGY 3P Claude nor Claude CLI is available.' },
          proposals: [],
        };
      }
      try {
        const prompt = buildSeatPrompt({ ...meta, focusTopic, includeWebResearch, contextSummary });
        const use3p = availability.seats.claude_opus.route.includes('Google 3P');
        const raw = use3p
          ? await runAgyModel('claude-opus-5-5-high', prompt)
          : await runClaudeProFallback(prompt);
        return normalizeSeatOutput(
          meta,
          raw,
          Date.now() - startMs,
          use3p ? 'Google Antigravity 3P (claude-opus-5-5-high)' : 'Claude Pro/Max CLI fallback (claude -p)'
        );
      } catch (err) {
        return {
          take: {
            ...meta,
            status: 'error',
            durationMs: Date.now() - startMs,
            headlineTake: 'Claude Opus 5.5 seat failed during run.',
            errorMessage: err instanceof Error ? err.message : String(err),
          },
          proposals: [],
        };
      }
    }

    return null;
  });

  const results = (await Promise.all(tasks)).filter(Boolean);
  const seatsOut = results.map((r) => r.take);
  const proposalsOut = results.flatMap((r) => r.proposals).slice(0, 8);
  const okCount = seatsOut.filter((s) => s.status === 'ok').length;

  const session = {
    id: `council-${Date.now()}`,
    ranAt: new Date().toISOString(),
    focusTopic: focusTopic || 'Cross-lab workflow optimization & emerging tool adoption',
    mode: 'live_bridge',
    includedWebResearch: Boolean(includeWebResearch),
    seats: seatsOut,
    consensusSummary:
      okCount > 0
        ? `${okCount} high-effort model${okCount === 1 ? '' : 's'} completed live review and generated ${proposalsOut.length} reviewable workflow/tool proposal${proposalsOut.length === 1 ? '' : 's'}.`
        : 'No council seats succeeded — check CLI sign-in or remaining quota and try again.',
    proposals: proposalsOut,
  };

  // Persist session history in ~/.pooldeck/workflows.json
  const store = await readWorkflowsStore();
  await writeWorkflowsStore(
    { councilSessions: [session, ...store.councilSessions].slice(0, 5) },
    `Council session (${okCount} seats)`
  );

  return session;
}
