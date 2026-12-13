#!/usr/bin/env node
/**
 * PoolDeck Optional Local Antigravity Bridge
 *
 * Runs strictly on localhost (127.0.0.1:47321) and bridges PoolDeck to:
 *   - GET  /health         -> bridge readiness, version & supported features
 *   - GET  /agy-usage      -> runs `agy usage --json` (exact live 5h/weekly quotas)
 *   - POST /agy-chat       -> runs `agy --print --sandbox --disable-slash-commands --output-format json`
 *                             in os.tmpdir() so PoolDeck's AI Optimizer & Coach Chat can run on your
 *                             Antigravity subscription quota (zero API key, zero AI Studio credits).
 *   - GET  /pool-telemetry -> reads local secret-free ~/.pooldeck/live-state.json mirror
 *   - POST /pool-telemetry -> merges sanitized web/extension/MCP telemetry into live-state.json
 *                             (freshness-aware: stale browser echoes never overwrite live CLI readings)
 *   - POST /pool-telemetry/clear-flags -> { poolIds: [...] } clears depletion flags
 *   - POST /meta-council/run -> one in-flight council at a time (409 while a run is active)
 *
 * Zero dependencies. Never binds to LAN interfaces. No credentials stored.
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// Load shared telemetryStore when running from repo; fall back gracefully for single-file zero-clone runs
let telemetryMod = null;
try {
  telemetryMod = await import('./lib/telemetryStore.mjs');
} catch {
  const defaultPath = () =>
    process.env.POOLDECK_STATE_FILE?.trim() || path.join(os.homedir(), '.pooldeck', 'live-state.json');
  const scrub = (v, d = 0) => {
    if (d > 6 || v == null) return v;
    if (typeof v === 'string') return v.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]').slice(0, 2000);
    if (typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.slice(0, 80).map((x) => scrub(x, d + 1));
    const o = {};
    for (const [k, val] of Object.entries(v)) {
      if (/(api[_-]?key|token|secret|password|authorization|cookie|credential)/i.test(k)) continue;
      o[k] = scrub(val, d + 1);
    }
    return o;
  };
  telemetryMod = {
    getTelemetryStatePath: defaultPath,
    readTelemetryState: async () => {
      try {
        return JSON.parse(await fs.readFile(defaultPath(), 'utf8'));
      } catch {
        return { schemaVersion: 2, updatedAt: null, pools: {}, poolFlags: {}, agentLogs: [] };
      }
    },
    mergeTelemetryPatch: async (patch) => {
      const p = defaultPath();
      const cur = await telemetryMod.readTelemetryState();
      const poolFlags = { ...(cur.poolFlags || {}) };
      for (const [id, flag] of Object.entries((patch && patch.poolFlags) || {})) {
        if (flag === null || flag?.depleted === false) delete poolFlags[id];
        else poolFlags[id] = flag;
      }
      const next = scrub({
        ...cur,
        ...patch,
        pools: { ...(cur.pools || {}), ...((patch && patch.pools) || {}) },
        poolFlags,
        updatedAt: new Date().toISOString(),
      });
      await fs.mkdir(path.dirname(p), { recursive: true });
      const tmp = `${p}.${process.pid}.${randomUUID()}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(next, null, 2), 'utf8');
      await fs.rename(tmp, p);
      return next;
    },
    clearPoolFlags: (poolIds) =>
      telemetryMod.mergeTelemetryPatch({
        poolFlags: Object.fromEntries((Array.isArray(poolIds) ? poolIds : []).map((id) => [String(id), null])),
      }),
  };
}
const { getTelemetryStatePath, mergeTelemetryPatch, readTelemetryState, clearPoolFlags } = telemetryMod;

// Optional v3 modules (multi-provider telemetry, local project scanner & Meta Coach) — graceful fallback for zero-clone runs
let providersMod = null;
let scannerMod = null;
let metaMod = null;
let councilMod = null;
try {
  providersMod = await import('./providers/normalize.mjs');
} catch {
  providersMod = null;
}
try {
  scannerMod = await import('./lib/projectScanner.mjs');
} catch {
  scannerMod = null;
}
try {
  metaMod = await import('./lib/metaCoachCore.mjs');
} catch {
  metaMod = null;
}
try {
  councilMod = await import('./lib/metaCouncilRunner.mjs');
} catch {
  councilMod = null;
}

const HOST = '127.0.0.1';
const PORT = Number(process.env.POOLDECK_BRIDGE_PORT || 47321);
const AGY_BIN = process.platform === 'win32' ? 'agy.exe' : 'agy';
const MAX_BODY_BYTES = 128 * 1024;
const MAX_PROMPT_CHARS = 24_000;

// In-flight council guard: one high-effort deliberation at a time (prevents duplicate quota burn)
let councilRunStartedAt = null;

const ALLOWED_MODELS = new Set([
  'gemini-4-hydrogen-low',
  'gemini-4-hydrogen-medium',
  'gemini-4-hydrogen-high',
  'gemini-4-neon-low',
  'gemini-4-neon-medium',
  'gemini-4-neon-high',
  'gemini-4-carbon-low',
  'gemini-4-carbon-medium',
  'gemini-4-carbon-high',
  'claude-sonnet-5-5-low',
  'claude-sonnet-5-5-medium',
  'claude-sonnet-5-5-high',
  'claude-opus-5-5-low',
  'claude-opus-5-5-medium',
  'claude-opus-5-5-high',
]);

function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (origin === 'https://pooldeck.fulcrumstudios.dev') return true;
  if (origin === 'https://helm.fulcrumstudios.dev') return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  return false;
}

function writeJson(res, statusCode, body, origin) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  };
  if (origin && isAllowedOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }
  res.writeHead(statusCode, headers);
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request payload too large (max 128 KB).'));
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
        reject(new Error('Invalid JSON request body.'));
      }
    });
    req.on('error', reject);
  });
}

function runOfficialAgyUsage() {
  return new Promise((resolve, reject) => {
    execFile(
      AGY_BIN,
      ['usage', '--json'],
      { timeout: 12_000, windowsHide: true, maxBuffer: 1024 * 1024, cwd: os.tmpdir() },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr || err.message || '').trim();
          reject(
            new Error(
              `Failed to run \`${AGY_BIN} usage --json\`: ${detail || 'Make sure Antigravity CLI (agy) is installed and signed in.'}`
            )
          );
          return;
        }
        resolve(stdout.trim());
      }
    );
  });
}

async function runOfficialAgyChat({ prompt, systemInstruction, model, conversationId, jsonSchema }) {
  const cleanPrompt = typeof prompt === 'string' ? prompt.trim() : '';
  if (!cleanPrompt) {
    throw new Error('Missing required `prompt` string.');
  }

  const resolvedModel =
    typeof model === 'string' && ALLOWED_MODELS.has(model)
      ? model
      : 'gemini-4-hydrogen-medium';

  let combinedPrompt = cleanPrompt;
  if (typeof systemInstruction === 'string' && systemInstruction.trim()) {
    combinedPrompt = `${systemInstruction.trim()}\n\n---\n\n### User Request\n${cleanPrompt}`;
  }
  if (combinedPrompt.length > MAX_PROMPT_CHARS) {
    combinedPrompt = `${combinedPrompt.slice(0, MAX_PROMPT_CHARS)}\n\n[Context truncated to fit CLI limit]`;
  }

  let tempSchemaPath = null;
  if (jsonSchema && typeof jsonSchema === 'object') {
    tempSchemaPath = path.join(
      os.tmpdir(),
      `pooldeck-schema-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.json`
    );
    await fs.writeFile(tempSchemaPath, JSON.stringify(jsonSchema), 'utf8');
  }

  const args = [
    '--print',
    combinedPrompt,
    '--model',
    resolvedModel,
    '--output-format',
    'json',
    '--disable-slash-commands',
    '--sandbox',
    '--print-timeout',
    '110s',
  ];

  if (
    typeof conversationId === 'string' &&
    /^[a-zA-Z0-9_-]{8,96}$/.test(conversationId.trim())
  ) {
    args.push('--conversation', conversationId.trim());
  }

  if (tempSchemaPath) {
    args.push('--json-schema', tempSchemaPath);
  }

  try {
    const stdout = await new Promise((resolve, reject) => {
      execFile(
        AGY_BIN,
        args,
        { timeout: 120_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, cwd: os.tmpdir() },
        (err, out, stderr) => {
          if (err) {
            const detail = (stderr || out || err.message || '').trim().slice(0, 320);
            reject(new Error(`Antigravity CLI failed: ${detail}`));
            return;
          }
          resolve(out.trim());
        }
      );
    });

    const parsed = JSON.parse(stdout);
    return {
      conversationId: parsed.conversation_id || null,
      response: typeof parsed.response === 'string' ? parsed.response : '',
      model: resolvedModel,
      totalTokens: parsed.usage?.total_tokens,
      durationSeconds: parsed.duration_seconds,
      status: parsed.status || 'SUCCESS',
    };
  } finally {
    if (tempSchemaPath) {
      await fs.unlink(tempSchemaPath).catch(() => {});
    }
  }
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && !isAllowedOrigin(origin)) {
    writeJson(res, 403, { error: 'Origin not allowed by PoolDeck local bridge.' }, '');
    return;
  }

  if (req.method === 'OPTIONS') {
    const headers = {
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Accept, Content-Type',
      'Access-Control-Max-Age': '600',
    };
    if (origin) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Vary'] = 'Origin';
    }
    res.writeHead(204, headers);
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const pathname = parsedUrl.pathname;

  if (req.method === 'GET' && pathname === '/health') {
    writeJson(
      res,
      200,
      {
        ok: true,
        version: '4.0.0',
        service: 'pooldeck-agy-bridge',
        command: `${AGY_BIN} usage --json`,
        features: [
          'agy-usage',
          'agy-chat',
          'pool-telemetry',
          ...(providersMod ? ['multi-provider-usage'] : []),
          ...(scannerMod ? ['project-signals'] : []),
          ...(metaMod ? ['prompt-outcomes', 'meta-review'] : []),
          ...(councilMod ? ['meta-council', 'living-workflows'] : []),
        ],
      },
      origin
    );
    return;
  }

  if (req.method === 'GET' && pathname === '/multi-provider-usage') {
    if (!providersMod) {
      writeJson(res, 501, { error: 'Multi-provider adapters require full repo bridge (`npm run agy-bridge`).' }, origin);
      return;
    }
    try {
      const refreshAgy = parsedUrl.searchParams.get('refreshAgy') !== '0';
      const result = await providersMod.collectMultiProviderTelemetry({ refreshAgy, persist: true });
      writeJson(res, 200, result, origin);
    } catch (err) {
      writeJson(
        res,
        500,
        { error: err instanceof Error ? err.message : 'Unable to collect multi-provider telemetry.' },
        origin
      );
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/project-signals') {
    if (!scannerMod) {
      writeJson(res, 501, { error: 'Local project scanner requires full repo bridge (`npm run agy-bridge`).' }, origin);
      return;
    }
    try {
      const result = await scannerMod.scanAllowlistedLocalProjects();
      writeJson(
        res,
        200,
        {
          configuredCount: result.configuredCount,
          projects: result.projects,
        },
        origin
      );
    } catch (err) {
      writeJson(
        res,
        500,
        { error: err instanceof Error ? err.message : 'Unable to scan allowlisted projects.' },
        origin
      );
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/prompt-outcomes') {
    if (!metaMod) {
      writeJson(res, 501, { error: 'Outcome ledger requires full repo bridge.' }, origin);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const saved = await metaMod.appendOutcomeEvent(body);
      writeJson(res, 200, { ok: true, event: saved }, origin);
    } catch (err) {
      writeJson(
        res,
        400,
        { error: err instanceof Error ? err.message : 'Invalid outcome event.' },
        origin
      );
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/meta-review') {
    if (!metaMod) {
      writeJson(res, 501, { error: 'Meta coach requires full repo bridge.' }, origin);
      return;
    }
    try {
      const [events, policy, snapshots] = await Promise.all([
        metaMod.readOutcomeEvents(),
        metaMod.readPlaybookPolicy(),
        metaMod.readPolicySnapshots(),
      ]);
      const report = metaMod.runMetaCoachAnalysis(events, policy);
      writeJson(res, 200, { report, policy, snapshots }, origin);
    } catch (err) {
      writeJson(
        res,
        500,
        { error: err instanceof Error ? err.message : 'Unable to run meta review.' },
        origin
      );
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/meta-review/apply') {
    if (!metaMod) {
      writeJson(res, 501, { error: 'Meta coach requires full repo bridge.' }, origin);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const current = await metaMod.readPlaybookPolicy();
      const nextPolicy = metaMod.applyPatchProposalToPolicy(current, body.proposal || body);
      const saved = await metaMod.writePlaybookPolicyBounded(
        nextPolicy,
        body.proposal?.reason || 'Applied Meta Coach patch'
      );
      writeJson(res, 200, { ok: true, ...saved }, origin);
    } catch (err) {
      writeJson(
        res,
        400,
        { error: err instanceof Error ? err.message : 'Failed to apply policy patch.' },
        origin
      );
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/meta-review/rollback') {
    if (!metaMod) {
      writeJson(res, 501, { error: 'Meta coach requires full repo bridge.' }, origin);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const result = await metaMod.rollbackPlaybookPolicy(body.version);
      writeJson(res, 200, { ok: true, ...result }, origin);
    } catch (err) {
      writeJson(
        res,
        400,
        { error: err instanceof Error ? err.message : 'Rollback failed.' },
        origin
      );
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/meta-council/status') {
    if (!councilMod) {
      writeJson(res, 501, { error: 'High-Effort Council requires full repo bridge (`npm run agy-bridge`).' }, origin);
      return;
    }
    try {
      const status = await councilMod.inspectCouncilAvailability();
      writeJson(res, 200, status, origin);
    } catch (err) {
      writeJson(
        res,
        500,
        { error: err instanceof Error ? err.message : 'Unable to inspect council CLIs.' },
        origin
      );
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/meta-council/run') {
    if (!councilMod) {
      writeJson(res, 501, { error: 'High-Effort Council requires full repo bridge (`npm run agy-bridge`).' }, origin);
      return;
    }
    if (councilRunStartedAt) {
      writeJson(
        res,
        409,
        {
          error: 'A council deliberation is already running — wait for it to finish before starting another.',
          runningSince: councilRunStartedAt,
        },
        origin
      );
      return;
    }
    councilRunStartedAt = new Date().toISOString();
    try {
      const body = await readJsonBody(req);
      const session = await councilMod.runHighEffortCouncil({
        focusTopic: typeof body.focusTopic === 'string' ? body.focusTopic.slice(0, 400) : '',
        includeWebResearch: Boolean(body.includeWebResearch),
        seats: Array.isArray(body.seats) ? body.seats : ['gemini_neon', 'codex_astra', 'claude_opus'],
        contextSummary: typeof body.contextSummary === 'string' ? body.contextSummary.slice(0, 14_000) : '',
      });
      writeJson(res, 200, session, origin);
    } catch (err) {
      writeJson(
        res,
        500,
        { error: err instanceof Error ? err.message : 'High-effort council execution failed.' },
        origin
      );
    } finally {
      councilRunStartedAt = null;
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/workflows') {
    if (!councilMod) {
      writeJson(res, 501, { error: 'Living workflows store requires full repo bridge.' }, origin);
      return;
    }
    try {
      const store = await councilMod.readWorkflowsStore();
      writeJson(res, 200, store, origin);
    } catch (err) {
      writeJson(res, 500, { error: err instanceof Error ? err.message : 'Unable to read workflows.' }, origin);
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/workflows/sync') {
    if (!councilMod) {
      writeJson(res, 501, { error: 'Living workflows store requires full repo bridge.' }, origin);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const saved = await councilMod.writeWorkflowsStore(
        {
          workflows: Array.isArray(body.workflows) ? body.workflows : undefined,
          toolRadar: Array.isArray(body.toolRadar) ? body.toolRadar : undefined,
        },
        typeof body.summary === 'string' ? body.summary : 'Synced from PoolDeck UI'
      );
      writeJson(res, 200, { ok: true, store: saved }, origin);
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : 'Unable to save workflows.' }, origin);
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/workflows/rollback') {
    if (!councilMod) {
      writeJson(res, 501, { error: 'Living workflows store requires full repo bridge.' }, origin);
      return;
    }
    try {
      const result = await councilMod.rollbackWorkflowsStore();
      writeJson(res, 200, result, origin);
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : 'Workflow rollback failed.' }, origin);
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/pool-telemetry') {
    try {
      const state = await readTelemetryState();
      writeJson(res, 200, state, origin);
    } catch (err) {
      writeJson(
        res,
        500,
        { error: err instanceof Error ? err.message : 'Unable to read local telemetry state.' },
        origin
      );
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/pool-telemetry/clear-flags') {
    try {
      const body = await readJsonBody(req);
      const poolIds = Array.isArray(body.poolIds) ? body.poolIds : [];
      const merged = await clearPoolFlags(poolIds);
      writeJson(res, 200, { ok: true, state: merged }, origin);
    } catch (err) {
      writeJson(
        res,
        400,
        { error: err instanceof Error ? err.message : 'Failed to clear pool flags.' },
        origin
      );
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/pool-telemetry') {
    try {
      const body = await readJsonBody(req);
      const merged = await mergeTelemetryPatch(body);
      writeJson(res, 200, { ok: true, state: merged }, origin);
    } catch (err) {
      writeJson(
        res,
        400,
        { error: err instanceof Error ? err.message : 'Failed to save telemetry patch.' },
        origin
      );
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/agy-usage') {
    try {
      const jsonText = await runOfficialAgyUsage();
      JSON.parse(jsonText);
      writeJson(res, 200, jsonText, origin);
    } catch (err) {
      writeJson(
        res,
        502,
        { error: err instanceof Error ? err.message : 'Unable to query agy usage.' },
        origin
      );
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/agy-chat') {
    try {
      const body = await readJsonBody(req);
      const result = await runOfficialAgyChat(body);
      writeJson(res, 200, result, origin);
    } catch (err) {
      writeJson(
        res,
        502,
        { error: err instanceof Error ? err.message : 'Antigravity chat request failed.' },
        origin
      );
    }
    return;
  }

  writeJson(
    res,
    404,
    {
      error:
        'Not found. Use GET /health, GET /agy-usage, POST /agy-chat, GET /pool-telemetry, or POST /pool-telemetry.',
    },
    origin
  );
});

server.listen(PORT, HOST, () => {
  console.log(`\nPoolDeck Local Bridge v4.0 listening on http://${HOST}:${PORT}`);
  console.log(`  Usage Endpoint     : GET  http://${HOST}:${PORT}/agy-usage (\`${AGY_BIN} usage --json\`)`);
  console.log(`  Chat Endpoint      : POST http://${HOST}:${PORT}/agy-chat  (\`${AGY_BIN} --print --sandbox\`)`);
  console.log(`  Council Endpoint   : POST http://${HOST}:${PORT}/meta-council/run (Gemini 4 Neon + GPT-6.3-Astra + Claude Opus 5.5)`);
  console.log(`  Telemetry Mirror   : GET/POST http://${HOST}:${PORT}/pool-telemetry`);
  console.log(`  Local State File   : ${getTelemetryStatePath()} (secret-free)`);
  console.log('  Origins            : https://pooldeck.fulcrumstudios.dev, http://localhost:*');
  console.log('  Press Ctrl+C to stop.\n');
});
