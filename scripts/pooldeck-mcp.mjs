#!/usr/bin/env node
/**
 * PoolDeck Local MCP Server (`pooldeck-mcp`) — JSON-RPC 2.0 over stdio.
 * Exposes live multi-provider quotas, task routing, usage logging, recipes, project signals,
 * Next Moves, outcome recording, Meta Coach, and High-Effort Council brief/save tools.
 */
import readline from 'node:readline';
import { getTelemetryStatePath, isValidPoolId, mergeTelemetryPatch, readTelemetryState } from './lib/telemetryStore.mjs';
import { computeClaimRemindersForMcp, getMergedPool, listRecipesMeta, resolveRecipeForMcp, routeTaskForMcp, scorePoolForMcp } from './lib/mcpRouter.mjs';
import { collectMultiProviderTelemetry } from './providers/normalize.mjs';
import { scanAllowlistedLocalProjects } from './lib/projectScanner.mjs';
import { appendOutcomeEvent, readOutcomeEvents, readPlaybookPolicy, runMetaCoachAnalysis } from './lib/metaCoachCore.mjs';
import { inspectCouncilAvailability, readWorkflowsStore, writeWorkflowsStore } from './lib/metaCouncilRunner.mjs';
import { buildSessionBrief } from './lib/sessionBrief.mjs';

const SERVER_INFO = { name: 'pooldeck-mcp', version: '5.1.0' };
const PROTOCOL_VERSION = '2024-11-05';
const TRACKED_IDS = ['antigravity', 'antigravity-partner', 'openai-codex', 'claude-code', 'xai-grok', 'gemini-app', 'google-flow', 'google-colab', 'jules', 'notebooklm', 'gemini-cli', 'cloud-credits', 'google-one-storage'];

const tool = (name, description, properties = {}, required = []) => ({
  name,
  description,
  inputSchema: { type: 'object', ...(required.length ? { required } : {}), properties },
});

const TOOLS = [
  tool('pooldeck_status', 'Live Antigravity/Codex/Claude/Grok quotas merged with PoolDeck balances for Flow, Colab, Gemini App, Jules, NotebookLM, Cloud Credits, and Drive.', { refreshAgy: { type: 'boolean', description: 'Query live agy usage (default true).' } }),
  tool('pooldeck_route_task', 'Recommend the best open AI pool and fallback chain for a task, skipping depleted/hot pools.', { task: { type: 'string', description: 'Task description.' }, preferZeroCost: { type: 'boolean' } }, ['task']),
  tool('pooldeck_log_usage', 'Log consumption or flag a pool depleted (402/429) in ~/.pooldeck/live-state.json. Units: cloud-credits=USD (never image count), google-flow=credits, google-colab=CU.', { poolId: { type: 'string' }, label: { type: 'string' }, delta: { type: 'number' }, remainingPct: { type: 'number' }, used: { type: 'number' }, flagDepleted: { type: 'boolean' } }, ['poolId', 'label']),
  tool('pooldeck_workflow_recipe', 'Return a live-adapted multi-pool workflow recipe with automatic failover.', { recipeId: { type: 'string', enum: ['launch_video', 'feature_ship', 'game_assets', 'research_hub', 'colab_gpu_offload', 'emergency_failover'] }, projectName: { type: 'string' } }, ['recipeId']),
  tool('pooldeck_claim_reminders', 'Check unclaimed monthly Cloud grants, expiring FIFO credits, and unused Flow/Colab balances.'),
  tool('pooldeck_project_signals', 'Scan allowlisted local git repos read-only for sanitized engineering/creative signals.'),
  tool('pooldeck_next_moves', 'Rank top ready-to-run Predictive Prompt Cards assigned to the best surplus agent/pool.', { limit: { type: 'number' }, refreshAgy: { type: 'boolean' } }),
  tool('pooldeck_record_card_outcome', 'Append card feedback (copied/launched/completed/snoozed/dismissed) to ~/.pooldeck/prompt-outcomes.jsonl.', {
    cardId: { type: 'string' }, fingerprint: { type: 'string' }, projectId: { type: 'string' }, projectName: { type: 'string' },
    event: { type: 'string', enum: ['impression', 'copied', 'edited', 'launched', 'completed', 'snoozed', 'dismissed'] },
    reason: { type: 'string', enum: ['too_generic', 'wrong_agent', 'already_done', 'bad_timing', 'not_relevant'] },
    archetype: { type: 'string' }, targetAgent: { type: 'string' }, targetPoolId: { type: 'string' },
  }, ['cardId', 'fingerprint', 'projectId', 'event', 'archetype', 'targetAgent', 'targetPoolId']),
  tool('pooldeck_meta_review', 'Run offline Meta-Analysis Coach over prompt outcomes and return metrics + bounded policy patches.'),
  tool('pooldeck_council_brief', 'Return High-Effort Council CLI readiness, living workflows, tool radar, and project open decisions.'),
  tool('pooldeck_save_workflow_update', 'Persist updated living workflows or tool radar into ~/.pooldeck/workflows.json with rollback snapshot.', { summary: { type: 'string' }, workflows: { type: 'array' }, toolRadar: { type: 'array' } }),
];

const RESOURCES = [
  { uri: 'pooldeck://status', name: 'PoolDeck Live Subscription Telemetry', description: 'Secret-free JSON snapshot of live pool balances and flags.', mimeType: 'application/json' },
  { uri: 'pooldeck://recipes', name: 'PoolDeck Multi-Pool Workflow Recipes', description: 'Available multi-pool workflow recipes.', mimeType: 'application/json' },
  { uri: 'pooldeck://session-brief', name: 'PoolDeck Session Capability Brief', description: 'Compact summary of tools and quotas already included in this user\'s AI plan(s).', mimeType: 'text/plain' },
];

const okText = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const errText = (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] });

async function loadState(refreshAgy = true) {
  const m = await collectMultiProviderTelemetry({ refreshAgy, persist: true });
  return { state: m.state, agyStatus: m.agyStatus, codex: m.codex, claude: m.claude };
}

function buildStatusSummary(state, agyStatus) {
  const pools = {};
  for (const id of TRACKED_IDS) {
    const p = getMergedPool(state, id);
    if (!p || p.visible === false) continue;
    const flag = state.poolFlags?.[id];
    pools[id] = {
      name: p.name,
      metering: p.metering,
      ...(p.metering === 'dual_percent'
        ? { fiveHourRemainingPct: p.primaryRemainingPct ?? 100, weeklyRemainingPct: p.weeklyRemainingPct ?? 100, fiveHourResetAt: p.exactPrimaryResetAt ?? null, weeklyResetAt: p.exactWeeklyResetAt ?? null }
        : p.metering === 'cloud_vault'
          ? { activeBalanceUsd: state.creditVault?.activeBalanceUsd ?? 0, unclaimedUsd: state.creditVault?.unclaimedUsd ?? 0, expiringSoonUsd: state.creditVault?.expiringSoonUsd ?? 0 }
          : { used: p.used ?? 0, limit: p.limit ?? 0, remaining: Math.max(0, (p.limit ?? 0) - (p.used ?? 0)), unit: p.unit || 'units' }),
      verifiedSource: p.verifiedSource ?? null,
      lastVerifiedAt: p.lastVerifiedAt ?? null,
      flaggedDepleted: Boolean(flag?.depleted),
      flagNote: flag?.note || null,
    };
  }
  const brief = buildSessionBrief(state);
  return { selectedTier: state.selectedTier, tierConfigured: brief.tierConfigured, billingDayOfMonth: state.billingDayOfMonth, agyTelemetrySource: agyStatus, stateFile: getTelemetryStatePath(), stateUpdatedAt: state.updatedAt, sessionBrief: brief.text, pools, reminders: computeClaimRemindersForMcp(state) };
}

/** The quota values one log call changes, given the pool as it is stored right now. The store clamps and rounds them. */
function buildUsagePatch(pool, { remainingPct, delta, used }) {
  const isPercentPool = pool.metering === 'dual_percent';
  const patch = {};
  if (typeof remainingPct === 'number') {
    patch.primaryRemainingPct = remainingPct;
    if (pool.id === 'xai-grok') patch.weeklyRemainingPct = remainingPct;
  } else if (typeof delta === 'number' && isPercentPool) {
    const nextPrimary = (pool.primaryRemainingPct ?? 100) - delta;
    patch.primaryRemainingPct = nextPrimary;
    if (pool.id === 'xai-grok') patch.weeklyRemainingPct = (pool.weeklyRemainingPct ?? 100) - delta;
  }
  if (typeof used === 'number') patch.used = used;
  else if (typeof delta === 'number' && !isPercentPool) patch.used = Number(pool.used || 0) + delta;
  return patch;
}

function getLogWarning(poolId, label, delta) {
  if (!TRACKED_IDS.includes(poolId)) {
    return `Warning: \`${poolId}\` is not a PoolDeck pool, so no routing or balance uses this log. Known pools: ${TRACKED_IDS.join(', ')}.`;
  }
  const looksLikeAssetCount =
    poolId === 'cloud-credits' && Number.isInteger(delta) && delta >= 2 && /\b(plates?|images?|clips?|frames?|sprites?)\b/i.test(label) && !/(\$|usd\b)/i.test(label);
  return looksLikeAssetCount
    ? 'Warning: `cloud-credits` tracks USD spend, not asset counts. Double-check `delta` reflects estimated USD rather than number of images/plates.'
    : undefined;
}

/** Whether work may be routed to a pool: the user has it, it is not flagged, and enough weekly quota is left. */
function isPoolOpen(state, poolId, minWeeklyPct = 0) {
  const pool = getMergedPool(state, poolId);
  return pool.visible !== false && scorePoolForMcp(pool, state).usable && (pool.weeklyRemainingPct ?? 100) >= minWeeklyPct;
}

const HANDLERS = {
  async pooldeck_status(args) {
    const { state, agyStatus } = await loadState(args.refreshAgy !== false);
    return okText(buildStatusSummary(state, agyStatus));
  },
  async pooldeck_route_task(args) {
    const task = typeof args.task === 'string' ? args.task.trim() : '';
    if (!task) return errText('Missing required parameter `task`.');
    const { state } = await loadState(true);
    const decision = routeTaskForMcp(task, state, { preferZeroCost: Boolean(args.preferZeroCost) });
    return okText(decision || { error: 'No usable pool available for this task right now.', poolFlags: state.poolFlags });
  },
  async pooldeck_log_usage(args) {
    const poolId = typeof args.poolId === 'string' ? args.poolId.trim() : '';
    const label = typeof args.label === 'string' ? args.label.trim() : '';
    if (!poolId || !label) return errText('Both `poolId` and `label` are required.');
    if (!isValidPoolId(poolId)) return errText(`Invalid \`poolId\`. Known pools: ${TRACKED_IDS.join(', ')}.`);
    const timestamp = new Date().toISOString();
    const flag = args.flagDepleted ? { depleted: true, note: label, flaggedAt: timestamp, source: 'mcp_agent' } : null;
    const next = await mergeTelemetryPatch((current) => ({
      pools: { [poolId]: buildUsagePatch(getMergedPool(current, poolId) ?? {}, args) },
      poolFlags: typeof args.flagDepleted === 'boolean' ? { [poolId]: flag } : {},
      agentLogs: [{ id: `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, timestamp, poolId, label, delta: args.delta, source: 'mcp_agent' }],
    }));
    const warning = getLogWarning(poolId, label, args.delta);
    return okText({ ok: true, poolId, updatedPool: next.pools[poolId], activeFlag: next.poolFlags[poolId] || null, ...(warning ? { warning } : {}), stateFile: getTelemetryStatePath() });
  },
  async pooldeck_workflow_recipe(args) {
    const { state } = await loadState(true);
    return okText(resolveRecipeForMcp(typeof args.recipeId === 'string' ? args.recipeId.trim() : 'feature_ship', state, args.projectName));
  },
  async pooldeck_claim_reminders() {
    const state = await readTelemetryState();
    const reminders = computeClaimRemindersForMcp(state);
    return okText({ reminderCount: reminders.length, reminders });
  },
  async pooldeck_project_signals() {
    const s = await scanAllowlistedLocalProjects();
    return okText({ configuredCount: s.configuredCount, projectCount: s.projects.length, projects: s.projects });
  },
  async pooldeck_next_moves(args) {
    const limit = Math.max(1, Math.min(8, Number(args.limit) || 3));
    const [{ state, claude }, scanned, policy] = await Promise.all([loadState(Boolean(args.refreshAgy)), scanAllowlistedLocalProjects(), readPlaybookPolicy()]);
    const flow = getMergedPool(state, 'google-flow');
    const flowRem = Math.max(0, (flow.limit ?? 0) - (flow.used ?? 0));
    const codex = getMergedPool(state, 'openai-codex');
    const codexWk = codex.visible ? codex.weeklyRemainingPct : null;
    const grok = getMergedPool(state, 'xai-grok');
    const grokWk = grok.visible ? grok.weeklyRemainingPct : null;
    const agyPartnerWk = getMergedPool(state, 'antigravity-partner').weeklyRemainingPct ?? 100;
    const agyGeminiWk = getMergedPool(state, 'antigravity').weeklyRemainingPct ?? 100;
    const pickPartnerOrGemini = (minPartnerPct) =>
      isPoolOpen(state, 'antigravity-partner', minPartnerPct) ? ['antigravity_claude', 'antigravity-partner'] : ['antigravity_gemini', 'antigravity'];
    const pickReviewer = (minPartnerPct) =>
      isPoolOpen(state, 'openai-codex', 25)
        ? ['codex_astra', 'openai-codex']
        : isPoolOpen(state, 'xai-grok', 25)
          ? ['grok_build', 'xai-grok']
          : pickPartnerOrGemini(minPartnerPct);

    const moves = [];
    for (const proj of scanned.projects) {
      for (const sig of proj.signals) {
        const filesStr = (sig.files || []).join(', ') || proj.name;
        let archetype = 'scoped_cleanup', targetAgent = 'antigravity_gemini', targetPoolId = 'antigravity';
        let title = `Clean up recent work in ${proj.name}`;
        let prompt = `Inspect ${filesStr} and complete scoped cleanup with verification tests.`;
        if (sig.kind === 'visual_flow_opportunity' && flowRem >= 1000 && isPoolOpen(state, 'google-flow')) {
          archetype = 'flow_video_visuals'; targetAgent = 'google_flow'; targetPoolId = 'google-flow';
          title = `Create Flow showcase clips for ${proj.name}`;
          prompt = `Using Google Flow (${flowRem.toLocaleString()} credits left), create 2-3 Veo 3.1 clips and Nano Banana 3 hero frames highlighting recent UI updates in ${proj.name} (${(sig.files || []).slice(0, 3).join(', ')}).`;
        } else if (sig.kind === 'subsystem_concentration') {
          archetype = 'fresh_perspective_review'; [targetAgent, targetPoolId] = pickReviewer(25);
          title = `Fresh-perspective audit of ${proj.name}`;
          prompt = `Review concentrated changes in ${proj.name} (${filesStr}) for edge cases, coupling, and missing invariants; verify with tests.`;
        } else if (sig.kind === 'code_without_tests') {
          archetype = 'regression_tests'; [targetAgent, targetPoolId] = pickReviewer(35);
          title = `Add regression tests for ${proj.name}`;
          prompt = `Add targeted unit/integration tests covering recently modified files in ${proj.name}: ${filesStr}. Run tests and verify green.`;
        } else if (sig.kind === 'stale_wip_branch') {
          archetype = 'wip_branch_rescue'; [targetAgent, targetPoolId] = pickPartnerOrGemini(30);
          title = `Triage idle branch "${sig.branch}" in ${proj.name}`;
          prompt = `Inspect git diff between main and "${sig.branch}" (idle ${sig.daysSinceChange}d) in ${proj.name}; recommend merge, cherry-pick, or delete.`;
        } else if (sig.kind === 'interface_docs_drift') {
          archetype = 'docs_launch_polish';
          title = `Sync README & docs in ${proj.name}`;
          prompt = `Compare recent changes in ${filesStr} against README/docs in ${proj.name} and update concisely.`;
        }
        const weight = policy.archetypeWeights?.[archetype] ?? 1.0;
        const base = sig.confidence === 'high' ? 84 : sig.confidence === 'medium' ? 72 : 60;
        moves.push({ projectId: proj.projectId, projectName: proj.name, archetype, title, targetAgent, targetPoolId, evidence: sig.summary, files: sig.files || [], promptText: prompt, score: Math.round(base * weight) });
      }
    }
    moves.sort((a, b) => b.score - a.score);
    return okText({ policyVersion: policy.version, poolSurplus: { agyGeminiWk, agyPartnerWk, codexWk, grokWk, claudeObservedUsd7d: claude?.observedApiActivityUsd7d ?? 0, flowRemaining: flowRem, cloudActiveUsd: state.creditVault?.activeBalanceUsd ?? 0 }, totalCandidates: moves.length, nextMoves: moves.slice(0, limit) });
  },
  async pooldeck_record_card_outcome(args) { return okText({ ok: true, event: await appendOutcomeEvent(args) }); },
  async pooldeck_meta_review() {
    const [events, policy] = await Promise.all([readOutcomeEvents(), readPlaybookPolicy()]);
    return okText({ report: runMetaCoachAnalysis(events, policy), policy });
  },
  async pooldeck_council_brief() {
    const [availability, wfStore, scan] = await Promise.all([inspectCouncilAvailability(), readWorkflowsStore(), scanAllowlistedLocalProjects()]);
    return okText({
      availability, workflowsCount: wfStore.workflows.length, workflows: wfStore.workflows, toolRadar: wfStore.toolRadar,
      recentCouncilSessions: wfStore.councilSessions.slice(0, 2),
      projects: scan.projects.map((p) => ({ projectId: p.projectId, name: p.name, whereLeftOff: p.handoffBrief?.whereLeftOff ?? null, openDecisions: p.handoffBrief?.openDecisions ?? [] })),
    });
  },
  async pooldeck_save_workflow_update(args) {
    const saved = await writeWorkflowsStore({ workflows: Array.isArray(args?.workflows) ? args.workflows : undefined, toolRadar: Array.isArray(args?.toolRadar) ? args.toolRadar : undefined }, typeof args?.summary === 'string' ? args.summary : 'Updated via pooldeck-mcp');
    return okText({ ok: true, updatedAt: saved.updatedAt, workflowsCount: saved.workflows.length, toolRadarCount: saved.toolRadar.length, snapshotsCount: saved.snapshots.length });
  },
};

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);

async function handleRequest({ id, method, params }) {
  if (id == null) return;
  try {
    if (method === 'initialize') {
      const brief = buildSessionBrief(await readTelemetryState());
      return send({ jsonrpc: '2.0', id, result: { protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION, serverInfo: SERVER_INFO, instructions: brief.text, capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } } } });
    }
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    if (method === 'tools/call') {
      const fn = Object.hasOwn(HANDLERS, params?.name ?? '') ? HANDLERS[params.name] : null;
      return send({ jsonrpc: '2.0', id, result: fn ? await fn(params?.arguments || {}) : errText(`Unknown tool: ${params?.name}`) });
    }
    if (method === 'resources/list') return send({ jsonrpc: '2.0', id, result: { resources: RESOURCES } });
    if (method === 'resources/read') {
      const uri = params?.uri;
      if (uri === 'pooldeck://status') {
        const { state, agyStatus } = await loadState(false);
        return send({ jsonrpc: '2.0', id, result: { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(buildStatusSummary(state, agyStatus), null, 2) }] } });
      }
      if (uri === 'pooldeck://recipes') {
        return send({ jsonrpc: '2.0', id, result: { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify({ recipes: listRecipesMeta() }, null, 2) }] } });
      }
      if (uri === 'pooldeck://session-brief') {
        const brief = buildSessionBrief(await readTelemetryState());
        return send({ jsonrpc: '2.0', id, result: { contents: [{ uri, mimeType: 'text/plain', text: brief.text }] } });
      }
      return send({ jsonrpc: '2.0', id, error: { code: -32002, message: `Unknown resource URI: ${uri}` } });
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (err) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: err instanceof Error ? err.message : 'Internal PoolDeck MCP error' } });
  }
}

process.stdout.on('error', () => {}); // the client hung up; stdin closing ends this process once pending writes finish

readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return; // not a JSON-RPC message
  }
  if (message && typeof message === 'object') void handleRequest(message);
});
