/**
 * High-Effort Multi-Lab Meta Coach Council Runner & Living Workflows Store for PoolDeck.
 * Security: runs strictly on demand inside `os.tmpdir()`, strips metered API keys from child envs,
 * kills full child process trees on timeout, and stores workflows outside git in `~/.pooldeck/workflows.json`.
 */
import { execFile, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { readJsonForUpdate, readJsonOrNull, withFileLock, writeFileAtomicUnlocked } from './atomicJson.mjs';
import { readTelemetryState } from './telemetryStore.mjs';

const AGY_BIN = process.platform === 'win32' ? 'agy.exe' : 'agy';
const CODEX_BIN = process.platform === 'win32' ? 'codex.cmd' : 'codex';
const CLAUDE_BIN = process.platform === 'win32' ? 'claude.cmd' : 'claude';
const MAX_SNAPSHOTS = 10;
const AVAIL_TTL_MS = 60_000;
const METERED_API_KEY_VARS = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY'];
const VALID_AGENTS = new Set(['antigravity_gemini', 'antigravity_claude', 'claude_code', 'codex_astra', 'google_flow', 'google_colab', 'cloud_api', 'gemini_cli', 'notebooklm', 'gemini_app']);

let availCache = null;

export function buildSubscriptionCliEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  for (const key of METERED_API_KEY_VARS) delete env[key];
  return env;
}

export function killProcessTree(child) {
  const fallbackKill = () => { try { child.kill(); } catch { /* exited */ } };
  if (process.platform !== 'win32' || !child.pid) return fallbackKill();
  execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, (err) => {
    if (err && child.exitCode === null) fallbackKill();
  });
}

export function spawnStaticCli(bin, staticArgs, { stdinText = null, timeoutMs = 110_000, env = buildSubscriptionCliEnv() } = {}) {
  return new Promise((resolve, reject) => {
    const needsCmdShell = process.platform === 'win32' && /\.cmd$/i.test(bin);
    let child;
    try {
      child = needsCmdShell
        ? spawn([bin, ...staticArgs].join(' '), [], { cwd: os.tmpdir(), env, windowsHide: true, shell: true, stdio: ['pipe', 'pipe', 'pipe'] })
        : spawn(bin, staticArgs, { cwd: os.tmpdir(), env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      return reject(err);
    }

    let stdout = '', stderr = '', settled = false;
    const finish = (err, out) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      err ? reject(err) : resolve(out);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      killProcessTree(child);
      finish(new Error(`${bin} timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    // Decode as a stream: a multi-byte character can straddle two chunks.
    child.stdout.setEncoding('utf8').on('data', (text) => { if (stdout.length < 4 * 1024 * 1024) stdout += text; });
    child.stderr.setEncoding('utf8').on('data', (text) => { if (stderr.length < 512 * 1024) stderr += text; });
    child.stdin.on('error', () => {}); // a CLI that exits before reading its prompt; `close` reports why
    child.on('error', (err) => finish(err));
    child.on('close', (code) => {
      if (code !== 0) {
        const combined = (stderr || stdout || `${bin} exited with code ${code}`).trim();
        return finish(new Error(combined.length > 340 ? `...${combined.slice(-340)}` : combined));
      }
      finish(null, stdout.trim());
    });
    if (stdinText !== null) child.stdin.write(stdinText);
    child.stdin.end();
  });
}

export const getWorkflowsStorePath = () =>
  process.env.POOLDECK_WORKFLOWS_FILE?.trim() ? path.resolve(process.env.POOLDECK_WORKFLOWS_FILE.trim()) : path.join(os.homedir(), '.pooldeck', 'workflows.json');

const asArray = (value) => (Array.isArray(value) ? value : []);

const hydrateWorkflowsStore = (stored) => ({
  version: 1,
  updatedAt: stored?.updatedAt || new Date().toISOString(),
  workflows: asArray(stored?.workflows),
  toolRadar: asArray(stored?.toolRadar),
  councilSessions: asArray(stored?.councilSessions).slice(0, 5),
  snapshots: asArray(stored?.snapshots).slice(0, MAX_SNAPSHOTS),
});

export async function readWorkflowsStore(filePath = getWorkflowsStorePath()) {
  return hydrateWorkflowsStore(await readJsonOrNull(filePath));
}

/** Locked read-modify-write; `change(current)` returns the fields to replace, or `null` to leave the file alone. */
const updateWorkflowsStore = (filePath, change) =>
  withFileLock(filePath, async () => {
    const current = hydrateWorkflowsStore(await readJsonForUpdate(filePath));
    const patch = change(current);
    if (!patch) return current;
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
    await writeFileAtomicUnlocked(filePath, JSON.stringify(next, null, 2));
    return next;
  });

export const writeWorkflowsStore = (patch, summary = 'Updated PoolDeck living workflows', filePath = getWorkflowsStorePath()) =>
  updateWorkflowsStore(filePath, (current) => {
    const fields = {};
    if (Array.isArray(patch.toolRadar)) fields.toolRadar = patch.toolRadar.slice(0, 24);
    if (Array.isArray(patch.workflows)) {
      fields.workflows = patch.workflows.slice(0, 16);
      if (current.workflows.length > 0) {
        const snapshot = { savedAt: new Date().toISOString(), summary: String(summary).slice(0, 120), workflows: current.workflows };
        fields.snapshots = [snapshot, ...current.snapshots].slice(0, MAX_SNAPSHOTS);
      }
    }
    return fields;
  });

export async function rollbackWorkflowsStore(filePath = getWorkflowsStorePath()) {
  let restored = null;
  const store = await updateWorkflowsStore(filePath, ({ snapshots: [latest, ...rest] }) => {
    restored = latest;
    return latest ? { workflows: latest.workflows, snapshots: rest } : null;
  });
  return restored ? { ok: true, restoredSummary: restored.summary, store } : { ok: false, store };
}

const recordCouncilSession = (session) =>
  updateWorkflowsStore(getWorkflowsStorePath(), (current) => ({ councilSessions: [session, ...current.councilSessions].slice(0, 5) }));

async function checkBinVersion(bin) {
  try {
    const out = await spawnStaticCli(bin, ['--version'], { timeoutMs: 4500 });
    return { installed: true, version: out.split(/\r?\n/)[0].trim().slice(0, 60) };
  } catch {
    return { installed: false, version: null };
  }
}

export async function inspectCouncilAvailability({ force = false } = {}) {
  if (!force && availCache && Date.now() - availCache.at < AVAIL_TTL_MS) return availCache.res;
  const [agy, codex, claude, state] = await Promise.all([checkBinVersion(AGY_BIN), checkBinVersion(CODEX_BIN), checkBinVersion(CLAUDE_BIN), readTelemetryState()]);
  const partner = state.pools['antigravity-partner'];
  const partnerFlagged = Boolean(state.poolFlags['antigravity-partner']?.depleted);
  const agy3pOpen = agy.installed && !partnerFlagged && (partner?.weeklyRemainingPct ?? 100) > 5 && (partner?.primaryRemainingPct ?? 100) > 5;
  const res = {
    checkedAt: new Date().toISOString(),
    clis: { agy, codex, claude },
    seats: {
      gemini_neon: { available: agy.installed, modelName: 'Gemini 4 Neon High', route: agy.installed ? 'agy --model gemini-4-neon-high' : 'unavailable' },
      codex_astra: { available: codex.installed, modelName: 'GPT-6.3-Astra (High)', route: codex.installed ? 'codex exec -m gpt-6.3-astra' : 'unavailable' },
      claude_opus: { available: agy3pOpen || claude.installed, modelName: 'Claude Opus 5.5 (High)', route: agy3pOpen ? 'agy --model claude-opus-5-5-high (Google 3P bucket)' : claude.installed ? 'claude -p (Claude Pro/Max fallback)' : 'unavailable' },
    },
  };
  availCache = { at: Date.now(), res };
  return res;
}

function extractJsonObject(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;
  const candidates = [text, text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim()];
  const first = text.indexOf('{'), last = text.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  for (const c of candidates) {
    if (!c) continue;
    try { return JSON.parse(c); } catch { /* next */ }
  }
  return null;
}

function buildSeatPrompt({ seatId, roleLabel, focusTopic, includeWebResearch, contextSummary }) {
  return [
    `You sit on the PoolDeck High-Effort Meta Coach Council as: ${roleLabel}.`,
    `Focus: ${focusTopic || 'Audit current projects, design adaptive cross-lab workflows, and recommend newly released AI tools/models.'}`,
    includeWebResearch ? 'Web search enabled: scout genuinely useful newly released models, CLIs, MCP servers, or agentic workflow patterns.' : 'Ground recommendations strictly in the user context below.',
    '\nUser Context (sanitized):\n' + contextSummary.slice(0, 12_000),
    '\nRespond with ONLY valid JSON: { "headlineTake": "...", "blindSpotAlert": "...", "projectDecisionAdvice": ["Project: ..."], "workflowProposals": [{ "kind": "update_workflow|create_workflow", "targetWorkflowId": "optional", "title": "...", "rationale": "...", "learnedNote": "...", "steps": [{ "phase": "...", "preferredAgent": "antigravity_gemini|codex_astra|claude_code|google_flow|gemini_app|gemini_cli|notebooklm", "preferredModel": "...", "action": "...", "expectedOutput": "..." }] }], "emergingToolsToAdopt": [{ "name": "...", "provider": "google|openai|anthropic|ecosystem", "category": "model|cli_agent|creative|mcp_skill|workflow_pattern", "summary": "...", "suggestedWorkflowImpact": "...", "sourceUrl": "optional" }] }',
    `Seat ID: ${seatId}`,
  ].join('\n');
}

async function runAgyModel(model, prompt, timeoutMs = 110_000) {
  const stdout = await spawnStaticCli(AGY_BIN, ['--print', prompt, '--model', model, '--output-format', 'json', '--disable-slash-commands', '--sandbox', '--print-timeout', '100s'], { timeoutMs });
  try { const p = JSON.parse(stdout); return typeof p.response === 'string' ? p.response : stdout; } catch { return stdout; }
}

async function runCodexAstra(prompt, web, timeoutMs = 120_000) {
  return spawnStaticCli(CODEX_BIN, ['exec', '-m', 'gpt-6.3-astra', '-s', 'read-only', '-c', 'approval_policy="never"', '-c', `web_search="${web ? 'live' : 'disabled'}"`, '--ephemeral', '--skip-git-repo-check', '-'], { stdinText: prompt, timeoutMs });
}

async function runClaudeProFallback(prompt, timeoutMs = 110_000) {
  const stdout = await spawnStaticCli(CLAUDE_BIN, ['-p', '--output-format', 'json'], { stdinText: prompt, timeoutMs });
  try { const p = JSON.parse(stdout); return typeof p.result === 'string' ? p.result : stdout; } catch { return stdout; }
}

function normalizeSeatOutput(seatMeta, rawText, durationMs, quotaSourceNote) {
  const parsed = extractJsonObject(rawText);
  if (!parsed || typeof parsed !== 'object') {
    return { take: { ...seatMeta, status: 'ok', durationMs, quotaSourceNote, headlineTake: String(rawText || '').replace(/\s+/g, ' ').trim().slice(0, 280) || 'Completed council review.' }, proposals: [] };
  }
  const proposals = [];
  for (const wf of asArray(parsed.workflowProposals).slice(0, 2)) {
    if (!wf || typeof wf.title !== 'string') continue;
    const steps = asArray(wf.steps).slice(0, 5).map((s, idx) => ({
      id: `step-${idx + 1}-${Date.now().toString(36)}`,
      phase: String(s?.phase || `Step ${idx + 1}`).slice(0, 60),
      preferredAgent: VALID_AGENTS.has(s?.preferredAgent) ? s.preferredAgent : 'antigravity_gemini',
      preferredModel: String(s?.preferredModel || seatMeta.modelName).slice(0, 60),
      action: String(s?.action || '').slice(0, 220),
      expectedOutput: String(s?.expectedOutput || 'Verified output').slice(0, 120),
    }));
    if ((wf.kind === 'create_workflow' || !wf.targetWorkflowId) && steps.length > 0) {
      proposals.push({
        id: `council-wf-${seatMeta.seatId}-${Date.now().toString(36)}-${proposals.length}`,
        kind: 'create_workflow',
        title: wf.title.slice(0, 120),
        rationale: String(wf.rationale || 'Proposed by Meta Coach Council.').slice(0, 420),
        proposedBy: [seatMeta.seatId],
        workflowDraft: { id: `wf-${wf.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28)}`, title: wf.title.slice(0, 120), origin: 'council_designed', goal: String(wf.rationale || wf.title).slice(0, 320), whenToUse: 'Designed by PoolDeck Meta Coach Council.', targetProjectTypes: ['all'], steps, learnedNotes: wf.learnedNote ? [String(wf.learnedNote).slice(0, 360)] : [] },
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
        stepPatch: steps[0] ? { phase: steps[0].phase, preferredAgent: steps[0].preferredAgent, preferredModel: steps[0].preferredModel, action: steps[0].action, expectedOutput: steps[0].expectedOutput } : undefined,
      });
    }
  }
  for (const t of asArray(parsed.emergingToolsToAdopt).slice(0, 2)) {
    if (!t || typeof t.name !== 'string') continue;
    proposals.push({
      id: `council-tool-${seatMeta.seatId}-${Date.now().toString(36)}-${proposals.length}`,
      kind: 'adopt_tool',
      title: `Track & test "${t.name.slice(0, 80)}"`,
      rationale: String(t.suggestedWorkflowImpact || t.summary || 'Recommended by Meta Coach Council.').slice(0, 360),
      proposedBy: [seatMeta.seatId],
      toolEntry: {
        name: t.name.slice(0, 90),
        provider: ['google', 'openai', 'anthropic', 'ecosystem'].includes(t.provider) ? t.provider : 'ecosystem',
        category: ['model', 'cli_agent', 'creative', 'mcp_skill', 'workflow_pattern'].includes(t.category) ? t.category : 'model',
        summary: String(t.summary || '').slice(0, 300),
        suggestedWorkflowImpact: String(t.suggestedWorkflowImpact || '').slice(0, 340),
        sourceUrl: typeof t.sourceUrl === 'string' && /^https?:\/\//i.test(t.sourceUrl) ? t.sourceUrl : undefined,
      },
    });
  }
  return {
    take: {
      ...seatMeta, status: 'ok', durationMs, quotaSourceNote,
      headlineTake: String(parsed.headlineTake || 'Completed high-effort analysis.').slice(0, 800),
      blindSpotAlert: parsed.blindSpotAlert ? String(parsed.blindSpotAlert).slice(0, 480) : undefined,
      projectDecisionAdvice: Array.isArray(parsed.projectDecisionAdvice) ? parsed.projectDecisionAdvice.slice(0, 4).map((x) => String(x).slice(0, 360)) : undefined,
    },
    proposals,
  };
}

const SEAT_SPECS = {
  gemini_neon: {
    meta: { seatId: 'gemini_neon', provider: 'google', modelName: 'Gemini 4 Neon High', roleLabel: 'Ecosystem, Multimodal & Momentum Architect' },
    missing: 'Antigravity CLI (`agy`) not detected on PATH.',
    run: async (prompt) => ({ raw: await runAgyModel('gemini-4-neon-high', prompt), note: 'Google Antigravity (gemini-4-neon-high)' }),
  },
  codex_astra: {
    meta: { seatId: 'codex_astra', provider: 'openai', modelName: 'GPT-6.3-Astra (High)', roleLabel: 'Systems Rigor, Edge Cases & Verification Architect' },
    missing: 'OpenAI Codex CLI (`codex`) not detected on PATH.',
    run: async (prompt, web) => ({ raw: await runCodexAstra(prompt, web), note: 'OpenAI Codex CLI (gpt-6.3-astra)' }),
  },
  claude_opus: {
    meta: { seatId: 'claude_opus', provider: 'anthropic', modelName: 'Claude Opus 5.5 (High)', roleLabel: 'Product Clarity, Architecture & Decision Framing' },
    missing: 'Neither AGY 3P Claude nor Claude CLI is available.',
    run: async (prompt, _web, avail) => {
      const use3p = avail.seats.claude_opus.route.includes('Google 3P');
      return { raw: use3p ? await runAgyModel('claude-opus-5-5-high', prompt) : await runClaudeProFallback(prompt), note: use3p ? 'Google Antigravity 3P (claude-opus-5-5-high)' : 'Claude Pro/Max CLI fallback (claude -p)' };
    },
  },
};

/** Each seat spends real subscription quota, so every known seat runs at most once. */
function resolveSeats(requested) {
  const known = [...new Set(requested)].filter((id) => Object.hasOwn(SEAT_SPECS, id));
  return requested.length === 0 ? ['gemini_neon'] : known;
}

export async function runHighEffortCouncil({ focusTopic = '', includeWebResearch = false, seats = Object.keys(SEAT_SPECS), contextSummary = '' } = {}) {
  const availability = await inspectCouncilAvailability({ force: true });
  const results = await Promise.all(
    resolveSeats(seats).map(async (seatId) => {
      const spec = SEAT_SPECS[seatId];
      const startMs = Date.now();
      if (!availability.seats[seatId]?.available) return { take: { ...spec.meta, status: 'skipped', headlineTake: spec.missing }, proposals: [] };
      try {
        const prompt = buildSeatPrompt({ ...spec.meta, focusTopic, includeWebResearch, contextSummary });
        const { raw, note } = await spec.run(prompt, includeWebResearch, availability);
        return normalizeSeatOutput(spec.meta, raw, Date.now() - startMs, note);
      } catch (err) {
        return { take: { ...spec.meta, status: 'error', durationMs: Date.now() - startMs, headlineTake: `${spec.meta.modelName} seat failed during run.`, errorMessage: err instanceof Error ? err.message : String(err) }, proposals: [] };
      }
    })
  );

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
    consensusSummary: okCount > 0 ? `${okCount} high-effort model(s) completed review and generated ${proposalsOut.length} proposal(s).` : 'No council seats succeeded — check CLI sign-in or quota.',
    proposals: proposalsOut,
  };
  await recordCouncilSession(session);
  return session;
}
