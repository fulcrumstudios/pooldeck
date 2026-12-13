#!/usr/bin/env node
/**
 * PoolDeck Local MCP Server (`pooldeck-mcp`)
 *
 * Zero-dependency Model Context Protocol (JSON-RPC 2.0 over stdio) server that turns
 * PoolDeck into an active Google AI subscription routing brain for Antigravity,
 * Claude Code, Cursor, and Gemini CLI.
 *
 * Tools:
 *   - pooldeck_status          : Live Antigravity quotas + cached Flow/Jules/Cloud/Drive telemetry
 *   - pooldeck_route_task      : Rank the best open Google AI pool for a task (honors depletion flags)
 *   - pooldeck_log_usage       : Record usage delta or 402/429 depletion flag into ~/.pooldeck/live-state.json
 *   - pooldeck_workflow_recipe : Live-adapted multi-pool workflow blueprint with automatic failover
 *   - pooldeck_claim_reminders : Unclaimed monthly credits, expiring FIFO tranches, and expiring Flow credits
 *
 * Resources:
 *   - pooldeck://status
 *   - pooldeck://recipes
 */
import os from 'node:os';
import { execFile } from 'node:child_process';
import readline from 'node:readline';
import {
  getTelemetryStatePath,
  mergeTelemetryPatch,
  readTelemetryState,
} from './lib/telemetryStore.mjs';
import {
  computeClaimRemindersForMcp,
  getMergedPool,
  listRecipesMeta,
  resolveRecipeForMcp,
  routeTaskForMcp,
} from './lib/mcpRouter.mjs';
import { collectMultiProviderTelemetry } from './providers/normalize.mjs';
import { scanAllowlistedLocalProjects } from './lib/projectScanner.mjs';
import {
  appendOutcomeEvent,
  readOutcomeEvents,
  readPlaybookPolicy,
  runMetaCoachAnalysis,
} from './lib/metaCoachCore.mjs';
import {
  inspectCouncilAvailability,
  readWorkflowsStore,
  writeWorkflowsStore,
} from './lib/metaCouncilRunner.mjs';

const SERVER_INFO = {
  name: 'pooldeck-mcp',
  version: '4.0.0',
};
const PROTOCOL_VERSION = '2024-11-05';
const AGY_BIN = process.platform === 'win32' ? 'agy.exe' : 'agy';

const TOOLS = [
  {
    name: 'pooldeck_status',
    description:
      'Returns live Antigravity quotas (via official `agy usage --json` when installed) merged with cached PoolDeck balances for Google Flow, Google Colab Compute Units, Gemini App, Jules, NotebookLM, Cloud Credits, and Drive Storage.',
    inputSchema: {
      type: 'object',
      properties: {
        refreshAgy: {
          type: 'boolean',
          description: 'Query live `agy usage --json` before returning (default true).',
        },
      },
    },
  },
  {
    name: 'pooldeck_route_task',
    description:
      'Recommends the best currently-open Google AI pool (and fallback chain) for a task such as generating images/icons, video clips, TTS/music, unit test PRs, code reviews, or research — automatically routing around depleted or hot pools.',
    inputSchema: {
      type: 'object',
      required: ['task'],
      properties: {
        task: {
          type: 'string',
          description: 'Natural-language description of the task (e.g. "generate launch video clips", "run TTS voiceover", "write unit test PRs").',
        },
        preferZeroCost: {
          type: 'boolean',
          description: 'When true, avoid paid/empty Cloud API credits and favor open consumer pools (Flow, Gemini App, Jules).',
        },
      },
    },
  },
  {
    name: 'pooldeck_log_usage',
    description:
      'Logs consumption or flags a pool as temporarily depleted (e.g. 402 prepayment depleted or 429 rate-limited) in `~/.pooldeck/live-state.json` so PoolDeck and future agent turns route around it automatically.',
    inputSchema: {
      type: 'object',
      required: ['poolId', 'label'],
      properties: {
        poolId: {
          type: 'string',
          description: 'Target pool ID (e.g. "google-flow", "google-colab", "cloud-credits", "jules", "gemini-app", "antigravity", "antigravity-partner").',
        },
        label: {
          type: 'string',
          description: 'Short description of what happened (e.g. "Generated 1080p Veo clip" or "402 prepayment credits depleted").',
        },
        delta: {
          type: 'number',
          description: 'Amount consumed (credits, tasks, USD, or % points).',
        },
        remainingPct: {
          type: 'number',
          description: 'Explicit 5h remaining percentage (0..100) for dual-percent pools.',
        },
        used: {
          type: 'number',
          description: 'Explicit used count for numeric pools.',
        },
        flagDepleted: {
          type: 'boolean',
          description: 'Set true to mark this pool depleted (auto-routes around it), or false to clear an existing depletion flag.',
        },
      },
    },
  },
  {
    name: 'pooldeck_workflow_recipe',
    description:
      'Returns a live-adapted multi-pool workflow recipe with automatic pool failover around hot or depleted pools.',
    inputSchema: {
      type: 'object',
      required: ['recipeId'],
      properties: {
        recipeId: {
          type: 'string',
          enum: ['launch_video', 'feature_ship', 'game_assets', 'research_hub', 'colab_gpu_offload', 'emergency_failover'],
          description: 'Workflow recipe identifier.',
        },
        projectName: {
          type: 'string',
          description: 'Optional repository or project name to tailor the step actions.',
        },
      },
    },
  },
  {
    name: 'pooldeck_claim_reminders',
    description:
      'Checks for unclaimed monthly AI Studio / Google Cloud credit grants, expiring FIFO tranches (<60 days), and unused monthly Flow credits nearing reset.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'pooldeck_project_signals',
    description:
      'Scans allowlisted local git repositories (from ~/.pooldeck/projects-config.json) read-only and returns sanitized engineering/creative signals (code-without-tests, subsystem concentration, docs drift, Flow video/visual opportunities, stale WIP branches, TODO hotspots) with zero secrets or raw absolute paths.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'pooldeck_next_moves',
    description:
      'Combines live multi-provider usage pools (Google AI + OpenAI Codex + Anthropic Claude) with allowlisted local project signals and returns the top ranked, ready-to-run Predictive Prompt Cards assigned to the best surplus agent/pool.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'Number of top cards to return (default 3, max 8).',
        },
        refreshAgy: {
          type: 'boolean',
          description: 'Query live agy usage before ranking (default false for speed).',
        },
      },
    },
  },
  {
    name: 'pooldeck_record_card_outcome',
    description:
      'Appends a card feedback event (copied, launched, completed, snoozed, dismissed + reason) to ~/.pooldeck/prompt-outcomes.jsonl so the Meta-Analysis Coach improves future prompt selection.',
    inputSchema: {
      type: 'object',
      required: ['cardId', 'fingerprint', 'projectId', 'event', 'archetype', 'targetAgent', 'targetPoolId'],
      properties: {
        cardId: { type: 'string' },
        fingerprint: { type: 'string' },
        projectId: { type: 'string' },
        projectName: { type: 'string' },
        event: {
          type: 'string',
          enum: ['impression', 'copied', 'edited', 'launched', 'completed', 'snoozed', 'dismissed'],
        },
        reason: {
          type: 'string',
          enum: ['too_generic', 'wrong_agent', 'already_done', 'bad_timing', 'not_relevant'],
        },
        archetype: { type: 'string' },
        targetAgent: { type: 'string' },
        targetPoolId: { type: 'string' },
      },
    },
  },
  {
    name: 'pooldeck_meta_review',
    description:
      'Runs the offline Meta-Analysis Coach (`pooldeck-prompt-meta`) over ~/.pooldeck/prompt-outcomes.jsonl and returns north-star metrics (completed/week, copy->done rate, dismissal breakdown) plus bounded reviewable policy patch proposals.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'pooldeck_council_brief',
    description:
      'Returns PoolDeck High-Effort Multi-Lab Council readiness (installed CLIs: Gemini 4 Neon via agy, GPT-6.3-Astra via codex, Claude Opus 5.5 via agy 3P / claude), living workflows, emerging tool radar, and project open decisions.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'pooldeck_save_workflow_update',
    description:
      'Persists newly researched living workflows or emerging tools from the Meta Coach Council into ~/.pooldeck/workflows.json (automatically saving a rollback snapshot).',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Short changelog summary for the rollback snapshot.' },
        workflows: { type: 'array', description: 'Updated living workflow blueprints.' },
        toolRadar: { type: 'array', description: 'Updated emerging tool radar entries.' },
      },
    },
  },
];

const RESOURCES = [
  {
    uri: 'pooldeck://status',
    name: 'PoolDeck Live Subscription Telemetry',
    description: 'Secret-free JSON snapshot of live Google AI pool balances and active depletion flags.',
    mimeType: 'application/json',
  },
  {
    uri: 'pooldeck://recipes',
    name: 'PoolDeck Multi-Pool Workflow Recipes',
    description: 'Available multi-pool workflow recipe identifiers and step counts.',
    mimeType: 'application/json',
  },
];

function parseAgyUsageJsonLightweight(rawJson) {
  const parsed = JSON.parse(rawJson);
  const dataObj = parsed?.command?.data || parsed;
  const groups = Array.isArray(dataObj?.groups) ? dataObj.groups : [];
  const poolsPatch = {};

  for (const grp of groups) {
    const lowerName = String(grp?.name || '').toLowerCase();
    const buckets = Array.isArray(grp?.buckets) ? grp.buckets : [];
    const bucketIds = buckets.map((b) => String(b?.id || '').toLowerCase());
    const poolId =
      lowerName.includes('claude') ||
      lowerName.includes('gpt') ||
      lowerName.includes('partner') ||
      bucketIds.some((id) => id.startsWith('3p-'))
        ? 'antigravity-partner'
        : lowerName.includes('gemini') || bucketIds.some((id) => id.startsWith('gemini-'))
          ? 'antigravity'
          : null;
    if (!poolId) continue;

    let primaryRemainingPct = 100;
    let weeklyRemainingPct = 100;
    let exactPrimaryResetAt = null;
    let exactWeeklyResetAt = null;

    for (const b of buckets) {
      const frac = typeof b?.remaining_fraction === 'number' ? b.remaining_fraction : 1;
      const pct = Math.min(100, Math.max(0, Math.round(frac <= 1 ? frac * 100 : frac)));
      const win = String(b?.window || b?.name || b?.id || '').toLowerCase();
      const resetIso = typeof b?.reset_time === 'string' && !Number.isNaN(Date.parse(b.reset_time))
        ? new Date(b.reset_time).toISOString()
        : null;
      if (win.includes('week')) {
        weeklyRemainingPct = pct;
        exactWeeklyResetAt = resetIso;
      } else if (win.includes('5h') || win.includes('five')) {
        primaryRemainingPct = pct;
        exactPrimaryResetAt = resetIso;
      }
    }

    const nowIso = new Date().toISOString();
    poolsPatch[poolId] = {
      primaryRemainingPct,
      weeklyRemainingPct,
      exactPrimaryResetAt,
      exactWeeklyResetAt,
      verifiedSource: 'agy_cli_live',
      lastVerifiedAt: nowIso,
      lastUpdatedAt: nowIso,
    };
  }

  return poolsPatch;
}

function tryFetchLiveAgyPools() {
  if (process.env.POOLDECK_DISABLE_LIVE_AGY === '1') {
    return Promise.resolve({ live: false, poolsPatch: null, note: 'Disabled via POOLDECK_DISABLE_LIVE_AGY=1' });
  }
  return new Promise((resolve) => {
    execFile(
      AGY_BIN,
      ['usage', '--json'],
      { timeout: 8_000, windowsHide: true, maxBuffer: 512 * 1024, cwd: os.tmpdir() },
      (err, stdout) => {
        if (err || !stdout) {
          resolve({ live: false, poolsPatch: null, note: 'agy CLI unavailable; using cached state' });
          return;
        }
        try {
          const poolsPatch = parseAgyUsageJsonLightweight(stdout.trim());
          resolve({ live: Object.keys(poolsPatch).length > 0, poolsPatch, note: 'Live agy usage --json' });
        } catch {
          resolve({ live: false, poolsPatch: null, note: 'Could not parse agy output; using cached state' });
        }
      }
    );
  });
}

async function loadEffectiveState(refreshAgy = true) {
  const multi = await collectMultiProviderTelemetry({ refreshAgy, persist: true });
  return {
    state: multi.state,
    agyStatus: multi.agyStatus,
    codex: multi.codex,
    claude: multi.claude,
  };
}

function buildStatusSummary(state, agyStatus) {
  const trackedIds = [
    'antigravity',
    'antigravity-partner',
    'openai-codex',
    'claude-code',
    'gemini-app',
    'google-flow',
    'google-colab',
    'jules',
    'notebooklm',
    'gemini-cli',
    'cloud-credits',
    'google-one-storage',
  ];
  const pools = {};
  for (const id of trackedIds) {
    const p = getMergedPool(state, id);
    if (!p) continue;
    const flag = state.poolFlags?.[id];
    pools[id] = {
      name: p.name,
      metering: p.metering,
      ...(p.metering === 'dual_percent'
        ? {
            fiveHourRemainingPct: p.primaryRemainingPct ?? 100,
            weeklyRemainingPct: p.weeklyRemainingPct ?? 100,
            fiveHourResetAt: p.exactPrimaryResetAt ?? null,
            weeklyResetAt: p.exactWeeklyResetAt ?? null,
          }
        : p.metering === 'cloud_vault'
          ? {
              activeBalanceUsd: state.creditVault?.activeBalanceUsd ?? 0,
              unclaimedUsd: state.creditVault?.unclaimedUsd ?? 0,
              expiringSoonUsd: state.creditVault?.expiringSoonUsd ?? 0,
            }
          : {
              used: p.used ?? 0,
              limit: p.limit ?? 0,
              remaining: Math.max(0, (p.limit ?? 0) - (p.used ?? 0)),
              unit: p.unit || 'units',
            }),
      verifiedSource: p.verifiedSource ?? null,
      lastVerifiedAt: p.lastVerifiedAt ?? null,
      flaggedDepleted: Boolean(flag?.depleted),
      flagNote: flag?.note || null,
    };
  }

  return {
    selectedTier: state.selectedTier,
    billingDayOfMonth: state.billingDayOfMonth,
    agyTelemetrySource: agyStatus,
    stateFile: getTelemetryStatePath(),
    stateUpdatedAt: state.updatedAt,
    pools,
    reminders: computeClaimRemindersForMcp(state),
  };
}

async function handleToolCall(name, args = {}) {
  if (name === 'pooldeck_status') {
    const refreshAgy = args.refreshAgy !== false;
    const { state, agyStatus } = await loadEffectiveState(refreshAgy);
    const payload = buildStatusSummary(state, agyStatus);
    return {
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    };
  }

  if (name === 'pooldeck_route_task') {
    const task = typeof args.task === 'string' ? args.task.trim() : '';
    if (!task) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'Missing required parameter `task`.' }],
      };
    }
    const { state } = await loadEffectiveState(true);
    const decision = routeTaskForMcp(task, state, {
      preferZeroCost: Boolean(args.preferZeroCost),
    });
    if (!decision) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                error: 'No usable pool available for this task right now.',
                poolFlags: state.poolFlags,
              },
              null,
              2
            ),
          },
        ],
      };
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(decision, null, 2) }],
    };
  }

  if (name === 'pooldeck_log_usage') {
    const poolId = typeof args.poolId === 'string' ? args.poolId.trim() : '';
    const label = typeof args.label === 'string' ? args.label.trim() : '';
    if (!poolId || !label) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'Both `poolId` and `label` are required.' }],
      };
    }

    const current = await readTelemetryState();
    const existing = getMergedPool(current, poolId) || { id: poolId, metering: 'numeric_credits', used: 0, limit: 100 };
    const nowIso = new Date().toISOString();
    const poolPatch = { lastUpdatedAt: nowIso };

    if (typeof args.remainingPct === 'number') {
      poolPatch.primaryRemainingPct = Math.min(100, Math.max(0, Math.round(args.remainingPct)));
    } else if (typeof args.delta === 'number' && existing.metering === 'dual_percent') {
      poolPatch.primaryRemainingPct = Math.min(
        100,
        Math.max(0, Math.round((existing.primaryRemainingPct ?? 100) - args.delta))
      );
    }

    if (typeof args.used === 'number') {
      poolPatch.used = Math.max(0, args.used);
    } else if (typeof args.delta === 'number' && existing.metering !== 'dual_percent') {
      poolPatch.used = Math.max(0, Number(existing.used || 0) + args.delta);
    }

    const poolFlagsPatch = {};
    if (typeof args.flagDepleted === 'boolean') {
      poolFlagsPatch[poolId] = args.flagDepleted
        ? { depleted: true, note: label, flaggedAt: nowIso, source: 'mcp_agent' }
        : null;
    }

    const logEntry = {
      id: `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: nowIso,
      poolId,
      label,
      delta: typeof args.delta === 'number' ? args.delta : 0,
      source: 'mcp_agent',
    };

    const next = await mergeTelemetryPatch({
      pools: { [poolId]: poolPatch },
      poolFlags: poolFlagsPatch,
      agentLogs: [logEntry],
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              ok: true,
              poolId,
              updatedPool: next.pools[poolId],
              activeFlag: next.poolFlags[poolId] || null,
              stateFile: getTelemetryStatePath(),
            },
            null,
            2
          ),
        },
      ],
    };
  }

  if (name === 'pooldeck_workflow_recipe') {
    const recipeId = typeof args.recipeId === 'string' ? args.recipeId.trim() : 'feature_ship';
    const { state } = await loadEffectiveState(true);
    const resolved = resolveRecipeForMcp(recipeId, state, args.projectName);
    return {
      content: [{ type: 'text', text: JSON.stringify(resolved, null, 2) }],
    };
  }

  if (name === 'pooldeck_claim_reminders') {
    const { state } = await loadEffectiveState(false);
    const reminders = computeClaimRemindersForMcp(state);
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              reminderCount: reminders.length,
              reminders,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  if (name === 'pooldeck_project_signals') {
    const scanned = await scanAllowlistedLocalProjects();
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              configuredCount: scanned.configuredCount,
              projectCount: scanned.projects.length,
              projects: scanned.projects,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  if (name === 'pooldeck_next_moves') {
    const limit = Math.max(1, Math.min(8, Number(args.limit) || 3));
    const refreshAgy = Boolean(args.refreshAgy);
    const [{ state, codex, claude }, scanned, policy] = await Promise.all([
      loadEffectiveState(refreshAgy),
      scanAllowlistedLocalProjects(),
      readPlaybookPolicy(),
    ]);

    const flowRem = Math.max(
      0,
      (state.pools['google-flow']?.limit ?? 25000) - (state.pools['google-flow']?.used ?? 0)
    );
    const codexWk = codex?.available ? codex.weeklyRemainingPct : state.pools['openai-codex']?.weeklyRemainingPct ?? null;
    const agyPartnerWk = state.pools['antigravity-partner']?.weeklyRemainingPct ?? 100;
    const agyGeminiWk = state.pools['antigravity']?.weeklyRemainingPct ?? 100;

    const moves = [];
    for (const proj of scanned.projects) {
      for (const sig of proj.signals) {
        let archetype = 'scoped_cleanup';
        let targetAgent = 'antigravity_gemini';
        let targetPoolId = 'antigravity';
        let title = `Clean up recent work in ${proj.name}`;
        let prompt = `Inspect ${sig.files?.join(', ') || proj.name} and complete scoped cleanup with verification tests.`;

        if (sig.kind === 'visual_flow_opportunity' && flowRem >= 1000) {
          archetype = 'flow_video_visuals';
          targetAgent = 'google_flow';
          targetPoolId = 'google-flow';
          title = `Create a Flow Veo showcase / visual pack for ${proj.name}`;
          prompt = `Using Google Flow (${flowRem.toLocaleString()} credits left), generate 2–3 crisp Veo 3.1 showcase clips and Nano Banana 3 hero frames highlighting recent UI updates in ${proj.name} (${(sig.files || []).slice(0, 3).join(', ')}).`;
        } else if (sig.kind === 'subsystem_concentration') {
          archetype = 'fresh_perspective_review';
          targetAgent = codexWk !== null && codexWk >= 25 ? 'codex_astra' : agyPartnerWk >= 25 ? 'antigravity_claude' : 'antigravity_gemini';
          targetPoolId = targetAgent === 'codex_astra' ? 'openai-codex' : targetAgent === 'antigravity_claude' ? 'antigravity-partner' : 'antigravity';
          title = `Fresh-perspective audit of ${proj.name}'s busiest subsystem`;
          prompt = `Review the concentrated recent changes in ${proj.name} (${(sig.files || []).join(', ')}). Identify edge cases, hidden coupling, and missing invariants. Propose minimal surgical fixes and verify with existing tests.`;
        } else if (sig.kind === 'code_without_tests') {
          archetype = 'regression_tests';
          targetAgent = codexWk !== null && codexWk >= 25 ? 'codex_astra' : agyPartnerWk >= 35 ? 'antigravity_claude' : 'antigravity_gemini';
          targetPoolId = targetAgent === 'codex_astra' ? 'openai-codex' : targetAgent === 'antigravity_claude' ? 'antigravity-partner' : 'antigravity';
          title = `Add regression tests for recent changes in ${proj.name}`;
          prompt = `Add targeted unit/integration tests covering the recently modified production files in ${proj.name}: ${(sig.files || []).join(', ')}. Run the test suite and verify all assertions pass without altering behavior.`;
        } else if (sig.kind === 'stale_wip_branch') {
          archetype = 'wip_branch_rescue';
          targetAgent = agyPartnerWk >= 30 ? 'antigravity_claude' : 'antigravity_gemini';
          targetPoolId = targetAgent === 'antigravity_claude' ? 'antigravity-partner' : 'antigravity';
          title = `Triage & rescue idle branch "${sig.branch}" in ${proj.name}`;
          prompt = `Inspect git diff between main and branch "${sig.branch}" (idle ${sig.daysSinceChange}d) in ${proj.name}. Summarize what is still valuable, recommend merge/cherry-pick vs delete, and verify cleanly before modifying anything.`;
        } else if (sig.kind === 'interface_docs_drift') {
          archetype = 'docs_launch_polish';
          targetAgent = 'antigravity_gemini';
          targetPoolId = 'antigravity';
          title = `Sync README & docs with recent changes in ${proj.name}`;
          prompt = `Compare recent changes in ${(sig.files || []).join(', ')} against README.md/docs in ${proj.name}. Update outdated usage notes or feature summaries concisely without adding bloat.`;
        }

        const weight = policy.archetypeWeights?.[archetype] ?? 1.0;
        const baseScore = sig.confidence === 'high' ? 84 : sig.confidence === 'medium' ? 72 : 60;
        moves.push({
          projectId: proj.projectId,
          projectName: proj.name,
          archetype,
          title,
          targetAgent,
          targetPoolId,
          evidence: sig.summary,
          files: sig.files || [],
          promptText: prompt,
          score: Math.round(baseScore * weight),
        });
      }
    }

    moves.sort((a, b) => b.score - a.score);
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              policyVersion: policy.version,
              poolSurplus: {
                agyGeminiWk,
                agyPartnerWk,
                codexWk,
                claudeObservedUsd7d: claude?.observedApiActivityUsd7d ?? 0,
                flowRemaining: flowRem,
                cloudActiveUsd: state.creditVault?.activeBalanceUsd ?? 0,
              },
              totalCandidates: moves.length,
              nextMoves: moves.slice(0, limit),
            },
            null,
            2
          ),
        },
      ],
    };
  }

  if (name === 'pooldeck_record_card_outcome') {
    const saved = await appendOutcomeEvent(args);
    return {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, event: saved }, null, 2) }],
    };
  }

  if (name === 'pooldeck_meta_review') {
    const [events, policy] = await Promise.all([readOutcomeEvents(), readPlaybookPolicy()]);
    const report = runMetaCoachAnalysis(events, policy);
    return {
      content: [{ type: 'text', text: JSON.stringify({ report, policy }, null, 2) }],
    };
  }

  if (name === 'pooldeck_council_brief') {
    const [availability, wfStore, scan] = await Promise.all([
      inspectCouncilAvailability(),
      readWorkflowsStore(),
      scanAllowlistedLocalProjects(),
    ]);
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              availability,
              workflowsCount: wfStore.workflows.length,
              workflows: wfStore.workflows,
              toolRadar: wfStore.toolRadar,
              recentCouncilSessions: wfStore.councilSessions.slice(0, 2),
              projects: scan.projects.map((p) => ({
                projectId: p.projectId,
                name: p.name,
                whereLeftOff: p.handoffBrief?.whereLeftOff ?? null,
                openDecisions: p.handoffBrief?.openDecisions ?? [],
              })),
            },
            null,
            2
          ),
        },
      ],
    };
  }

  if (name === 'pooldeck_save_workflow_update') {
    const saved = await writeWorkflowsStore(
      {
        workflows: Array.isArray(args?.workflows) ? args.workflows : undefined,
        toolRadar: Array.isArray(args?.toolRadar) ? args.toolRadar : undefined,
      },
      typeof args?.summary === 'string' ? args.summary : 'Updated via pooldeck-mcp'
    );
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              ok: true,
              updatedAt: saved.updatedAt,
              workflowsCount: saved.workflows.length,
              toolRadarCount: saved.toolRadar.length,
              snapshotsCount: saved.snapshots.length,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  return {
    isError: true,
    content: [{ type: 'text', text: `Unknown tool: ${name}` }],
  };
}

function sendMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleRequest(req) {
  const { id, method, params } = req;

  // Notifications have no id and expect no response
  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === 'initialize') {
      sendMessage({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion:
            typeof params?.protocolVersion === 'string'
              ? params.protocolVersion
              : PROTOCOL_VERSION,
          serverInfo: SERVER_INFO,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
        },
      });
      return;
    }

    if (method === 'ping') {
      sendMessage({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      sendMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const result = await handleToolCall(params?.name, params?.arguments);
      sendMessage({ jsonrpc: '2.0', id, result });
      return;
    }

    if (method === 'resources/list') {
      sendMessage({ jsonrpc: '2.0', id, result: { resources: RESOURCES } });
      return;
    }

    if (method === 'resources/read') {
      const uri = params?.uri;
      if (uri === 'pooldeck://status') {
        const { state, agyStatus } = await loadEffectiveState(false);
        sendMessage({
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(buildStatusSummary(state, agyStatus), null, 2),
              },
            ],
          },
        });
        return;
      }
      if (uri === 'pooldeck://recipes') {
        sendMessage({
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify({ recipes: listRecipesMeta() }, null, 2),
              },
            ],
          },
        });
        return;
      }
      sendMessage({
        jsonrpc: '2.0',
        id,
        error: { code: -32002, message: `Unknown resource URI: ${uri}` },
      });
      return;
    }

    sendMessage({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    sendMessage({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: err instanceof Error ? err.message : 'Internal PoolDeck MCP error',
      },
    });
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }
  void handleRequest(req);
});
