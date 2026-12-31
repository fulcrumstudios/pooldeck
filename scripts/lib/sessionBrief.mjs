import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJsonOrNullSync } from './localState.mjs';
import { getTierCapabilitySpec, isStateTierConfigured } from './planState.mjs';

/** Client configs that list MCP servers under `mcpServers`. */
const MCP_CONFIG_FILES = ['.gemini/config/mcp_config.json', '.claude.json', '.cursor/mcp.json'];
/** Agents write flag notes freely; the brief repeats them in every new session, so they stay short and on one line. */
const MAX_NOTE_LENGTH = 90;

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

  for (const file of MCP_CONFIG_FILES) {
    const servers = readJsonOrNullSync(path.join(homeDir, file))?.mcpServers;
    if (!servers || typeof servers !== 'object') continue;
    for (const [key, cfg] of Object.entries(servers)) {
      if (cfg && cfg.disabled !== true) mcpServerNames.add(key.toLowerCase());
    }
  }

  for (const tomlRel of [['.codex', 'config.toml'], ['.grok', 'config.toml']]) {
    try {
      const toml = fs.readFileSync(path.join(homeDir, ...tomlRel), 'utf8');
      for (const match of toml.matchAll(/^\s*\[mcp_servers\.([^\].\s]+)\]/gm)) {
        if (match[1]) mcpServerNames.add(match[1].replace(/^['"]|['"]$/g, '').toLowerCase());
      }
    } catch {
      // No TOML config for this CLI
    }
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
  // One folder check settles the common case; scanning PATH costs hundreds of lookups.
  const isInstalled = (configPath, bin) => fs.existsSync(path.join(homeDir, configPath)) || binaryExistsOnPathSync([bin], envPath);
  const hasAgyCli = isInstalled('.gemini/config', 'agy');
  const hasCodexCli = isInstalled('.codex', 'codex');
  const hasClaudeCli = isInstalled('.claude', 'claude');
  const hasGeminiCli = isInstalled('.gemini/settings.json', 'gemini');
  const hasGrokCli = isInstalled('.grok', 'grok');

  return {
    hasColabMcp,
    hasGeminiApiPlugin,
    hasAgyCli,
    hasCodexCli,
    hasClaudeCli,
    hasGeminiCli,
    hasGrokCli,
    mcpServerNames: [...mcpServerNames].sort(),
  };
}

function shortNote(flag, fallback) {
  const note = String(flag.note || fallback).replace(/\s+/g, ' ').trim();
  return note.length > MAX_NOTE_LENGTH ? `${note.slice(0, MAX_NOTE_LENGTH - 1).trimEnd()}…` : note;
}

function formatPctPair(pool, flag) {
  if (flag?.depleted) return `DEPLETED (${shortNote(flag, 'flagged')})`;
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
  if (flag?.depleted) return `DEPLETED (${shortNote(flag, 'flagged')})`;
  const limit = typeof pool?.limit === 'number' && pool.limit > 0 ? pool.limit : defaultLimit;
  const used = typeof pool?.used === 'number' && pool.used >= 0 ? pool.used : 0;
  const left = Math.max(0, Math.round(limit - used));
  return `${left.toLocaleString()}/${limit.toLocaleString()} ${unit} left`;
}

function resolveOptionalSubscriptionSummary(state) {
  const ext = state?.externalSubscriptions;
  const codexPool = state?.pools?.['openai-codex'];
  const claudePool = state?.pools?.['claude-code'];
  const grokPool = state?.pools?.['xai-grok'];

  const codexActive =
    (typeof ext?.codexEnabled === 'boolean'
      ? ext.codexEnabled
      : Boolean(codexPool?.visible === true || codexPool?.verifiedSource === 'codex_local_live')) &&
    codexPool?.visible !== false;

  const claudeActive =
    (typeof ext?.claudeEnabled === 'boolean'
      ? ext.claudeEnabled
      : Boolean(claudePool?.visible === true || claudePool?.verifiedSource === 'claude_local_activity')) &&
    claudePool?.visible !== false;

  const grokActive =
    (typeof ext?.grokEnabled === 'boolean' ? ext.grokEnabled : Boolean(grokPool?.visible === true)) &&
    grokPool?.visible !== false;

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

  const grokLabel =
    ext?.grokTier === 'ultra'
      ? 'Grok Ultra'
      : ext?.grokTier === 'super'
        ? 'Grok Super'
        : ext?.grokTier === 'premium'
          ? 'Grok Premium'
          : 'Grok Plus';

  return { codexActive, claudeActive, grokActive, codexLabel, claudeLabel, grokLabel };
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
  if (opt.grokActive) extras.push(opt.grokLabel);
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
    if (cloudFlag?.depleted) cloudStatus = `PAUSED (${shortNote(cloudFlag, '402 prepay gate')})`;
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
    const claudeDetail =
      !flags['claude-code']?.depleted && claudePool?.observedApiActivityUsd7d > 0
        ? `$${claudePool.observedApiActivityUsd7d.toFixed(0)} 7d activity`
        : formatPctPair(claudePool, flags['claude-code']);
    codingParts.push(`${opt.claudeLabel} (${claudeDetail})`);
  }
  if (opt.grokActive) {
    const grokPool = pools['xai-grok'];
    const grokFlag = flags['xai-grok'];
    const grokDetail = grokFlag?.depleted
      ? `DEPLETED (${shortNote(grokFlag, 'flagged')})`
      : typeof grokPool?.weeklyRemainingPct === 'number'
        ? `${grokPool.weeklyRemainingPct}% wk shared${grokPool.weeklyRemainingPct === 0 ? ' — empty' : ''}`
        : 'ready';
    codingParts.push(`${opt.grokLabel} (${grokDetail})`);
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
