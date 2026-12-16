#!/usr/bin/env node
/**
 * PoolDeck Local Bridge (`127.0.0.1:47321`).
 * Exposes cached live telemetry, batched `/sync`, sandboxed `/agy-chat`, project signals,
 * outcome ledger, Meta Coach, and High-Effort Multi-Lab Council with strict loopback CORS.
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { clearPoolFlags, getTelemetryStatePath, mergeTelemetryPatch, readTelemetryState } from './lib/telemetryStore.mjs';
import { collectMultiProviderTelemetry, tryFetchLiveAgyPools } from './providers/normalize.mjs';
import { scanAllowlistedLocalProjects } from './lib/projectScanner.mjs';
import {
  appendOutcomeEvent,
  applyPatchProposalToPolicy,
  readOutcomeEvents,
  readPlaybookPolicy,
  readPolicySnapshots,
  rollbackPlaybookPolicy,
  runMetaCoachAnalysis,
  writePlaybookPolicyBounded,
} from './lib/metaCoachCore.mjs';
import {
  inspectCouncilAvailability,
  readWorkflowsStore,
  rollbackWorkflowsStore,
  runHighEffortCouncil,
  writeWorkflowsStore,
} from './lib/metaCouncilRunner.mjs';
import {
  inspectSessionAwareness,
  installSessionAwareness,
  uninstallSessionAwareness,
} from './lib/sessionAwarenessInstaller.mjs';

const HOST = '127.0.0.1';
const PORT = Number(process.env.POOLDECK_BRIDGE_PORT || 47321);
const AGY_BIN = process.platform === 'win32' ? 'agy.exe' : 'agy';
const MAX_BODY_BYTES = 128 * 1024;
const MAX_PROMPT_CHARS = 24_000;
const ALLOWED_MODELS = new Set([
  'gemini-4-hydrogen-low', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-high',
  'gemini-4-neon-low', 'gemini-4-neon-medium', 'gemini-4-neon-high',
  'gemini-4-carbon-low', 'gemini-4-carbon-medium', 'gemini-4-carbon-high',
  'claude-sonnet-5-5-low', 'claude-sonnet-5-5-medium', 'claude-sonnet-5-5-high',
  'claude-opus-5-5-low', 'claude-opus-5-5-medium', 'claude-opus-5-5-high',
]);

let councilRunStartedAt = null;

const isAllowedOrigin = (origin) =>
  !origin ||
  origin === 'https://pooldeck.fulcrumstudios.dev' ||
  origin === 'https://helm.fulcrumstudios.dev' ||
  /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);

function writeJson(res, status, body, origin) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (origin && isAllowedOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }
  res.writeHead(status, headers);
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request payload too large (max 128 KB).'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON request body.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

async function runOfficialAgyChat({ prompt, systemInstruction, model, conversationId, jsonSchema }) {
  const cleanPrompt = typeof prompt === 'string' ? prompt.trim() : '';
  if (!cleanPrompt) throw Object.assign(new Error('Missing required `prompt` string.'), { status: 400 });
  const resolvedModel = typeof model === 'string' && ALLOWED_MODELS.has(model) ? model : 'gemini-4-hydrogen-medium';
  let combined = typeof systemInstruction === 'string' && systemInstruction.trim()
    ? `${systemInstruction.trim()}\n\n---\n\n### User Request\n${cleanPrompt}`
    : cleanPrompt;
  if (combined.length > MAX_PROMPT_CHARS) combined = `${combined.slice(0, MAX_PROMPT_CHARS)}\n\n[Context truncated]`;

  let tempSchemaPath = null;
  if (jsonSchema && typeof jsonSchema === 'object') {
    tempSchemaPath = path.join(os.tmpdir(), `pooldeck-schema-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.json`);
    await fs.writeFile(tempSchemaPath, JSON.stringify(jsonSchema), 'utf8');
  }
  const args = ['--print', combined, '--model', resolvedModel, '--output-format', 'json', '--disable-slash-commands', '--sandbox', '--print-timeout', '110s'];
  if (typeof conversationId === 'string' && /^[a-zA-Z0-9_-]{8,96}$/.test(conversationId.trim())) args.push('--conversation', conversationId.trim());
  if (tempSchemaPath) args.push('--json-schema', tempSchemaPath);

  try {
    const stdout = await new Promise((resolve, reject) => {
      execFile(AGY_BIN, args, { timeout: 120_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, cwd: os.tmpdir() }, (err, out, stderr) => {
        if (err) return reject(Object.assign(new Error(`Antigravity CLI failed: ${(stderr || out || err.message || '').trim().slice(0, 320)}`), { status: 502 }));
        resolve(out.trim());
      });
    });
    const parsed = JSON.parse(stdout);
    return { conversationId: parsed.conversation_id || null, response: typeof parsed.response === 'string' ? parsed.response : '', model: resolvedModel, totalTokens: parsed.usage?.total_tokens, durationSeconds: parsed.duration_seconds, status: parsed.status || 'SUCCESS' };
  } finally {
    if (tempSchemaPath) await fs.unlink(tempSchemaPath).catch(() => {});
  }
}

const ROUTES = {
  'GET /health': async () => ({
    ok: true,
    version: '5.0.0',
    service: 'pooldeck-agy-bridge',
    command: `${AGY_BIN} usage --json`,
    features: ['sync', 'agy-usage', 'agy-chat', 'pool-telemetry', 'multi-provider-usage', 'project-signals', 'prompt-outcomes', 'meta-review', 'meta-council', 'living-workflows', 'session-awareness'],
  }),
  'GET /sync': async ({ url }) => {
    const force = url.searchParams.get('force') === '1';
    const [multi, scanned] = await Promise.all([
      collectMultiProviderTelemetry({ refreshAgy: true, forceAgy: force, persist: true }),
      scanAllowlistedLocalProjects({ force }),
    ]);
    return {
      syncedAt: new Date().toISOString(),
      agyRawJson: multi.agyRawJson,
      multiProvider: multi,
      telemetry: multi.state,
      configuredCount: scanned.configuredCount,
      projects: scanned.projects,
    };
  },
  'GET /agy-usage': async ({ url }) => {
    const res = await tryFetchLiveAgyPools({ force: url.searchParams.get('force') === '1' });
    if (!res.live || !res.rawJson) throw Object.assign(new Error(res.note || 'Unable to query agy usage.'), { status: 502 });
    return res.rawJson;
  },
  'POST /agy-chat': async ({ body }) => runOfficialAgyChat(body),
  'GET /multi-provider-usage': async ({ url }) =>
    collectMultiProviderTelemetry({ refreshAgy: url.searchParams.get('refreshAgy') !== '0', forceAgy: url.searchParams.get('force') === '1', persist: true }),
  'GET /project-signals': async ({ url }) => {
    const res = await scanAllowlistedLocalProjects({ force: url.searchParams.get('force') === '1' });
    return { configuredCount: res.configuredCount, projects: res.projects };
  },
  'GET /pool-telemetry': async () => readTelemetryState(),
  'POST /pool-telemetry': async ({ body }) => ({ ok: true, state: await mergeTelemetryPatch(body) }),
  'POST /pool-telemetry/clear-flags': async ({ body }) => ({ ok: true, state: await clearPoolFlags(Array.isArray(body.poolIds) ? body.poolIds : []) }),
  'GET /session-awareness/status': async () => inspectSessionAwareness(),
  'POST /session-awareness/install': async ({ req, body }) => {
    if (!String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) {
      throw Object.assign(new Error('Content-Type must be application/json.'), { status: 415 });
    }
    return installSessionAwareness({
      clients: Array.isArray(body.clients) ? body.clients : undefined,
      selectedTier: typeof body.selectedTier === 'string' ? body.selectedTier : undefined,
      billingDayOfMonth: typeof body.billingDayOfMonth === 'number' ? body.billingDayOfMonth : undefined,
      externalSubscriptions: body.externalSubscriptions && typeof body.externalSubscriptions === 'object' ? body.externalSubscriptions : undefined,
    });
  },
  'POST /session-awareness/uninstall': async ({ req, body }) => {
    if (!String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) {
      throw Object.assign(new Error('Content-Type must be application/json.'), { status: 415 });
    }
    return uninstallSessionAwareness({ clients: Array.isArray(body.clients) ? body.clients : undefined });
  },
  'POST /prompt-outcomes': async ({ body }) => ({ ok: true, event: await appendOutcomeEvent(body) }),
  'GET /meta-review': async () => {
    const [events, policy, snapshots] = await Promise.all([readOutcomeEvents(), readPlaybookPolicy(), readPolicySnapshots()]);
    return { report: runMetaCoachAnalysis(events, policy), policy, snapshots };
  },
  'POST /meta-review/apply': async ({ body }) => {
    const nextPolicy = applyPatchProposalToPolicy(await readPlaybookPolicy(), body.proposal || body);
    return { ok: true, ...(await writePlaybookPolicyBounded(nextPolicy, body.proposal?.reason || 'Applied Meta Coach patch')) };
  },
  'POST /meta-review/rollback': async ({ body }) => ({ ok: true, ...(await rollbackPlaybookPolicy(body.version)) }),
  'GET /meta-council/status': async ({ url }) => inspectCouncilAvailability({ force: url.searchParams.get('force') === '1' }),
  'POST /meta-council/run': async ({ body }) => {
    if (councilRunStartedAt) throw Object.assign(new Error('A council deliberation is already running.'), { status: 409, extra: { runningSince: councilRunStartedAt } });
    councilRunStartedAt = new Date().toISOString();
    try {
      return await runHighEffortCouncil({
        focusTopic: typeof body.focusTopic === 'string' ? body.focusTopic.slice(0, 400) : '',
        includeWebResearch: Boolean(body.includeWebResearch),
        seats: Array.isArray(body.seats) ? body.seats : ['gemini_neon', 'codex_astra', 'claude_opus'],
        contextSummary: typeof body.contextSummary === 'string' ? body.contextSummary.slice(0, 14_000) : '',
      });
    } finally {
      councilRunStartedAt = null;
    }
  },
  'GET /workflows': async () => readWorkflowsStore(),
  'POST /workflows/sync': async ({ body }) => ({
    ok: true,
    store: await writeWorkflowsStore(
      { workflows: Array.isArray(body.workflows) ? body.workflows : undefined, toolRadar: Array.isArray(body.toolRadar) ? body.toolRadar : undefined },
      typeof body.summary === 'string' ? body.summary : 'Synced from PoolDeck UI'
    ),
  }),
  'POST /workflows/rollback': async () => rollbackWorkflowsStore(),
};

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && !isAllowedOrigin(origin)) return writeJson(res, 403, { error: 'Origin not allowed by PoolDeck local bridge.' }, '');
  if (req.method === 'OPTIONS') {
    const h = { 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Accept, Content-Type', 'Access-Control-Max-Age': '600' };
    if (origin) { h['Access-Control-Allow-Origin'] = origin; h['Vary'] = 'Origin'; }
    res.writeHead(204, h);
    return res.end();
  }
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const handler = ROUTES[`${req.method} ${url.pathname}`];
  if (!handler) return writeJson(res, 404, { error: 'Not found.' }, origin);

  try {
    const body = req.method === 'POST' ? await readJsonBody(req) : null;
    const out = await handler({ req, url, body });
    writeJson(res, 200, out, origin);
  } catch (err) {
    const status = typeof err?.status === 'number' ? err.status : req.method === 'POST' ? 400 : 500;
    writeJson(res, status, { error: err instanceof Error ? err.message : 'Bridge request failed.', ...(err?.extra || {}) }, origin);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`PoolDeck Local Bridge v5.0 listening on http://${HOST}:${PORT} (state: ${getTelemetryStatePath()})`);
});
