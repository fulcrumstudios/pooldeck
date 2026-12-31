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
import { getAccessDenial, httpError, readJsonBody, writeJson, writePreflight } from './lib/bridgeHttp.mjs';
import { clearPoolFlags, getTelemetryStatePath, mergeTelemetryPatch, readTelemetryState } from './lib/telemetryStore.mjs';
import { collectMultiProviderTelemetry, tryFetchLiveAgyPools } from './providers/normalize.mjs';
import { scanAllowlistedLocalProjects } from './lib/projectScanner.mjs';
import {
  appendOutcomeEvent,
  applyPatchProposal,
  readOutcomeEvents,
  readPlaybookPolicy,
  readPolicySnapshots,
  rollbackPlaybookPolicy,
  runMetaCoachAnalysis,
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
import { AGY_BIN, spawnStaticCli } from './lib/subprocess.mjs';

const HOST = '127.0.0.1';
const PORT = Number(process.env.POOLDECK_BRIDGE_PORT || 47321);
const MAX_PROMPT_CHARS = 24_000;
const ALLOWED_MODELS = new Set([
  'gemini-4-hydrogen-low', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-high',
  'gemini-4-neon-low', 'gemini-4-neon-medium', 'gemini-4-neon-high',
  'gemini-4-carbon-low', 'gemini-4-carbon-medium', 'gemini-4-carbon-high',
  'claude-sonnet-5-5-low', 'claude-sonnet-5-5-medium', 'claude-sonnet-5-5-high',
  'claude-opus-5-5-low', 'claude-opus-5-5-medium', 'claude-opus-5-5-high',
]);

let councilRunStartedAt = null;

async function runOfficialAgyChat({ prompt, systemInstruction, model, conversationId, jsonSchema }) {
  const cleanPrompt = typeof prompt === 'string' ? prompt.trim() : '';
  if (!cleanPrompt) throw httpError(400, 'Missing required `prompt` string.');
  const resolvedModel = typeof model === 'string' && ALLOWED_MODELS.has(model) ? model : 'gemini-4-hydrogen-medium';
  let combined = typeof systemInstruction === 'string' && systemInstruction.trim()
    ? `${systemInstruction.trim()}\n\n---\n\n### User Request\n${cleanPrompt}`
    : cleanPrompt;
  if (combined.length > MAX_PROMPT_CHARS) combined = `${combined.slice(0, MAX_PROMPT_CHARS)}\n\n[Context truncated]`;
  if (combined.startsWith('-')) combined = ` ${combined}`; // the CLI would read it as a flag

  let tempSchemaPath = null;
  if (jsonSchema && typeof jsonSchema === 'object') {
    tempSchemaPath = path.join(os.tmpdir(), `pooldeck-schema-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.json`);
    await fs.writeFile(tempSchemaPath, JSON.stringify(jsonSchema), 'utf8');
  }
  const args = ['--print', combined, '--model', resolvedModel, '--output-format', 'json', '--disable-slash-commands', '--sandbox', '--print-timeout', '110s'];
  if (typeof conversationId === 'string' && /^[a-zA-Z0-9_-]{8,96}$/.test(conversationId.trim())) args.push('--conversation', conversationId.trim());
  if (tempSchemaPath) args.push('--json-schema', tempSchemaPath);

  try {
    const parsed = JSON.parse(await spawnStaticCli(AGY_BIN, args, { timeoutMs: 120_000 }));
    return { conversationId: parsed.conversation_id || null, response: typeof parsed.response === 'string' ? parsed.response : '', model: resolvedModel, totalTokens: parsed.usage?.total_tokens, durationSeconds: parsed.duration_seconds, status: parsed.status || 'SUCCESS' };
  } catch (err) {
    throw httpError(502, `Antigravity CLI failed: ${err instanceof SyntaxError ? 'unreadable output' : err.message.slice(0, 320)}`);
  } finally {
    if (tempSchemaPath) await fs.unlink(tempSchemaPath).catch(() => {});
  }
}

function requireJsonContentType(req) {
  if (!String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) {
    throw httpError(415, 'Content-Type must be application/json.');
  }
}

const arrayOrUndefined = (value) => (Array.isArray(value) ? value : undefined);
const isForced = (url) => url.searchParams.get('force') === '1';

const ROUTES = {
  'GET /health': async () => ({
    ok: true,
    version: '5.1.0',
    service: 'pooldeck-agy-bridge',
    command: `${AGY_BIN} usage --json`,
    features: ['sync', 'agy-usage', 'agy-chat', 'pool-telemetry', 'multi-provider-usage', 'project-signals', 'prompt-outcomes', 'meta-review', 'meta-council', 'living-workflows', 'session-awareness'],
  }),
  'GET /sync': async ({ url }) => {
    const force = isForced(url);
    const [multi, scanned] = await Promise.all([
      collectMultiProviderTelemetry({ refreshAgy: true, forceAgy: force, forceLocal: force, persist: true }),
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
    const res = await tryFetchLiveAgyPools({ force: isForced(url) });
    if (!res.live || !res.rawJson) throw httpError(502, res.note || 'Unable to query agy usage.');
    // Persist fresh live Antigravity readings to ~/.pooldeck/live-state.json so pooldeck-mcp
    // sees free resets and clears stale depletion flags immediately too.
    if (res.poolsPatch && Object.keys(res.poolsPatch).length > 0 && !res.cached) {
      try {
        const nowMs = Date.now();
        const cur = await readTelemetryState();
        const clearedFlags = {};
        for (const [poolId, p] of Object.entries(res.poolsPatch)) {
          const flag = cur.poolFlags?.[poolId];
          if (
            flag?.depleted &&
            Math.min(p.primaryRemainingPct ?? 100, p.weeklyRemainingPct ?? 100) > 0 &&
            nowMs >= (Date.parse(flag.flaggedAt) || 0)
          ) {
            clearedFlags[poolId] = null;
          }
        }
        await mergeTelemetryPatch({
          pools: res.poolsPatch,
          ...(Object.keys(clearedFlags).length > 0 ? { poolFlags: clearedFlags } : {}),
        });
      } catch {
        // Non-fatal: still return raw official agy usage output to the web UI
      }
    }
    return res.rawJson;
  },
  'POST /agy-chat': async ({ body }) => runOfficialAgyChat(body),
  'GET /multi-provider-usage': async ({ url }) => {
    const force = isForced(url);
    return collectMultiProviderTelemetry({ refreshAgy: url.searchParams.get('refreshAgy') !== '0', forceAgy: force, forceLocal: force, persist: true });
  },
  'GET /project-signals': async ({ url }) => {
    const res = await scanAllowlistedLocalProjects({ force: isForced(url) });
    return { configuredCount: res.configuredCount, projects: res.projects };
  },
  'GET /pool-telemetry': async () => readTelemetryState(),
  'POST /pool-telemetry': async ({ body }) => ({ ok: true, state: await mergeTelemetryPatch(body) }),
  'POST /pool-telemetry/clear-flags': async ({ body }) => ({ ok: true, state: await clearPoolFlags(arrayOrUndefined(body.poolIds) ?? []) }),
  'GET /session-awareness/status': async () => inspectSessionAwareness(),
  'POST /session-awareness/install': async ({ req, body }) => {
    requireJsonContentType(req);
    return installSessionAwareness({
      clients: arrayOrUndefined(body.clients),
      selectedTier: typeof body.selectedTier === 'string' ? body.selectedTier : undefined,
      billingDayOfMonth: typeof body.billingDayOfMonth === 'number' ? body.billingDayOfMonth : undefined,
      externalSubscriptions: body.externalSubscriptions && typeof body.externalSubscriptions === 'object' ? body.externalSubscriptions : undefined,
    });
  },
  'POST /session-awareness/uninstall': async ({ req, body }) => {
    requireJsonContentType(req);
    return uninstallSessionAwareness({ clients: arrayOrUndefined(body.clients) });
  },
  'POST /prompt-outcomes': async ({ body }) => ({ ok: true, event: await appendOutcomeEvent(body) }),
  'GET /meta-review': async () => {
    const [events, policy, snapshots] = await Promise.all([readOutcomeEvents(), readPlaybookPolicy(), readPolicySnapshots()]);
    return { report: runMetaCoachAnalysis(events, policy), policy, snapshots };
  },
  'POST /meta-review/apply': async ({ body }) => ({ ok: true, ...(await applyPatchProposal(body.proposal || body)) }),
  'POST /meta-review/rollback': async ({ body }) => ({ ok: true, ...(await rollbackPlaybookPolicy(body.version)) }),
  'GET /meta-council/status': async ({ url }) => inspectCouncilAvailability({ force: isForced(url) }),
  'POST /meta-council/run': async ({ body }) => {
    if (councilRunStartedAt) throw httpError(409, 'A council deliberation is already running.', { runningSince: councilRunStartedAt });
    councilRunStartedAt = new Date().toISOString();
    try {
      return await runHighEffortCouncil({
        focusTopic: typeof body.focusTopic === 'string' ? body.focusTopic.slice(0, 400) : '',
        includeWebResearch: Boolean(body.includeWebResearch),
        seats: arrayOrUndefined(body.seats),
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
      { workflows: arrayOrUndefined(body.workflows), toolRadar: arrayOrUndefined(body.toolRadar) },
      typeof body.summary === 'string' ? body.summary : 'Synced from PoolDeck UI'
    ),
  }),
  'POST /workflows/rollback': async () => rollbackWorkflowsStore(),
};

function parseRequestUrl(rawUrl) {
  try {
    return new URL(rawUrl || '/', `http://${HOST}`);
  } catch {
    throw httpError(400, 'Invalid request URL.');
  }
}

const server = http.createServer(async (req, res) => {
  const { origin } = req.headers;
  try {
    const denial = getAccessDenial(req.headers);
    if (denial) throw httpError(403, denial);
    if (req.method === 'OPTIONS') return writePreflight(res, origin);
    const url = parseRequestUrl(req.url);
    const handler = ROUTES[`${req.method} ${url.pathname}`];
    if (!handler) throw httpError(404, 'Not found.');
    const body = req.method === 'POST' ? await readJsonBody(req) : null;
    writeJson(res, 200, await handler({ req, url, body }), origin);
  } catch (err) {
    const status = typeof err?.status === 'number' ? err.status : req.method === 'POST' ? 400 : 500;
    writeJson(res, status, { error: err instanceof Error ? err.message : 'Bridge request failed.', ...(err?.extra || {}) }, origin);
  }
});

server.on('error', (err) => {
  console.error(
    err.code === 'EADDRINUSE'
      ? `Port ${PORT} is already in use, so a PoolDeck bridge is probably running. Stop it first, or set POOLDECK_BRIDGE_PORT.`
      : `PoolDeck bridge could not start: ${err.message}`
  );
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  console.log(`PoolDeck Local Bridge v5.1 listening on http://${HOST}:${server.address().port} (state: ${getTelemetryStatePath()})`);
});
