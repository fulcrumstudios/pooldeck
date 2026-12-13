import fs from 'node:fs';

const RULES_PATH = new URL('../../src/data/routingRules.json', import.meta.url);
const ROUTING_CONFIG = JSON.parse(fs.readFileSync(RULES_PATH, 'utf8'));

const DEFAULT_POOL_META = {
  antigravity: {
    name: 'Antigravity (Gemini Models)',
    shortName: 'AGY Gemini',
    metering: 'dual_percent',
    officialUrl: 'https://antigravity.google/',
    unit: '%',
    primaryRemainingPct: 100,
    weeklyRemainingPct: 100,
  },
  'antigravity-partner': {
    name: 'Antigravity (Claude & GPT)',
    shortName: 'AGY Claude/GPT',
    metering: 'dual_percent',
    officialUrl: 'https://antigravity.google/',
    unit: '%',
    primaryRemainingPct: 100,
    weeklyRemainingPct: 100,
  },
  'gemini-app': {
    name: 'Gemini App & Web',
    shortName: 'Gemini App',
    metering: 'dual_percent',
    officialUrl: 'https://gemini.google.com/app',
    unit: '%',
    primaryRemainingPct: 100,
    weeklyRemainingPct: 100,
  },
  'google-flow': {
    name: 'Google Flow Credits',
    shortName: 'Google Flow',
    metering: 'numeric_credits',
    officialUrl: 'https://labs.google/fx/tools/flow',
    unit: 'credits',
    used: 0,
    limit: 25000,
  },
  'google-colab': {
    name: 'Google Colab Compute Units',
    shortName: 'Colab GPU',
    metering: 'numeric_credits',
    officialUrl: 'https://colab.research.google.com/',
    unit: 'CU',
    used: 0,
    limit: 2000,
  },
  jules: {
    name: 'Jules Coding Agent',
    shortName: 'Jules',
    metering: 'daily_tasks',
    officialUrl: 'https://jules.google.com/',
    unit: 'tasks',
    used: 0,
    limit: 300,
  },
  notebooklm: {
    name: 'NotebookLM',
    shortName: 'NotebookLM',
    metering: 'daily_requests',
    officialUrl: 'https://notebooklm.google.com/',
    unit: 'overviews',
    used: 0,
    limit: 20,
  },
  'gemini-cli': {
    name: 'Gemini CLI & Code Assist',
    shortName: 'Gemini CLI',
    metering: 'daily_requests',
    officialUrl: 'https://github.com/google-gemini/gemini-cli',
    unit: 'reqs',
    used: 0,
    limit: 2000,
  },
  'cloud-credits': {
    name: 'Cloud / AI Studio Credits',
    shortName: 'Cloud Credits',
    metering: 'cloud_vault',
    officialUrl: 'https://aistudio.google.com/',
    unit: 'USD',
    used: 0,
    limit: 100,
  },
  'google-one-storage': {
    name: 'Google One Storage',
    shortName: 'Google Storage',
    metering: 'storage_gb',
    officialUrl: 'https://one.google.com/storage',
    unit: 'GB',
    used: 0,
    limit: 30720,
  },
};

export function getMergedPool(state, poolId) {
  const base = DEFAULT_POOL_META[poolId];
  const stored = state?.pools?.[poolId];
  if (!base && !stored) return null;
  return {
    id: poolId,
    visible: true,
    ...(base || {}),
    ...(stored || {}),
  };
}

function interpolateReason(pattern, statusText, extraHint) {
  return pattern
    .replaceAll('{{status}}', statusText)
    .replaceAll('{{extraComma}}', extraHint ? `, ${extraHint}` : '')
    .replaceAll('{{extraDot}}', extraHint ? ` · ${extraHint}` : '');
}

function daysUntilBillingDay(billingDay, now = new Date()) {
  const targetDay = Math.min(28, Math.max(1, billingDay || 15));
  const candidate = new Date(now.getFullYear(), now.getMonth(), targetDay);
  if (candidate.getTime() <= now.getTime()) {
    candidate.setMonth(candidate.getMonth() + 1);
  }
  return Math.max(0, Math.ceil((candidate.getTime() - now.getTime()) / (24 * 3600 * 1000)));
}

const JULES_SUNSET_ISO = '2026-12-31T23:59:59Z';

export function scorePoolForMcp(pool, state, now = new Date(), preferZeroCost = false) {
  if (pool.id === 'jules' && now.getTime() > Date.parse(JULES_SUNSET_ISO)) {
    return {
      usable: false,
      availabilityBonus: -100,
      statusText: 'Jules wound down on Dec 31, 2026 (auto-rerouted)',
    };
  }
  const flag = state?.poolFlags?.[pool.id];
  const isFlaggedDepleted = Boolean(flag?.depleted);
  if (isFlaggedDepleted) {
    return {
      usable: false,
      availabilityBonus: -100,
      statusText: `Flagged depleted (${flag.note || 'recent 402/429'})`,
    };
  }

  if (pool.metering === 'dual_percent') {
    const pct = pool.primaryRemainingPct ?? 100;
    const wk = pool.weeklyRemainingPct ?? 100;
    const effective = Math.min(pct, wk);
    return {
      usable: effective > 0,
      availabilityBonus:
        Math.round((pct * 0.45 + wk * 0.55) * 0.28) - (effective <= 20 ? 35 : 0),
      statusText: `${pct}% 5h · ${wk}% wk`,
    };
  }

  if (pool.metering === 'cloud_vault') {
    const vault = state?.creditVault || {};
    const active = Number(vault.activeBalanceUsd || 0);
    const unclaimed = Number(vault.unclaimedUsd || 0);
    const expiring = Number(vault.expiringSoonUsd || 0);
    const hasCredits = active > 0 || unclaimed > 0;
    if (preferZeroCost && active <= 0) {
      return {
        usable: false,
        availabilityBonus: -60,
        statusText: `$${active.toFixed(0)} active (zero-cost preferred)`,
      };
    }
    return {
      usable: hasCredits,
      availabilityBonus: hasCredits ? 14 + (expiring > 0 ? 18 : 0) : -40,
      statusText: `$${active.toFixed(0)} stacked`,
      extraHint: expiring > 0 ? `$${expiring.toFixed(0)} expiring <60d` : undefined,
    };
  }

  const limit = Number(pool.limit || 0);
  const used = Number(pool.used || 0);
  const left = Math.max(0, Math.round(limit - used));
  const remPct = limit > 0 ? Math.round((left / limit) * 100) : 0;
  const daysLeft = daysUntilBillingDay(state?.billingDayOfMonth, now);
  const urgency = pool.id === 'google-flow' && remPct >= 40 && daysLeft <= 12 ? 12 : 0;

  return {
    usable: left > 0,
    availabilityBonus: Math.round(remPct * 0.25) + urgency - (remPct <= 10 ? 35 : 0),
    statusText: `${left.toLocaleString()} / ${limit.toLocaleString()} ${pool.unit || 'units'} left`,
    extraHint:
      pool.id === 'google-flow'
        ? `resets in ${daysLeft}d`
        : pool.id === 'google-colab'
          ? '90d rollover · auto-shutdown'
          : undefined,
  };
}

export function routeTaskForMcp(rawQuery, state, options = {}) {
  const now = options.now || new Date();
  const preferZeroCost = Boolean(options.preferZeroCost);
  const q = String(rawQuery || '').trim().toLowerCase();
  if (q.length < 2) return null;

  let bestRule = null;
  let bestHitCount = 0;
  for (const rule of ROUTING_CONFIG.rules) {
    let hits = 0;
    for (const kw of rule.keywords) {
      if (q.includes(kw)) {
        hits += kw.includes(' ') ? 2 : 1;
      }
    }
    if (hits > bestHitCount) {
      bestHitCount = hits;
      bestRule = rule;
    }
  }
  if (!bestRule) {
    // Fallback to coding_review for generic developer prompts
    bestRule = ROUTING_CONFIG.rules.find((r) => r.id === 'coding_review') || ROUTING_CONFIG.rules[0];
  }

  const ranked = [];
  const skipped = [];
  for (const cand of bestRule.candidates) {
    const pool = getMergedPool(state, cand.poolId);
    if (!pool || pool.visible === false) continue;
    const avail = scorePoolForMcp(pool, state, now, preferZeroCost);
    if (!avail.usable) {
      skipped.push({ poolId: pool.id, poolName: pool.name, reason: avail.statusText });
      continue;
    }
    ranked.push({
      poolId: pool.id,
      poolName: pool.name,
      shortName: pool.shortName,
      toolHint: cand.toolHint,
      liveStatus: avail.statusText,
      whyRecommended: interpolateReason(cand.reasonPattern, avail.statusText, avail.extraHint),
      openUrl: pool.officialUrl,
      score: cand.basePriority + avail.availabilityBonus,
    });
  }

  ranked.sort((a, b) => b.score - a.score);
  if (ranked.length === 0) return null;

  return {
    taskLabel: bestRule.label,
    query: String(rawQuery || '').trim(),
    best: ranked[0],
    alternatives: ranked.slice(1, 3),
    skipped,
  };
}

export function computeClaimRemindersForMcp(state, now = new Date()) {
  const reminders = [];
  const vault = state?.creditVault || {};
  const daysToBilling = daysUntilBillingDay(state?.billingDayOfMonth, now);

  // Prepay vs. Monthly Promo 402 diagnostic warning
  const cloudFlag = state?.poolFlags?.['cloud-credits'];
  if (cloudFlag?.depleted && Number(vault.activeBalanceUsd || 0) > 0) {
    reminders.push({
      severity: 'high',
      poolId: 'cloud-credits',
      title: '402 Prepay Gate Pausing Active Monthly Cloud Credits',
      detail: `You have $${Number(vault.activeBalanceUsd).toFixed(2)} in eligible monthly promo credits, but AI Studio Prepay hit <= $0 (${cloudFlag.note}). Add the $5 minimum Prepay buffer (promo credits burn first!) or call Gemini via Vertex AI on your Postpay GCP sub-account ($0).`,
      actionUrl: 'https://aistudio.google.com/billing',
    });
  }

  // Jules sunset radar
  const daysToJulesSunset = Math.ceil((Date.parse(JULES_SUNSET_ISO) - now.getTime()) / (24 * 3600 * 1000));
  if (daysToJulesSunset > 0 && daysToJulesSunset <= 30) {
    reminders.push({
      severity: 'medium',
      poolId: 'jules',
      title: `Jules winds down Dec 31, 2026 (${daysToJulesSunset}d left)`,
      detail: 'Jules is in read-only wind-down through Dec 31, 2026. Shift async PR & test workflows to Antigravity Partner or Gemini CLI.',
      actionUrl: 'https://jules.google.com/',
    });
  }

  if (Number(vault.unclaimedUsd || 0) > 0 || vault.currentMonthClaimed === false) {
    reminders.push({
      severity: 'high',
      poolId: 'cloud-credits',
      title: 'Claim monthly AI Studio / Cloud credit grant',
      detail:
        Number(vault.unclaimedUsd || 0) > 0
          ? `$${Number(vault.unclaimedUsd).toFixed(0)} in monthly Google Cloud / AI Studio credits is marked unclaimed.`
          : 'Current month Cloud credit claim has not been confirmed yet.',
      actionUrl: 'https://aistudio.google.com/apikey',
    });
  }

  if (Number(vault.expiringSoonUsd || 0) > 0) {
    reminders.push({
      severity: 'medium',
      poolId: 'cloud-credits',
      title: 'Burn expiring FIFO Cloud credits',
      detail: `$${Number(vault.expiringSoonUsd).toFixed(0)} in stacked Cloud credits expires within 60 days.`,
      actionUrl: 'https://aistudio.google.com/',
    });
  }

  const flow = getMergedPool(state, 'google-flow');
  if (flow && Number(flow.limit || 0) > 0) {
    const left = Math.max(0, Number(flow.limit) - Number(flow.used || 0));
    const remPct = Math.round((left / Number(flow.limit)) * 100);
    if (remPct >= 50 && daysToBilling <= 14) {
      reminders.push({
        severity: 'medium',
        poolId: 'google-flow',
        title: `Use ${left.toLocaleString()} expiring Google Flow credits`,
        detail: `${remPct}% of your monthly Flow pool resets in ${daysToBilling}d (does not roll over).`,
        actionUrl: 'https://labs.google/fx/tools/flow',
      });
    }
  }

  const colab = getMergedPool(state, 'google-colab');
  if (colab && Number(colab.limit || 0) > 0) {
    const left = Math.max(0, Number(colab.limit) - Number(colab.used || 0));
    const remPct = Math.round((left / Number(colab.limit)) * 100);
    if (remPct >= 85) {
      reminders.push({
        severity: 'low',
        poolId: 'google-colab',
        title: `${left.toLocaleString()} Colab Compute Units sitting idle`,
        detail: `${remPct}% of your Colab GPU pool is untouched (unused deposits expire after 90 days). Offload 4K video rendering, API-key auto-blur, Whisper voice QA, or Blender 3D via colab-mcp.`,
        actionUrl: 'https://colab.research.google.com/',
      });
    }
  }

  return reminders;
}

const MCP_RECIPES = {
  launch_video: {
    id: 'launch_video',
    title: 'Ship a 60s Product Launch Video ($0 Extra Spend)',
    steps: [
      {
        step: 1,
        phase: 'Script & Shot List',
        primaryPoolId: 'gemini-app',
        tool: 'Gemini App (1M Context)',
        fallbackPoolId: 'antigravity',
        fallbackTool: 'Antigravity · Gemini 4 Hydrogen',
        action: 'Draft a tight 60-second voiceover script + 6 concrete visual beats for {{project}}.',
      },
      {
        step: 2,
        phase: 'Cinematic B-Roll Clips',
        primaryPoolId: 'google-flow',
        tool: 'Google Flow · Veo 3.1',
        fallbackPoolId: 'notebooklm',
        fallbackTool: 'NotebookLM Video Overview',
        action: 'Generate 1080p hero and feature clips for {{project}} using monthly Flow credits.',
      },
      {
        step: 3,
        phase: 'Voiceover & Background Music',
        primaryPoolId: 'cloud-credits',
        tool: 'Gemini TTS + Lyria API',
        fallbackPoolId: 'gemini-app',
        fallbackTool: 'AI Studio Web Speech + Gemini App Lyria ($0)',
        action: 'Synthesize studio narration & 94 BPM instrumental stem for {{project}}.',
      },
      {
        step: 4,
        phase: 'Final Edit, Auto-Blur & 4K Render',
        primaryPoolId: 'google-colab',
        tool: 'Google Colab L4 GPU via colab-mcp (NVENC + easyocr + demucs)',
        fallbackPoolId: 'antigravity',
        fallbackTool: 'Antigravity (Remotion / FFmpeg local)',
        action: 'Offload 4K/1080p NVENC render, -14 LUFS loudness mastering, API-key auto-blurring, and 3 vertical shorts for {{project}} to Colab L4 (~10c).',
      },
    ],
  },
  feature_ship: {
    id: 'feature_ship',
    title: 'Ship a Feature / Large Refactor (Zero 5h Walls)',
    steps: [
      {
        step: 1,
        phase: 'Architecture & Spec',
        primaryPoolId: 'gemini-app',
        tool: 'Gemini App (1M Context)',
        fallbackPoolId: 'notebooklm',
        fallbackTool: 'NotebookLM Grounded Docs',
        action: 'Map module boundaries, edge cases, and test strategy for {{project}}.',
      },
      {
        step: 2,
        phase: 'Multi-File Implementation',
        primaryPoolId: 'antigravity',
        tool: 'Antigravity · Gemini 4 Neon / Hydrogen',
        fallbackPoolId: 'antigravity-partner',
        fallbackTool: 'Antigravity · Claude Sonnet 5.5',
        action: 'Implement core feature files and live browser verification in {{project}}.',
      },
      {
        step: 3,
        phase: 'Independent Diff & Security Audit',
        primaryPoolId: 'antigravity-partner',
        tool: 'Antigravity · Claude Opus / Sonnet 5.5',
        fallbackPoolId: 'gemini-cli',
        fallbackTool: 'Gemini CLI Code Assist',
        action: 'Audit edge cases and regressions on a completely separate partner quota.',
      },
      {
        step: 4,
        phase: 'Async Unit Tests & Polish PRs',
        primaryPoolId: 'jules',
        tool: 'Jules Autonomous GitHub Agent',
        fallbackPoolId: 'gemini-cli',
        fallbackTool: 'Gemini CLI Daily Pool',
        action: 'Queue background test coverage and cleanup PRs on {{project}}.',
      },
    ],
  },
  game_assets: {
    id: 'game_assets',
    title: 'Game Art, UI Icons & Soundtrack Pack',
    steps: [
      {
        step: 1,
        phase: 'Art Direction & Prompt Bible',
        primaryPoolId: 'gemini-app',
        tool: 'Gemini App',
        fallbackPoolId: 'antigravity',
        fallbackTool: 'Antigravity',
        action: 'Lock consistent palette, lighting, and silhouette tokens for {{project}}.',
      },
      {
        step: 2,
        phase: 'Icons, Sprites & Key Art',
        primaryPoolId: 'google-flow',
        tool: 'Google Flow · Nano Banana 3 & Whisk',
        fallbackPoolId: 'cloud-credits',
        fallbackTool: 'Gemini Image API',
        action: 'Batch-generate icons and transparent sprite plates from monthly Flow credits.',
      },
      {
        step: 3,
        phase: 'Ambient Loop & Stingers',
        primaryPoolId: 'gemini-app',
        tool: 'Gemini App · Lyria Music',
        fallbackPoolId: 'cloud-credits',
        fallbackTool: 'Cloud Audio API',
        action: 'Produce seamless loopable background stems for {{project}}.',
      },
      {
        step: 4,
        phase: 'Atlas Packing & Asset Wiring',
        primaryPoolId: 'antigravity',
        tool: 'Antigravity',
        fallbackPoolId: 'gemini-cli',
        fallbackTool: 'Gemini CLI',
        action: 'Resize, optimize WebP/PNG assets, and wire loaders into {{project}}.',
      },
    ],
  },
  research_hub: {
    id: 'research_hub',
    title: 'Deep Research to Executive Brief & Audio Podcast',
    steps: [
      {
        step: 1,
        phase: 'Recursive Web Discovery',
        primaryPoolId: 'gemini-app',
        tool: 'Gemini App · Deep Research',
        fallbackPoolId: 'antigravity',
        fallbackTool: 'Antigravity Research',
        action: 'Run Deep Research across competitors, API docs, and benchmarks for {{project}}.',
      },
      {
        step: 2,
        phase: 'Grounded Synthesis & Podcast',
        primaryPoolId: 'notebooklm',
        tool: 'NotebookLM Audio / Video Overview',
        fallbackPoolId: 'gemini-app',
        fallbackTool: 'Gemini App Summary',
        action: 'Ingest gathered sources into NotebookLM and generate an Audio Overview.',
      },
      {
        step: 3,
        phase: 'Visual Diagrams & Slides',
        primaryPoolId: 'google-flow',
        tool: 'Google Flow',
        fallbackPoolId: 'gemini-app',
        fallbackTool: 'Gemini App Nano Banana 3',
        action: 'Create clean presentation diagrams for {{project}}.',
      },
      {
        step: 4,
        phase: 'Docs & Action Tracking',
        primaryPoolId: 'gemini-cli',
        tool: 'Gemini CLI',
        fallbackPoolId: 'antigravity',
        fallbackTool: 'Antigravity',
        action: 'Commit structured markdown briefs directly into {{project}}.',
      },
    ],
  },
  colab_gpu_offload: {
    id: 'colab_gpu_offload',
    title: 'Cloud GPU Offload via colab-mcp (4K Video, Voice QA, 3D & OCR)',
    steps: [
      {
        step: 1,
        phase: 'Connect Colab Runtime & Verify Auto-Shutdown',
        primaryPoolId: 'google-colab',
        tool: 'colab-mcp (open_colab_browser_connection · T4 / L4 / A100)',
        fallbackPoolId: 'cloud-credits',
        fallbackTool: 'Vertex AI / Gemini API',
        action: 'Open Colab MCP browser bridge for {{project}}, select T4 (audio/OCR) or L4/A100 (4K/3D), retry 10–15m on demand spikes, and verify auto-shutdown.',
      },
      {
        step: 2,
        phase: 'Run Heavy CUDA / Audio / 3D Pipeline',
        primaryPoolId: 'google-colab',
        tool: 'Colab CUDA (faster-whisper, demucs, easyocr, Dual NVENC, Blender)',
        fallbackPoolId: 'cloud-credits',
        fallbackTool: 'Gemini API Multimodal / Batch',
        action: 'Execute l4_demo_video_factory.py or voice_5gate_qa.py on Colab GPU for {{project}} (upload large inputs via Google Drive for datacenter pull).',
      },
      {
        step: 3,
        phase: 'Pull Artifacts, Disconnect Runtime & Log CUs',
        primaryPoolId: 'google-colab',
        tool: 'pooldeck_log_usage (google-colab) + local QC',
        fallbackPoolId: 'antigravity',
        fallbackTool: 'Antigravity local verification',
        action: 'Inspect output contact sheets or 5-gate JSON report for {{project}}, verify Colab runtime disconnected, and log exact CUs + cents spent.',
      },
    ],
  },
  emergency_failover: {
    id: 'emergency_failover',
    title: 'Emergency 5-Hour Cap Survival Mode',
    steps: [
      {
        step: 1,
        phase: 'Immediate Coding Continuation',
        primaryPoolId: 'antigravity-partner',
        tool: 'Antigravity · Claude & GPT Pool',
        fallbackPoolId: 'gemini-cli',
        fallbackTool: 'Gemini CLI (Daily UTC)',
        action: 'Shift active coding/review immediately off exhausted AGY Gemini 5h window.',
      },
      {
        step: 2,
        phase: 'Parallel Background PR Queue',
        primaryPoolId: 'jules',
        tool: 'Jules GitHub Agent',
        fallbackPoolId: 'gemini-cli',
        fallbackTool: 'Gemini CLI',
        action: 'Hand off unit tests and scoped bugfixes asynchronously in {{project}}.',
      },
      {
        step: 3,
        phase: 'Docs & Planning Prep',
        primaryPoolId: 'notebooklm',
        tool: 'NotebookLM',
        fallbackPoolId: 'gemini-app',
        fallbackTool: 'Gemini App',
        action: 'Prep architecture notes and research while the 5-hour countdown resets.',
      },
      {
        step: 4,
        phase: 'Visual / Asset Unblocking',
        primaryPoolId: 'google-flow',
        tool: 'Google Flow',
        fallbackPoolId: 'cloud-credits',
        fallbackTool: 'Cloud API Credits',
        action: 'Knock out icons, banners, or demo clips on your completely independent Flow pool.',
      },
    ],
  },
};

export function resolveRecipeForMcp(recipeId, state, projectName = 'your project', now = new Date()) {
  const recipe = MCP_RECIPES[recipeId] || MCP_RECIPES.feature_ship;
  const cleanProject = String(projectName || 'your project').trim() || 'your project';

  const resolvedSteps = recipe.steps.map((step) => {
    const primaryPool = getMergedPool(state, step.primaryPoolId);
    const primaryScore = primaryPool ? scorePoolForMcp(primaryPool, state, now) : { usable: false, availabilityBonus: -100, statusText: 'Unavailable' };
    const primaryIsHot =
      !primaryScore.usable ||
      (primaryPool?.metering === 'dual_percent' &&
        Math.min(primaryPool.primaryRemainingPct ?? 100, primaryPool.weeklyRemainingPct ?? 100) < 20);

    if (!primaryIsHot && primaryPool) {
      return {
        step: step.step,
        phase: step.phase,
        poolId: primaryPool.id,
        poolName: primaryPool.name,
        tool: step.tool,
        liveStatus: primaryScore.statusText,
        openUrl: primaryPool.officialUrl,
        reroutedFrom: null,
        action: step.action.replaceAll('{{project}}', cleanProject),
      };
    }

    const fbPool = getMergedPool(state, step.fallbackPoolId);
    const fbScore = fbPool ? scorePoolForMcp(fbPool, state, now) : { statusText: 'Available' };
    return {
      step: step.step,
      phase: step.phase,
      poolId: fbPool?.id || step.fallbackPoolId,
      poolName: fbPool?.name || step.fallbackPoolId,
      tool: step.fallbackTool,
      liveStatus: fbScore.statusText,
      openUrl: fbPool?.officialUrl || 'https://gemini.google.com/',
      reroutedFrom: {
        poolId: step.primaryPoolId,
        poolName: primaryPool?.name || step.primaryPoolId,
        reason: primaryScore.statusText,
      },
      action: step.action.replaceAll('{{project}}', cleanProject),
    };
  });

  return {
    id: recipe.id,
    title: recipe.title,
    projectName: cleanProject,
    availableRecipeIds: Object.keys(MCP_RECIPES),
    steps: resolvedSteps,
  };
}

export function listRecipesMeta() {
  return Object.values(MCP_RECIPES).map((r) => ({
    id: r.id,
    title: r.title,
    stepCount: r.steps.length,
  }));
}
