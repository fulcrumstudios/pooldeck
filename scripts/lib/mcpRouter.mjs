import fs from 'node:fs';
import { getTierCapabilitySpec } from './sessionBrief.mjs';

const ROUTING_CONFIG = JSON.parse(fs.readFileSync(new URL('../../src/data/routingRules.json', import.meta.url), 'utf8'));
const JULES_SUNSET_ISO = '2026-12-31T23:59:59Z';
const DAY_MS = 24 * 3600 * 1000;

const POOL_ROWS = [
  ['antigravity', 'Antigravity (Gemini Models)', 'AGY Gemini', 'dual_percent', 'https://antigravity.google/', '%', 100],
  ['antigravity-partner', 'Antigravity (Claude & GPT)', 'AGY Claude/GPT', 'dual_percent', 'https://antigravity.google/', '%', 100],
  ['openai-codex', 'OpenAI Codex · GPT-6.3-Astra', 'Codex Astra', 'dual_percent', 'https://chatgpt.com/codex/settings/usage', '%', 100],
  ['claude-code', 'Claude Code · Anthropic Direct', 'Claude Code', 'dual_percent', 'https://claude.ai/settings/usage', '%', 100],
  ['gemini-app', 'Gemini App & Web', 'Gemini App', 'dual_percent', 'https://gemini.google.com/app', '%', 100],
  ['google-flow', 'Google Flow Credits', 'Google Flow', 'numeric_credits', 'https://labs.google/fx/tools/flow', 'credits', 25000],
  ['google-colab', 'Google Colab Compute Units', 'Colab GPU', 'numeric_credits', 'https://colab.research.google.com/', 'CU', 2000],
  ['jules', 'Jules Coding Agent', 'Jules', 'daily_tasks', 'https://jules.google.com/', 'tasks', 300],
  ['notebooklm', 'NotebookLM', 'NotebookLM', 'daily_requests', 'https://notebooklm.google.com/', 'overviews', 20],
  ['gemini-cli', 'Gemini CLI & Code Assist', 'Gemini CLI', 'daily_requests', 'https://github.com/google-gemini/gemini-cli', 'reqs', 2000],
  ['cloud-credits', 'Cloud / AI Studio Credits', 'Cloud Credits', 'cloud_vault', 'https://aistudio.google.com/', 'USD', 100],
  ['google-one-storage', 'Google One Storage', 'Google Storage', 'storage_gb', 'https://one.google.com/storage', 'GB', 30720],
];

const DEFAULT_POOL_META = Object.fromEntries(
  POOL_ROWS.map(([id, name, shortName, metering, officialUrl, unit, lim]) => [
    id,
    metering === 'dual_percent'
      ? { name, shortName, metering, officialUrl, unit, primaryRemainingPct: lim, weeklyRemainingPct: lim }
      : { name, shortName, metering, officialUrl, unit, used: 0, limit: lim },
  ])
);

function getTierDefaultLimits(state, poolId) {
  const tier = getTierCapabilitySpec(state?.selectedTier);
  if (!tier) return null;
  if (poolId === 'google-flow') return { limit: tier.flowMonthlyCredits };
  if (poolId === 'google-colab') return { limit: tier.colabDefaultCu };
  if (poolId === 'jules') return { limit: tier.julesDailyTasks };
  if (poolId === 'notebooklm') return { limit: tier.notebookLmAudioDailyApprox };
  if (poolId === 'gemini-cli') return { limit: tier.geminiCliDailyRequests };
  if (poolId === 'cloud-credits') return { limit: tier.cloudMonthlyCreditUsd };
  if (poolId === 'google-one-storage') return { limit: tier.storageGb };
  return null;
}

export function getMergedPool(state, poolId) {
  const base = DEFAULT_POOL_META[poolId];
  const stored = state?.pools?.[poolId];
  if (!base && !stored) return null;
  const tierPatch = getTierDefaultLimits(state, poolId);
  const ext = state?.externalSubscriptions;
  let defaultVisible = true;
  if (poolId === 'openai-codex') {
    defaultVisible = typeof ext?.codexEnabled === 'boolean' ? ext.codexEnabled : Boolean(stored?.visible === true || stored?.verifiedSource === 'codex_local_live');
  } else if (poolId === 'claude-code') {
    defaultVisible = typeof ext?.claudeEnabled === 'boolean' ? ext.claudeEnabled : Boolean(stored?.visible === true || stored?.verifiedSource === 'claude_local_activity');
  }
  return {
    id: poolId,
    ...(base || {}),
    ...(tierPatch || {}),
    ...(stored || {}),
    visible: poolId === 'openai-codex' || poolId === 'claude-code' ? defaultVisible : stored?.visible !== undefined ? stored.visible : defaultVisible,
  };
}

function daysUntilBillingDay(billingDay, now = new Date()) {
  const candidate = new Date(now.getFullYear(), now.getMonth(), Math.min(28, Math.max(1, billingDay || 15)));
  if (candidate.getTime() <= now.getTime()) candidate.setMonth(candidate.getMonth() + 1);
  return Math.max(0, Math.ceil((candidate.getTime() - now.getTime()) / DAY_MS));
}

export function scorePoolForMcp(pool, state, now = new Date(), preferZeroCost = false) {
  if (pool.id === 'jules' && now.getTime() > Date.parse(JULES_SUNSET_ISO)) {
    return { usable: false, availabilityBonus: -100, statusText: 'Jules wound down on Dec 31, 2026 (auto-rerouted)' };
  }
  const flag = state?.poolFlags?.[pool.id];
  if (flag?.depleted) return { usable: false, availabilityBonus: -100, statusText: `Flagged depleted (${flag.note || 'recent 402/429'})` };

  if (pool.metering === 'dual_percent') {
    const pct = pool.primaryRemainingPct ?? 100;
    const wk = pool.weeklyRemainingPct ?? 100;
    const eff = Math.min(pct, wk);
    return { usable: eff > 0, availabilityBonus: Math.round((pct * 0.45 + wk * 0.55) * 0.28) - (eff <= 20 ? 35 : 0), statusText: `${pct}% 5h · ${wk}% wk` };
  }

  if (pool.metering === 'cloud_vault') {
    const { activeBalanceUsd = 0, unclaimedUsd = 0, expiringSoonUsd = 0 } = state?.creditVault || {};
    const active = Number(activeBalanceUsd), unclaimed = Number(unclaimedUsd), expiring = Number(expiringSoonUsd);
    if (preferZeroCost && active <= 0) return { usable: false, availabilityBonus: -60, statusText: `$${active.toFixed(0)} active (zero-cost preferred)` };
    const has = active > 0 || unclaimed > 0;
    return { usable: has, availabilityBonus: has ? 14 + (expiring > 0 ? 18 : 0) : -40, statusText: `$${active.toFixed(0)} stacked`, extraHint: expiring > 0 ? `$${expiring.toFixed(0)} expiring <60d` : undefined };
  }

  const limit = Number(pool.limit || 0), used = Number(pool.used || 0);
  const left = Math.max(0, Math.round(limit - used));
  const remPct = limit > 0 ? Math.round((left / limit) * 100) : 0;
  const daysLeft = daysUntilBillingDay(state?.billingDayOfMonth, now);
  const urgency = pool.id === 'google-flow' && remPct >= 40 && daysLeft <= 12 ? 12 : 0;
  return {
    usable: left > 0,
    availabilityBonus: Math.round(remPct * 0.25) + urgency - (remPct <= 10 ? 35 : 0),
    statusText: `${left.toLocaleString()} / ${limit.toLocaleString()} ${pool.unit || 'units'} left`,
    extraHint: pool.id === 'google-flow' ? `resets in ${daysLeft}d` : pool.id === 'google-colab' ? '90d rollover · auto-shutdown' : undefined,
  };
}

export function routeTaskForMcp(rawQuery, state, options = {}) {
  const now = options.now || new Date();
  const preferZeroCost = Boolean(options.preferZeroCost);
  const q = String(rawQuery || '').trim().toLowerCase();
  if (q.length < 2) return null;

  let bestRule = null, bestHits = 0;
  for (const rule of ROUTING_CONFIG.rules) {
    let hits = 0;
    for (const kw of rule.keywords) if (q.includes(kw)) hits += kw.includes(' ') ? 2 : 1;
    if (hits > bestHits) { bestHits = hits; bestRule = rule; }
  }
  bestRule ||= ROUTING_CONFIG.rules.find((r) => r.id === 'coding_review') || ROUTING_CONFIG.rules[0];

  const ranked = [], skipped = [];
  for (const cand of bestRule.candidates) {
    const pool = getMergedPool(state, cand.poolId);
    if (!pool || pool.visible === false) continue;
    const avail = scorePoolForMcp(pool, state, now, preferZeroCost);
    if (!avail.usable) { skipped.push({ poolId: pool.id, poolName: pool.name, reason: avail.statusText }); continue; }
    ranked.push({
      poolId: pool.id,
      poolName: pool.name,
      shortName: pool.shortName,
      toolHint: cand.toolHint,
      liveStatus: avail.statusText,
      whyRecommended: cand.reasonPattern
        .replaceAll('{{status}}', avail.statusText)
        .replaceAll('{{extraComma}}', avail.extraHint ? `, ${avail.extraHint}` : '')
        .replaceAll('{{extraDot}}', avail.extraHint ? ` · ${avail.extraHint}` : ''),
      openUrl: pool.officialUrl,
      score: cand.basePriority + avail.availabilityBonus,
    });
  }
  ranked.sort((a, b) => b.score - a.score);
  if (!ranked.length) return null;
  const best = ranked[0];
  const executionPlaybook =
    best.poolId === 'google-flow'
      ? {
          mode: 'flow_first_enforced',
          openUrl: 'https://flow.google.com/',
          steps: [
            'Use the user\'s already-signed-in personal Chrome (`browser` subagent -> https://flow.google.com/, or Studio Chrome :9333 if signed in) to run Nano Banana 3 Studio / Veo 3.1 directly in Google Flow.',
            'Download generated assets locally and log credits spent via `pooldeck_log_usage({ poolId: "google-flow", delta, label })`.',
            'If browser execution is unavailable: DO NOT silently fall back to paid `gemini-api image`/`video` or older Nano Banana 2 (`image-generator`). Deliver a copy-paste Flow prompt pack or ask the user to explicitly approve paid API (`POOLDECK_ALLOW_PAID_MEDIA=1` with `-m gemini-nano-banana-3` only).',
          ],
          avoidWithoutUserApproval: [
            'image-generator subagent (hardcoded to older Nano Banana 2 — banned by default)',
            'gemini-nano-banana-2.1 / gemini-3.1-flash-image / gemini-3-pro-image / gemini-2.5-flash-image (legacy models — always use Nano Banana 3)',
            'gemini-api image / video (bills GEMINI_API_KEY / Cloud billing, not Google Flow)',
          ],
        }
      : undefined;

  return {
    taskLabel: bestRule.label,
    query: String(rawQuery || '').trim(),
    best,
    alternatives: ranked.slice(1, 3),
    skipped,
    ...(executionPlaybook ? { executionPlaybook } : {}),
  };
}

export function computeClaimRemindersForMcp(state, now = new Date()) {
  const reminders = [];
  const vault = state?.creditVault || {};
  const daysToBilling = daysUntilBillingDay(state?.billingDayOfMonth, now);
  const cloudFlag = state?.poolFlags?.['cloud-credits'];

  if (cloudFlag?.depleted && Number(vault.activeBalanceUsd || 0) > 0) {
    reminders.push({ severity: 'high', poolId: 'cloud-credits', title: '402 Prepay Gate Pausing Active Monthly Cloud Credits', detail: `$${Number(vault.activeBalanceUsd).toFixed(2)} promo credits eligible, but AI Studio Prepay hit <= $0 (${cloudFlag.note}). Add $5 Prepay buffer or use Postpay Vertex AI.`, actionUrl: 'https://aistudio.google.com/billing' });
  }
  const daysToJules = Math.ceil((Date.parse(JULES_SUNSET_ISO) - now.getTime()) / DAY_MS);
  if (daysToJules > 0 && daysToJules <= 30) {
    reminders.push({ severity: 'medium', poolId: 'jules', title: `Jules winds down Dec 31, 2026 (${daysToJules}d left)`, detail: 'Shift async PR & test workflows to Antigravity Partner or Gemini CLI.', actionUrl: 'https://jules.google.com/' });
  }
  if (Number(vault.unclaimedUsd || 0) > 0 || vault.currentMonthClaimed === false) {
    reminders.push({ severity: 'high', poolId: 'cloud-credits', title: 'Claim monthly AI Studio / Cloud credit grant', detail: Number(vault.unclaimedUsd || 0) > 0 ? `$${Number(vault.unclaimedUsd).toFixed(0)} in monthly Cloud/AI Studio credits marked unclaimed.` : 'Current month Cloud credit claim not confirmed.', actionUrl: 'https://aistudio.google.com/billing' });
  }
  if (Number(vault.expiringSoonUsd || 0) > 0) {
    reminders.push({ severity: 'medium', poolId: 'cloud-credits', title: 'Burn expiring FIFO Cloud credits', detail: `$${Number(vault.expiringSoonUsd).toFixed(0)} in stacked Cloud credits expires within 60 days.`, actionUrl: 'https://aistudio.google.com/' });
  }
  const flow = getMergedPool(state, 'google-flow');
  if (flow && Number(flow.limit || 0) > 0) {
    const left = Math.max(0, Number(flow.limit) - Number(flow.used || 0));
    const remPct = Math.round((left / Number(flow.limit)) * 100);
    if (remPct >= 50 && daysToBilling <= 14) {
      reminders.push({ severity: 'medium', poolId: 'google-flow', title: `Use ${left.toLocaleString()} expiring Google Flow credits`, detail: `${remPct}% of monthly Flow pool resets in ${daysToBilling}d (no rollover).`, actionUrl: 'https://labs.google/fx/tools/flow' });
    }
  }
  const colab = getMergedPool(state, 'google-colab');
  if (colab && Number(colab.limit || 0) > 0) {
    const left = Math.max(0, Number(colab.limit) - Number(colab.used || 0));
    const remPct = Math.round((left / Number(colab.limit)) * 100);
    if (remPct >= 85) {
      reminders.push({ severity: 'low', poolId: 'google-colab', title: `${left.toLocaleString()} Colab Compute Units sitting idle`, detail: `${remPct}% untouched (90d rollover). Offload 4K video, Whisper QA, or Blender 3D via colab-mcp.`, actionUrl: 'https://colab.research.google.com/' });
    }
  }
  return reminders;
}

const RECIPE_ROWS = [
  ['launch_video', 'Ship a 60s Product Launch Video ($0 Extra Spend)', [
    [1, 'Script & Shot List', 'gemini-app', 'Gemini App (1M Context)', 'antigravity', 'Antigravity · Gemini 4 Hydrogen', 'Draft a 60s voiceover script + 6 visual beats for {{project}}.'],
    [2, 'Cinematic B-Roll Clips', 'google-flow', 'Google Flow · Veo 3.1', 'notebooklm', 'NotebookLM Video Overview', 'Generate 1080p hero and feature clips for {{project}} on monthly Flow credits.'],
    [3, 'Voiceover & Background Music', 'cloud-credits', 'Gemini TTS + Lyria API', 'gemini-app', 'AI Studio Speech + Gemini Lyria ($0)', 'Synthesize narration & instrumental stem for {{project}}.'],
    [4, 'Final Edit, Auto-Blur & 4K Render', 'google-colab', 'Google Colab L4 GPU via colab-mcp', 'antigravity', 'Antigravity (Remotion / FFmpeg)', 'Offload 4K NVENC render, -14 LUFS loudness, auto-blur, and shorts for {{project}} to Colab L4.'],
  ]],
  ['feature_ship', 'Ship a Feature / Large Refactor (Zero 5h Walls)', [
    [1, 'Architecture & Spec', 'gemini-app', 'Gemini App (1M Context)', 'notebooklm', 'NotebookLM Grounded Docs', 'Map module boundaries, edge cases, and test strategy for {{project}}.'],
    [2, 'Multi-File Implementation', 'antigravity', 'Antigravity · Gemini 4 Neon / Hydrogen', 'antigravity-partner', 'Antigravity · Claude Sonnet 5.5', 'Implement core feature files and browser verification in {{project}}.'],
    [3, 'Independent Diff & Security Audit', 'antigravity-partner', 'Antigravity · Claude Opus / Sonnet 5.5', 'gemini-cli', 'Gemini CLI Code Assist', 'Audit edge cases and regressions on a separate partner quota.'],
    [4, 'Async Unit Tests & Polish PRs', 'jules', 'Jules Autonomous GitHub Agent', 'gemini-cli', 'Gemini CLI Daily Pool', 'Queue background test coverage and cleanup PRs on {{project}}.'],
  ]],
  ['game_assets', 'Game Art, UI Icons & Soundtrack Pack', [
    [1, 'Art Direction & Prompt Bible', 'gemini-app', 'Gemini App', 'antigravity', 'Antigravity', 'Lock consistent palette, lighting, and silhouette tokens for {{project}}.'],
    [2, 'Icons, Sprites & Key Art', 'google-flow', 'Google Flow · Nano Banana 3 & Whisk', 'cloud-credits', 'Gemini Image API', 'Batch-generate icons and sprite plates from monthly Flow credits.'],
    [3, 'Ambient Loop & Stingers', 'gemini-app', 'Gemini App · Lyria Music', 'cloud-credits', 'Cloud Audio API', 'Produce seamless loopable background stems for {{project}}.'],
    [4, 'Atlas Packing & Asset Wiring', 'antigravity', 'Antigravity', 'gemini-cli', 'Gemini CLI', 'Optimize WebP/PNG assets and wire loaders into {{project}}.'],
  ]],
  ['research_hub', 'Deep Research to Executive Brief & Audio Podcast', [
    [1, 'Recursive Web Discovery', 'gemini-app', 'Gemini App · Deep Research', 'antigravity', 'Antigravity Research', 'Run Deep Research across competitors, API docs, and benchmarks for {{project}}.'],
    [2, 'Grounded Synthesis & Podcast', 'notebooklm', 'NotebookLM Audio / Video Overview', 'gemini-app', 'Gemini App Summary', 'Ingest sources into NotebookLM and generate an Audio Overview.'],
    [3, 'Visual Diagrams & Slides', 'google-flow', 'Google Flow', 'gemini-app', 'Gemini App Nano Banana 3', 'Create clean presentation diagrams for {{project}}.'],
    [4, 'Docs & Action Tracking', 'gemini-cli', 'Gemini CLI', 'antigravity', 'Antigravity', 'Commit structured markdown briefs into {{project}}.'],
  ]],
  ['colab_gpu_offload', 'Cloud GPU Offload via colab-mcp (4K Video, Voice QA, 3D & OCR)', [
    [1, 'Connect Colab Runtime & Verify Auto-Shutdown', 'google-colab', 'colab-mcp (T4 / L4 / A100)', 'cloud-credits', 'Vertex AI / Gemini API', 'Open Colab MCP bridge for {{project}}, select T4/L4/A100, and verify auto-shutdown.'],
    [2, 'Run Heavy CUDA / Audio / 3D Pipeline', 'google-colab', 'Colab CUDA (Whisper, Demucs, NVENC, Blender)', 'cloud-credits', 'Gemini API Multimodal', 'Execute GPU pipeline for {{project}} (stage large inputs via Google Drive).'],
    [3, 'Pull Artifacts, Disconnect & Log CUs', 'google-colab', 'pooldeck_log_usage + local QC', 'antigravity', 'Antigravity local verification', 'Inspect outputs for {{project}}, disconnect runtime, and log exact CUs spent.'],
  ]],
  ['emergency_failover', 'Emergency 5-Hour Cap Survival Mode', [
    [1, 'Immediate Coding Continuation', 'antigravity-partner', 'Antigravity · Claude & GPT Pool', 'gemini-cli', 'Gemini CLI (Daily UTC)', 'Shift coding/review immediately off exhausted AGY Gemini 5h window.'],
    [2, 'Parallel Background PR Queue', 'jules', 'Jules GitHub Agent', 'gemini-cli', 'Gemini CLI', 'Hand off unit tests and scoped bugfixes asynchronously in {{project}}.'],
    [3, 'Docs & Planning Prep', 'notebooklm', 'NotebookLM', 'gemini-app', 'Gemini App', 'Prep architecture notes and research while the 5h window resets.'],
    [4, 'Visual / Asset Unblocking', 'google-flow', 'Google Flow', 'cloud-credits', 'Cloud API Credits', 'Knock out icons, banners, or demo clips on your independent Flow pool.'],
  ]],
];

const MCP_RECIPES = Object.fromEntries(
  RECIPE_ROWS.map(([id, title, steps]) => [
    id,
    { id, title, steps: steps.map(([step, phase, primaryPoolId, tool, fallbackPoolId, fallbackTool, action]) => ({ step, phase, primaryPoolId, tool, fallbackPoolId, fallbackTool, action })) },
  ])
);

export function resolveRecipeForMcp(recipeId, state, projectName = 'your project', now = new Date()) {
  const recipe = MCP_RECIPES[recipeId] || MCP_RECIPES.feature_ship;
  const cleanProject = String(projectName || 'your project').trim() || 'your project';
  return {
    id: recipe.id,
    title: recipe.title,
    projectName: cleanProject,
    availableRecipeIds: Object.keys(MCP_RECIPES),
    steps: recipe.steps.map((s) => {
      const pPool = getMergedPool(state, s.primaryPoolId);
      const pScore = pPool ? scorePoolForMcp(pPool, state, now) : { usable: false, statusText: 'Unavailable' };
      const hot = !pScore.usable || (pPool?.metering === 'dual_percent' && Math.min(pPool.primaryRemainingPct ?? 100, pPool.weeklyRemainingPct ?? 100) < 20);
      const action = s.action.replaceAll('{{project}}', cleanProject);
      if (!hot && pPool) {
        return { step: s.step, phase: s.phase, poolId: pPool.id, poolName: pPool.name, tool: s.tool, liveStatus: pScore.statusText, openUrl: pPool.officialUrl, reroutedFrom: null, action };
      }
      const fbPool = getMergedPool(state, s.fallbackPoolId);
      const fbScore = fbPool ? scorePoolForMcp(fbPool, state, now) : { statusText: 'Available' };
      return {
        step: s.step, phase: s.phase, poolId: fbPool?.id || s.fallbackPoolId, poolName: fbPool?.name || s.fallbackPoolId,
        tool: s.fallbackTool, liveStatus: fbScore.statusText, openUrl: fbPool?.officialUrl || 'https://gemini.google.com/',
        reroutedFrom: { poolId: s.primaryPoolId, poolName: pPool?.name || s.primaryPoolId, reason: pScore.statusText },
        action,
      };
    }),
  };
}

export const listRecipesMeta = () => Object.values(MCP_RECIPES).map((r) => ({ id: r.id, title: r.title, stepCount: r.steps.length }));
