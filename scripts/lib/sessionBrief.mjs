import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Tier capability specifications matching src/data/plans.ts so Node hooks and MCP
 * never over-report Ultra 20x limits for Free, AI Plus, or AI Pro users.
 */
export const TIER_CAPABILITY_SPECS = {
  free: {
    id: 'free',
    name: 'Google Account (Free)',
    shortName: 'Free',
    flowMonthlyCredits: 0,
    cloudMonthlyCreditUsd: 0,
    julesDailyTasks: 15,
    notebookLmAudioDailyApprox: 3,
    notebookLmMaxSources: 50,
    notebookLmCinematicVideo: false,
    geminiCliDailyRequests: 1000,
    storageGb: 15,
    colabDefaultCu: 0,
    contextWindowLabel: '32K',
    antigravityCadence: 'weekly_only',
    projectMariner: false,
    projectGenie: false,
  },
  ai_plus: {
    id: 'ai_plus',
    name: 'Google AI Plus',
    shortName: 'AI Plus',
    flowMonthlyCredits: 200,
    cloudMonthlyCreditUsd: 0,
    julesDailyTasks: 15,
    notebookLmAudioDailyApprox: 6,
    notebookLmMaxSources: 100,
    notebookLmCinematicVideo: false,
    geminiCliDailyRequests: 1000,
    storageGb: 400,
    colabDefaultCu: 0,
    contextWindowLabel: '128K',
    antigravityCadence: 'weekly_only',
    projectMariner: false,
    projectGenie: false,
  },
  ai_pro: {
    id: 'ai_pro',
    name: 'Google AI Pro',
    shortName: 'AI Pro',
    flowMonthlyCredits: 1000,
    cloudMonthlyCreditUsd: 10,
    julesDailyTasks: 100,
    notebookLmAudioDailyApprox: 20,
    notebookLmMaxSources: 300,
    notebookLmCinematicVideo: false,
    geminiCliDailyRequests: 1500,
    storageGb: 5120,
    colabDefaultCu: 100,
    contextWindowLabel: '1M',
    antigravityCadence: 'rolling_5h_weekly',
    projectMariner: false,
    projectGenie: false,
  },
  ai_ultra_5x: {
    id: 'ai_ultra_5x',
    name: 'Google AI Ultra (5x)',
    shortName: 'Ultra 5x',
    flowMonthlyCredits: 10000,
    cloudMonthlyCreditUsd: 40,
    julesDailyTasks: 300,
    notebookLmAudioDailyApprox: 100,
    notebookLmMaxSources: 500,
    notebookLmCinematicVideo: true,
    geminiCliDailyRequests: 2000,
    storageGb: 20480,
    colabDefaultCu: 500,
    contextWindowLabel: '1M',
    antigravityCadence: 'rolling_5h_weekly',
    projectMariner: true,
    projectGenie: true,
  },
  ai_ultra_20x: {
    id: 'ai_ultra_20x',
    name: 'Google AI Ultra (20x)',
    shortName: 'Ultra 20x',
    flowMonthlyCredits: 25000,
    cloudMonthlyCreditUsd: 100,
    julesDailyTasks: 300,
    notebookLmAudioDailyApprox: 200,
    notebookLmMaxSources: 600,
    notebookLmCinematicVideo: true,
    geminiCliDailyRequests: 2000,
    storageGb: 30720,
    colabDefaultCu: 2000,
    contextWindowLabel: '1M',
    antigravityCadence: 'rolling_5h_weekly',
    projectMariner: true,
    projectGenie: true,
  },
};

export const VALID_TIER_IDS = Object.keys(TIER_CAPABILITY_SPECS);

export function getTierCapabilitySpec(tierId) {
  if (typeof tierId === 'string' && Object.prototype.hasOwnProperty.call(TIER_CAPABILITY_SPECS, tierId)) {
    return TIER_CAPABILITY_SPECS[tierId];
  }
  return null;
}

function readJsonSafeSync(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function binaryExistsOnPathSync(binNames, envPath) {
  const rawPath = typeof envPath === 'string' ? envPath : process.env.PATH || process.env.Path || '';
  if (!rawPath) return false;
  const dirs = rawPath.split(path.delimiter).filter(Boolean);
  const isWin = process.platform === 'win32';
  const exts = isWin ? ['.exe', '.cmd', '.bat', ''] : [''];

  for (const dir of dirs) {
    for (const bin of binNames) {
      for (const ext of exts) {
        const candidate = path.join(dir, bin.endsWith(ext) ? bin : `${bin}${ext}`);
        try {
          if (fs.existsSync(candidate)) return true;
        } catch {
          // Ignore unreadable PATH segments
        }
      }
    }
  }
  return false;
}

/**
 * Fast, read-only local capability probe (~2-5ms, zero subprocesses, zero secret reads).
 * Only checks server key names and binary/folder presence.
 */
export function detectLocalCompanionTools({ homeDir = os.homedir(), envPath } = {}) {
  const mcpServerNames = new Set();

  const agyMcp = readJsonSafeSync(path.join(homeDir, '.gemini', 'config', 'mcp_config.json'));
  if (agyMcp?.mcpServers && typeof agyMcp.mcpServers === 'object') {
    for (const [key, cfg] of Object.entries(agyMcp.mcpServers)) {
      if (cfg && cfg.disabled !== true) mcpServerNames.add(key.toLowerCase());
    }
  }

  const claudeJson = readJsonSafeSync(path.join(homeDir, '.claude.json'));
  if (claudeJson?.mcpServers && typeof claudeJson.mcpServers === 'object') {
    for (const key of Object.keys(claudeJson.mcpServers)) {
      mcpServerNames.add(key.toLowerCase());
    }
  }

  const cursorMcp = readJsonSafeSync(path.join(homeDir, '.cursor', 'mcp.json'));
  if (cursorMcp?.mcpServers && typeof cursorMcp.mcpServers === 'object') {
    for (const key of Object.keys(cursorMcp.mcpServers)) {
      mcpServerNames.add(key.toLowerCase());
    }
  }

  try {
    const codexToml = fs.readFileSync(path.join(homeDir, '.codex', 'config.toml'), 'utf8');
    for (const match of codexToml.matchAll(/^\s*\[mcp_servers\.([^\].\s]+)\]/gm)) {
      if (match[1]) mcpServerNames.add(match[1].replace(/^['"]|['"]$/g, '').toLowerCase());
    }
  } catch {
    // No Codex config
  }

  const agyPluginsDir = path.join(homeDir, '.gemini', 'config', 'plugins');
  const installedPlugins = new Set();
  try {
    for (const entry of fs.readdirSync(agyPluginsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) installedPlugins.add(entry.name.toLowerCase());
    }
  } catch {
    // No plugins folder
  }

  const hasColabMcp =
    mcpServerNames.has('colab-mcp') ||
    mcpServerNames.has('colab') ||
    fs.existsSync(path.join(homeDir, '.local', 'bin', 'colab-mcp.exe')) ||
    fs.existsSync(path.join(homeDir, '.local', 'bin', 'colab-mcp')) ||
    binaryExistsOnPathSync(['colab-mcp'], envPath);

  const hasGeminiApiPlugin = installedPlugins.has('gemini-api');
  const hasAgyCli = binaryExistsOnPathSync(['agy'], envPath) || fs.existsSync(path.join(homeDir, '.gemini', 'config'));
  const hasCodexCli = binaryExistsOnPathSync(['codex'], envPath) || fs.existsSync(path.join(homeDir, '.codex'));
  const hasClaudeCli = binaryExistsOnPathSync(['claude'], envPath) || fs.existsSync(path.join(homeDir, '.claude'));
  const hasGeminiCli = binaryExistsOnPathSync(['gemini'], envPath) || fs.existsSync(path.join(homeDir, '.gemini', 'settings.json'));

  return {
    hasColabMcp,
    hasGeminiApiPlugin,
    hasAgyCli,
    hasCodexCli,
    hasClaudeCli,
    hasGeminiCli,
    mcpServerNames: [...mcpServerNames].sort(),
  };
}

function formatPctPair(pool, flag) {
  if (flag?.depleted) return `DEPLETED (${flag.note || 'flagged'})`;
  const p5 = typeof pool?.primaryRemainingPct === 'number' ? pool.primaryRemainingPct : null;
  const wk = typeof pool?.weeklyRemainingPct === 'number' ? pool.weeklyRemainingPct : null;
  if (p5 !== null && wk !== null) {
    const tag = Math.min(p5, wk) === 0 ? ' — empty' : '';
    return `${p5}% 5h / ${wk}% wk${tag}`;
  }
  if (p5 !== null) return `${p5}% 5h`;
  if (wk !== null) return `${wk}% wk`;
  return 'ready';
}

function formatNumericPool(pool, defaultLimit, unit, flag) {
  if (flag?.depleted) return `DEPLETED (${flag.note || 'flagged'})`;
  const limit = typeof pool?.limit === 'number' && pool.limit > 0 ? pool.limit : defaultLimit;
  const used = typeof pool?.used === 'number' && pool.used >= 0 ? pool.used : 0;
  const left = Math.max(0, Math.round(limit - used));
  return `${left.toLocaleString()}/${limit.toLocaleString()} ${unit} left`;
}

function isStateTierConfigured(state) {
  if (!state || typeof state !== 'object') return false;
  if (state.tierConfigured === true) return true;
  if (state.tierConfigured === false) return false;
  // Backward compatibility: existing live-state.json written before tierConfigured existed
  const hasPools = Boolean(state.pools && Object.keys(state.pools).length > 0);
  return Boolean((state.updatedAt || hasPools) && getTierCapabilitySpec(state.selectedTier));
}

function resolveOptionalSubscriptionSummary(state) {
  const ext = state?.externalSubscriptions;
  const codexPool = state?.pools?.['openai-codex'];
  const claudePool = state?.pools?.['claude-code'];

  const codexActive =
    typeof ext?.codexEnabled === 'boolean'
      ? ext.codexEnabled
      : Boolean(codexPool?.visible === true || codexPool?.verifiedSource === 'codex_local_live');

  const claudeActive =
    typeof ext?.claudeEnabled === 'boolean'
      ? ext.claudeEnabled
      : Boolean(claudePool?.visible === true || claudePool?.verifiedSource === 'claude_local_activity');

  const codexLabel =
    ext?.codexTier === 'pro'
      ? 'Codex Pro'
      : ext?.codexTier === 'plus'
        ? 'Codex Plus'
        : /pro/i.test(codexPool?.subscriptionLabel || '')
          ? 'Codex Pro'
          : 'Codex Plus';

  const claudeLabel =
    ext?.claudeTier === 'max_20x'
      ? 'Claude Max 20x'
      : ext?.claudeTier === 'max_5x'
        ? 'Claude Max 5x'
        : 'Claude Pro';

  return { codexActive, claudeActive, codexLabel, claudeLabel };
}

/**
 * Builds a compact (~90-140 token) session-startup capability brief from local
 * PoolDeck state + detected companion tools. Strictly secret-free.
 */
export function buildSessionBrief(state, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const tools = options.detectedTools || detectLocalCompanionTools(options);
  const configured = isStateTierConfigured(state);
  const tier = configured ? getTierCapabilitySpec(state?.selectedTier) : null;

  if (!configured || !tier) {
    const text = [
      '[PoolDeck Session Brief · Plan Tier Not Synced Yet]',
      'PoolDeck MCP is connected, but your Google AI plan tier has not been synced to ~/.pooldeck/live-state.json yet.',
      'Before doing heavy media, GPU, batch API, research, or multi-file coding work, ask the user their plan tier (or open PoolDeck to sync) and call `pooldeck_route_task` so you use the best tools already included in their plan.',
    ].join('\n');
    return {
      text,
      tierConfigured: false,
      selectedTier: null,
      tokensEstimate: Math.ceil(text.length / 4),
      detectedTools: tools,
    };
  }

  const pools = state?.pools || {};
  const flags = state?.poolFlags || {};
  const vault = state?.creditVault || {};
  const opt = resolveOptionalSubscriptionSummary(state);

  const extras = [];
  if (opt.codexActive) extras.push(opt.codexLabel);
  if (opt.claudeActive) extras.push(opt.claudeLabel);
  const headerPlan = extras.length > 0 ? `${tier.name} + ${extras.join(' + ')}` : tier.name;

  const lines = [
    `[PoolDeck Session Brief · ${headerPlan}]`,
    'Better tools already included in this user\'s plan — prefer/suggest them over generic fallbacks:',
  ];

  // 1. Media / Video / Images (Flow-first; keep gemini-api strictly on the Cloud API line so agents never confuse billing)
  if (tier.flowMonthlyCredits > 0) {
    const flowStatus = formatNumericPool(pools['google-flow'], tier.flowMonthlyCredits, 'cr', flags['google-flow']);
    const mediaNote =
      tier.id === 'ai_ultra_20x' || tier.id === 'ai_ultra_5x'
        ? 'Veo 3.1, Nano Banana 3 Studio, Whisk, 8K upscale'
        : 'Nano Banana 3, Veo clips, Whisk';
    lines.push(`- Media / Images / Video (FLOW FIRST · NB3 ONLY): Google Flow (${flowStatus} — ${mediaNote}; $0 API/AGY burn — NEVER use Nano Banana 2/2.1 or built-in \`image-generator\`, and do NOT silently bypass to paid \`gemini-api image\`/\`video\`)`);
  } else if (tools.hasGeminiApiPlugin) {
    lines.push('- Media / Images: `gemini-api` plugin + Gemini App image tools');
  }

  // 2. Cloud GPU Offload (only when Colab MCP detected or google-colab pool tracked)
  const colabTracked = Boolean(pools['google-colab']);
  if (tools.hasColabMcp || (colabTracked && tier.colabDefaultCu > 0)) {
    const colabLimit = pools['google-colab']?.limit || tier.colabDefaultCu || 100;
    const colabStatus = formatNumericPool(pools['google-colab'], colabLimit, 'CU', flags['google-colab']);
    lines.push(
      `- Cloud GPU Offload: Google Colab via \`colab-mcp\` (${colabStatus} — L4/A100 for 4K NVENC video, Whisper/Demucs audio QA, Blender 3D, OCR)`
    );
  }

  // 3. API / Batch / TTS / Music
  const cloudActive = Number(vault.activeBalanceUsd || 0);
  const cloudUnclaimed = Number(vault.unclaimedUsd || 0);
  const cloudFlag = flags['cloud-credits'];
  const apiSurface = tools.hasGeminiApiPlugin ? 'AI Studio, Vertex & `gemini-api` CLI' : 'AI Studio & Vertex';
  if (tier.cloudMonthlyCreditUsd > 0 || cloudActive > 0) {
    let cloudStatus =
      cloudActive > 0
        ? `$${cloudActive.toFixed(0)} stacked`
        : `$${tier.cloudMonthlyCreditUsd}/mo stacking 12-mo credits`;
    if (cloudUnclaimed > 0) cloudStatus += `, $${cloudUnclaimed.toFixed(0)} unclaimed`;
    if (cloudFlag?.depleted) cloudStatus = `PAUSED (${cloudFlag.note || '402 prepay gate'})`;
    lines.push(
      `- API / Batch / TTS / Music: ${apiSurface} (${cloudStatus}) + Gemini App (${tier.contextWindowLabel} ctx, Deep Research, Lyria)`
    );
  } else {
    lines.push(`- Research / Chat / Audio: Gemini App (${tier.contextWindowLabel} ctx, Deep Research, Lyria)`);
  }

  // 4. Research / Grounded Docs
  const nlmLabel = tier.notebookLmCinematicVideo
    ? `up to ${tier.notebookLmMaxSources} sources, Audio & Cinematic Video Overviews`
    : `up to ${tier.notebookLmMaxSources} sources, Audio Overviews`;
  lines.push(`- Grounded Docs & Synthesis: NotebookLM (${nlmLabel})`);

  // 5. Coding & Review Pools
  const codingParts = [
    `AGY Gemini (${formatPctPair(pools['antigravity'], flags['antigravity'])})`,
  ];
  if (tier.antigravityCadence === 'rolling_5h_weekly' || pools['antigravity-partner']) {
    codingParts.push(`AGY Claude/GPT (${formatPctPair(pools['antigravity-partner'], flags['antigravity-partner'])})`);
  }
  if (opt.codexActive) {
    codingParts.push(`Codex GPT-6.3-Astra (${formatPctPair(pools['openai-codex'], flags['openai-codex'])})`);
  }
  if (opt.claudeActive) {
    const claudePool = pools['claude-code'];
    const claudeDetail = flags['claude-code']?.depleted
      ? `DEPLETED (${flags['claude-code'].note || 'flagged'})`
      : typeof claudePool?.observedApiActivityUsd7d === 'number' && claudePool.observedApiActivityUsd7d > 0
        ? `$${claudePool.observedApiActivityUsd7d.toFixed(0)} 7d activity`
        : formatPctPair(claudePool, flags['claude-code']);
    codingParts.push(`${opt.claudeLabel} (${claudeDetail})`);
  }
  codingParts.push(`Gemini CLI (${tier.geminiCliDailyRequests.toLocaleString()}/day)`);
  lines.push(`- Coding & Audit Pools: ${codingParts.join(' · ')}`);

  // 6. Jules sunset note only before Jan 1 2027 if tracked, otherwise omit
  if (now.getTime() <= Date.parse('2026-12-31T23:59:59Z') && tier.julesDailyTasks >= 100) {
    lines.push(`- Async PRs: Jules (${tier.julesDailyTasks}/day; winds down Dec 31, 2026)`);
  }

  lines.push(
    'Action: Before media/images/video, GPU, batch API, research, or large coding/review tasks — or on 402/429 — call `pooldeck_route_task` and FOLLOW its #1 pool (log spend/402/429 via `pooldeck_log_usage`).'
  );

  const text = lines.join('\n');
  return {
    text,
    tierConfigured: true,
    selectedTier: tier.id,
    tokensEstimate: Math.ceil(text.length / 4),
    detectedTools: tools,
  };
}
