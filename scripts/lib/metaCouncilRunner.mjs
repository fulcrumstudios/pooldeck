/**
 * High-Effort Multi-Lab Meta Coach Council Runner & Living Workflows Store for PoolDeck.
 * Runs strictly on demand (see `subprocess.mjs` for the CLI sandboxing) and stores workflows outside git in
 * `~/.pooldeck/workflows.json`.
 */
import os from 'node:os';
import path from 'node:path';
import { readJsonForUpdate, readJsonOrNull, withFileLock, writeFileAtomicUnlocked } from './atomicJson.mjs';
import { ageTelemetryState, isFlagActive } from './planState.mjs';
import { AGY_BIN, spawnStaticCli } from './subprocess.mjs';
import { readTelemetryState } from './telemetryStore.mjs';

const CODEX_BIN = process.platform === 'win32' ? 'codex.cmd' : 'codex';
const CLAUDE_BIN = process.platform === 'win32' ? 'claude.cmd' : 'claude';
const CLAUDE_PRO_FALLBACK_MODEL = 'opus';
const MAX_SNAPSHOTS = 10;
const AVAIL_TTL_MS = 60_000;
const MIN_COUNCIL_HEADROOM_PCT = 10;
const SKIPPED_CLI = { installed: false, version: null, skipped: true };
const VALID_AGENTS = new Set(['antigravity_gemini', 'antigravity_claude', 'claude_code', 'codex_astra', 'google_flow', 'google_colab', 'cloud_api', 'gemini_cli', 'notebooklm', 'gemini_app']);

const binVersionCache = new Map();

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

const recordCouncilSession = (session, filePath = getWorkflowsStorePath()) =>
  updateWorkflowsStore(filePath, (current) => ({ councilSessions: [session, ...current.councilSessions].slice(0, 5) }));

const trimPeriod = (text) => String(text || '').replace(/\.+$/, '');

async function checkBinVersion(bin, { force = false, spawnCli = spawnStaticCli } = {}) {
  const useCache = !force && spawnCli === spawnStaticCli;
  const cacheKey = `${bin}\0${process.env.PATH || ''}`;
  const cached = useCache ? binVersionCache.get(cacheKey) : null;
  if (cached && Date.now() - cached.at < AVAIL_TTL_MS) return cached.res;
  try {
    const out = await spawnCli(bin, ['--version'], { timeoutMs: 4500 });
    const res = { installed: true, version: out.split(/\r?\n/)[0].trim().slice(0, 60) };
    if (useCache) binVersionCache.set(cacheKey, { at: Date.now(), res });
    return res;
  } catch {
    const res = { installed: false, version: null };
    if (useCache) binVersionCache.set(cacheKey, { at: Date.now(), res });
    return res;
  }
}

export function evaluateCouncilPoolEligibility(poolId, state, now = new Date()) {
  const agedState = ageTelemetryState(state ?? {}, now);
  const ext = agedState.externalSubscriptions;
  const stored = agedState.pools?.[poolId];

  if (poolId === 'openai-codex') {
    const enabled = typeof ext?.codexEnabled === 'boolean'
      ? ext.codexEnabled
      : Boolean(stored?.visible === true || (stored?.visible !== false && stored?.verifiedSource === 'codex_local_live'));
    if (!enabled) {
      return { eligible: false, reason: 'OpenAI Codex subscription is disabled in PoolDeck.' };
    }
  } else if (poolId === 'claude-code') {
    const enabled = typeof ext?.claudeEnabled === 'boolean'
      ? ext.claudeEnabled
      : Boolean(stored?.visible === true || (stored?.visible !== false && stored?.verifiedSource === 'claude_local_activity'));
    if (!enabled) {
      return { eligible: false, reason: 'Claude Pro/Max subscription is disabled in PoolDeck.' };
    }
  }

  if (stored?.visible === false) {
    return { eligible: false, reason: `Pool "${poolId}" is hidden in PoolDeck.` };
  }

  const flag = agedState.poolFlags?.[poolId];
  if (isFlagActive(poolId, flag, stored, agedState, now)) {
    const note = flag?.note ? ` (${flag.note})` : '';
    return { eligible: false, reason: `Pool "${poolId}" is flagged depleted${note}.` };
  }

  const primaryPct = typeof stored?.primaryRemainingPct === 'number' ? stored.primaryRemainingPct : 100;
  const weeklyPct = typeof stored?.weeklyRemainingPct === 'number' ? stored.weeklyRemainingPct : 100;
  if (Math.min(primaryPct, weeklyPct) < MIN_COUNCIL_HEADROOM_PCT) {
    return {
      eligible: false,
      reason: `Pool "${poolId}" has low quota headroom (${primaryPct}% 5h · ${weeklyPct}% wk; minimum ${MIN_COUNCIL_HEADROOM_PCT}% required).`,
    };
  }

  return { eligible: true, reason: null, primaryPct, weeklyPct };
}

export async function inspectCouncilAvailability({
  force = false,
  state: providedState,
  now = new Date(),
  requestedSeats = null,
  spawnCli = spawnStaticCli,
} = {}) {
  const rawState = providedState ?? (await readTelemetryState());
  const state = ageTelemetryState(rawState, now);
  const wantSeat = (id) => !Array.isArray(requestedSeats) || requestedSeats.includes(id);

  const agyGeminiPool = evaluateCouncilPoolEligibility('antigravity', state, now);
  const agy3pPool = evaluateCouncilPoolEligibility('antigravity-partner', state, now);
  const codexPool = evaluateCouncilPoolEligibility('openai-codex', state, now);
  const claudeDirectPool = evaluateCouncilPoolEligibility('claude-code', state, now);

  const needAgy = (wantSeat('gemini_neon') && agyGeminiPool.eligible) || (wantSeat('claude_opus') && agy3pPool.eligible);
  const needCodex = wantSeat('codex_astra') && codexPool.eligible;

  const [agy, codex] = await Promise.all([
    needAgy ? checkBinVersion(AGY_BIN, { force, spawnCli }) : SKIPPED_CLI,
    needCodex ? checkBinVersion(CODEX_BIN, { force, spawnCli }) : SKIPPED_CLI,
  ]);

  const agy3pOpen = agy.installed && agy3pPool.eligible;
  const needClaude = wantSeat('claude_opus') && claudeDirectPool.eligible && (!agy3pOpen || !Array.isArray(requestedSeats));
  const claude = needClaude ? await checkBinVersion(CLAUDE_BIN, { force, spawnCli }) : SKIPPED_CLI;
  const claudeDirectOpen = claudeDirectPool.eligible && claude.installed;

  const geminiAvailable = agyGeminiPool.eligible && agy.installed;
  const geminiReason = !agyGeminiPool.eligible
    ? agyGeminiPool.reason
    : !agy.installed
      ? 'Antigravity CLI (`agy`) not detected on PATH.'
      : null;

  const codexAvailable = codexPool.eligible && codex.installed;
  const codexReason = !codexPool.eligible
    ? codexPool.reason
    : !codex.installed
      ? 'OpenAI Codex CLI (`codex`) not detected on PATH.'
      : null;

  const claudeAvailable = agy3pOpen || claudeDirectOpen;
  const claudeReason = claudeAvailable
    ? null
    : `Claude Opus seat unavailable: AGY 3P (${!agy3pPool.eligible ? trimPeriod(agy3pPool.reason) : 'Antigravity CLI (`agy`) not detected on PATH'}); direct fallback (${!claudeDirectPool.eligible ? trimPeriod(claudeDirectPool.reason) : 'Claude CLI (`claude`) not detected on PATH'}).`;

  return {
    checkedAt: now.toISOString(),
    clis: { agy, codex, claude },
    seats: {
      gemini_neon: {
        available: geminiAvailable,
        eligible: agyGeminiPool.eligible,
        reason: geminiReason,
        modelName: 'Gemini 4 Neon High',
        route: geminiAvailable ? 'agy --model gemini-4-neon-high' : 'unavailable',
      },
      codex_astra: {
        available: codexAvailable,
        eligible: codexPool.eligible,
        reason: codexReason,
        modelName: 'GPT-6.3-Astra (High)',
        route: codexAvailable ? 'codex exec -m gpt-6.3-astra' : 'unavailable',
      },
      claude_opus: {
        available: claudeAvailable,
        eligible: agy3pPool.eligible || claudeDirectPool.eligible,
        reason: claudeReason,
        modelName: agy3pOpen
          ? 'Claude Opus 5.5 (High)'
          : claudeDirectOpen
            ? `Claude Opus (${CLAUDE_PRO_FALLBACK_MODEL})`
            : 'Claude Opus 5.5 (High)',
        route: agy3pOpen
          ? 'agy --model claude-opus-5-5-high (Google 3P bucket)'
          : claudeDirectOpen
            ? `claude -p --model ${CLAUDE_PRO_FALLBACK_MODEL} (Claude Pro/Max fallback)`
            : 'unavailable',
        quotaSource: agy3pOpen ? 'antigravity-partner' : claudeDirectOpen ? 'claude-code' : 'unavailable',
      },
    },
  };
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

async function runAgyModel(model, prompt, timeoutMs = 110_000, spawnCli = spawnStaticCli) {
  const stdout = await spawnCli(AGY_BIN, ['--print', prompt, '--model', model, '--output-format', 'json', '--disable-slash-commands', '--sandbox', '--print-timeout', '100s'], { timeoutMs });
  try { const p = JSON.parse(stdout); return typeof p.response === 'string' ? p.response : stdout; } catch { return stdout; }
}

async function runCodexAstra(prompt, web, timeoutMs = 120_000, spawnCli = spawnStaticCli) {
  return spawnCli(CODEX_BIN, ['exec', '-m', 'gpt-6.3-astra', '-s', 'read-only', '-c', 'approval_policy="never"', '-c', `web_search="${web ? 'live' : 'disabled'}"`, '--ephemeral', '--skip-git-repo-check', '-'], { stdinText: prompt, timeoutMs });
}

function extractClaudeReturnedModel(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  if (typeof parsed.model === 'string' && parsed.model.trim()) return parsed.model.trim();
  if (parsed.modelUsage && typeof parsed.modelUsage === 'object' && !Array.isArray(parsed.modelUsage)) {
    const keys = Object.keys(parsed.modelUsage).filter((k) => typeof k === 'string' && k.trim());
    if (keys.length > 0) return keys[0].trim();
  }
  return null;
}

function formatClaudeDirectModelName(modelId) {
  return modelId ? `Claude (${modelId})` : `Claude Opus (${CLAUDE_PRO_FALLBACK_MODEL})`;
}

async function runClaudeProFallback(prompt, timeoutMs = 110_000, spawnCli = spawnStaticCli) {
  const stdout = await spawnCli(
    CLAUDE_BIN,
    ['-p', '--model', CLAUDE_PRO_FALLBACK_MODEL, '--output-format', 'json'],
    { stdinText: prompt, timeoutMs }
  );
  try {
    const p = JSON.parse(stdout);
    return {
      raw: typeof p.result === 'string' ? p.result : stdout,
      modelId: extractClaudeReturnedModel(p),
    };
  } catch {
    return { raw: stdout, modelId: null };
  }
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
    run: async (prompt, _web, _avail, spawnCli) => ({ raw: await runAgyModel('gemini-4-neon-high', prompt, 110_000, spawnCli), note: 'Google Antigravity (gemini-4-neon-high)' }),
  },
  codex_astra: {
    meta: { seatId: 'codex_astra', provider: 'openai', modelName: 'GPT-6.3-Astra (High)', roleLabel: 'Systems Rigor, Edge Cases & Verification Architect' },
    missing: 'OpenAI Codex CLI (`codex`) not detected on PATH.',
    run: async (prompt, web, _avail, spawnCli) => ({ raw: await runCodexAstra(prompt, web, 120_000, spawnCli), note: 'OpenAI Codex CLI (gpt-6.3-astra)' }),
  },
  claude_opus: {
    meta: { seatId: 'claude_opus', provider: 'anthropic', modelName: 'Claude Opus 5.5 (High)', roleLabel: 'Product Clarity, Architecture & Decision Framing' },
    missing: 'Neither AGY 3P Claude nor Claude CLI is available.',
    run: async (prompt, _web, avail, spawnCli) => {
      const use3p = avail.seats.claude_opus.route.includes('Google 3P');
      if (use3p) {
        return {
          raw: await runAgyModel('claude-opus-5-5-high', prompt, 110_000, spawnCli),
          note: 'Google Antigravity 3P (claude-opus-5-5-high)',
          modelName: 'Claude Opus 5.5 (High)',
        };
      }
      const res = await runClaudeProFallback(prompt, 110_000, spawnCli);
      const reportedModel = res.modelId || CLAUDE_PRO_FALLBACK_MODEL;
      return {
        raw: res.raw,
        note: `Claude Pro/Max CLI fallback (claude -p --model ${reportedModel})`,
        modelName: formatClaudeDirectModelName(res.modelId),
      };
    },
  },
};

/** Each seat spends real subscription quota, so every known seat runs at most once. */
function resolveSeats(requested) {
  if (!Array.isArray(requested)) return Object.keys(SEAT_SPECS);
  return [...new Set(requested)].filter((id) => Object.hasOwn(SEAT_SPECS, id));
}

export async function runHighEffortCouncil({
  focusTopic = '',
  includeWebResearch = false,
  seats = Object.keys(SEAT_SPECS),
  contextSummary = '',
  state,
  now = new Date(),
  spawnCli = spawnStaticCli,
  workflowsPath = getWorkflowsStorePath(),
} = {}) {
  const requestedSeats = resolveSeats(seats);
  const availability = await inspectCouncilAvailability({ force: true, state, now, requestedSeats, spawnCli });
  const results = await Promise.all(
    requestedSeats.map(async (seatId) => {
      const spec = SEAT_SPECS[seatId];
      const seatAvail = availability.seats[seatId];
      const startMs = Date.now();
      const effectiveMeta = seatAvail?.modelName ? { ...spec.meta, modelName: seatAvail.modelName } : spec.meta;
      if (!seatAvail?.available) {
        return {
          take: {
            ...effectiveMeta,
            status: 'skipped',
            quotaSourceNote: seatAvail?.eligible === false ? 'Skipped · ineligible pool' : 'Skipped · CLI unavailable',
            headlineTake: seatAvail?.reason || spec.missing,
          },
          proposals: [],
        };
      }
      try {
        const prompt = buildSeatPrompt({ ...effectiveMeta, focusTopic, includeWebResearch, contextSummary });
        const { raw, note, modelName } = await spec.run(prompt, includeWebResearch, availability, spawnCli);
        const resolvedMeta = modelName ? { ...effectiveMeta, modelName } : effectiveMeta;
        return normalizeSeatOutput(resolvedMeta, raw, Date.now() - startMs, note);
      } catch (err) {
        return {
          take: {
            ...effectiveMeta,
            status: 'error',
            durationMs: Date.now() - startMs,
            quotaSourceNote: seatAvail?.route && seatAvail.route !== 'unavailable' ? `Failed · ${seatAvail.route}` : undefined,
            headlineTake: `${effectiveMeta.modelName} seat failed during run.`,
            errorMessage: err instanceof Error ? err.message : String(err),
          },
          proposals: [],
        };
      }
    })
  );

  const seatsOut = results.map((r) => r.take);
  const proposalsOut = results.flatMap((r) => r.proposals).slice(0, 8);
  const okCount = seatsOut.filter((s) => s.status === 'ok').length;
  const skippedCount = seatsOut.filter((s) => s.status === 'skipped').length;
  const session = {
    id: `council-${Date.now()}`,
    ranAt: now.toISOString(),
    focusTopic: focusTopic || 'Cross-lab workflow optimization & emerging tool adoption',
    mode: 'live_bridge',
    includedWebResearch: Boolean(includeWebResearch),
    seats: seatsOut,
    consensusSummary: okCount > 0
      ? `${okCount} high-effort model(s) completed review${skippedCount > 0 ? ` (${skippedCount} skipped)` : ''} and generated ${proposalsOut.length} proposal(s).`
      : seatsOut.length === 0
        ? 'No council seats were selected.'
        : 'No eligible council seats ran — check subscription settings, pool quota, or CLI sign-in.',
    proposals: proposalsOut,
  };
  await recordCouncilSession(session, workflowsPath);
  return session;
}
