#!/usr/bin/env node
/**
 * PoolDeck One-Command Session Awareness Setup CLI
 *
 * Works BOTH:
 *   1. From a cloned PoolDeck repo (`npm run setup-sessions`) — wires clients directly to repo scripts.
 *   2. Zero-clone standalone (downloaded to /tmp or %TEMP%) — fetches PoolDeck's tiny zero-dep
 *      runtime files from GitHub into ~/.pooldeck/runtime/ and wires every detected AI client
 *      (Antigravity, Claude Code, Cursor, Gemini CLI, OpenAI Codex) in one shot.
 *
 * Examples:
 *   node scripts/setup-session-awareness.mjs
 *   node scripts/setup-session-awareness.mjs --tier ai_pro
 *   node scripts/setup-session-awareness.mjs --tier ai_ultra_20x --codex pro --claude pro
 *   node scripts/setup-session-awareness.mjs --status
 *   node scripts/setup-session-awareness.mjs --preview
 *   node scripts/setup-session-awareness.mjs --uninstall
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_CANDIDATE = path.resolve(THIS_DIR, '..');
const GITHUB_RAW_BASE = 'https://raw.githubusercontent.com/fulcrumstudios/pooldeck/main/';

const DOWNLOAD_TIMEOUT_MS = 20_000;
const CODEX_TIERS = ['plus', 'pro'];
const CLAUDE_TIERS = ['pro', 'max_5x', 'max_20x'];
const GROK_TIERS = ['plus', 'premium', 'super', 'ultra'];

/** Everything the scripts import or read, downloaded in zero-clone mode (a unit test keeps this list complete). */
const ZERO_CLONE_RUNTIME_FILES = [
  'scripts/agy-bridge.mjs',
  'scripts/pooldeck-mcp.mjs',
  'scripts/session-brief-hook.mjs',
  'scripts/pooldeck-route-guard.mjs',
  'scripts/lib/atomicJson.mjs',
  'scripts/lib/bridgeHttp.mjs',
  'scripts/lib/localState.mjs',
  'scripts/lib/planState.mjs',
  'scripts/lib/subprocess.mjs',
  'scripts/lib/telemetryStore.mjs',
  'scripts/lib/sessionBrief.mjs',
  'scripts/lib/routeGuard.mjs',
  'scripts/lib/sessionAwarenessInstaller.mjs',
  'scripts/lib/mcpRouter.mjs',
  'scripts/lib/projectScanner.mjs',
  'scripts/lib/metaCoachCore.mjs',
  'scripts/lib/metaCouncilRunner.mjs',
  'scripts/providers/fileTailCache.mjs',
  'scripts/providers/codex.mjs',
  'scripts/providers/claude.mjs',
  'scripts/providers/normalize.mjs',
  'src/shared/agyUsageCore.mjs',
  'src/data/routingRules.json',
  'skills/pooldeck-router/SKILL.md',
  'skills/pooldeck-prompt-agent/SKILL.md',
  'skills/pooldeck-prompt-agent/playbook.json',
  'skills/pooldeck-prompt-meta/SKILL.md',
  'skills/pooldeck-prompt-meta/META_RULES.md',
];

function parseArgs(argv) {
  const opts = {
    mode: 'install',
    tier: undefined,
    billingDay: undefined,
    codexTier: undefined,
    claudeTier: undefined,
    grokTier: undefined,
    clients: undefined,
    json: false,
    homeDir: os.homedir(),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const optionalValue = () => (argv[i + 1] && !argv[i + 1].startsWith('-') ? argv[++i].trim() : undefined);
    const requiredValue = () => {
      const value = optionalValue();
      if (!value) throw new Error(`${flag} needs a value. Run with --help to see all options.`);
      return value;
    };
    if (flag === '--status' || flag === '--preview' || flag === '--help') opts.mode = flag.slice(2);
    else if (flag === '-h') opts.mode = 'help';
    else if (flag === '--uninstall' || flag === '--remove') opts.mode = 'uninstall';
    else if (flag === '--json') opts.json = true;
    else if (flag === '--tier') opts.tier = requiredValue();
    else if (flag === '--billing-day') opts.billingDay = Number(requiredValue());
    else if (flag === '--codex') opts.codexTier = (optionalValue() ?? 'plus').toLowerCase();
    else if (flag === '--claude') opts.claudeTier = (optionalValue() ?? 'pro').toLowerCase();
    else if (flag === '--grok') opts.grokTier = (optionalValue() ?? 'plus').toLowerCase();
    else if (flag === '--clients') opts.clients = requiredValue().toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
    else if (flag === '--home') opts.homeDir = path.resolve(requiredValue());
    else throw new Error(`Unknown option ${flag}. Run with --help to see all options.`);
  }

  return opts;
}

/** A typo must not end in "Enabled!" with the wrong plan. */
function validateOptions(opts, installerMod) {
  const requireOneOf = (flag, value, allowed) => {
    if (value !== undefined && !allowed.includes(value)) {
      throw new Error(`${flag} "${value}" is not valid. Use one of: ${allowed.join(', ')}.`);
    }
  };
  requireOneOf('--tier', opts.tier, installerMod.VALID_TIER_IDS);
  requireOneOf('--codex', opts.codexTier, CODEX_TIERS);
  requireOneOf('--claude', opts.claudeTier, CLAUDE_TIERS);
  requireOneOf('--grok', opts.grokTier, GROK_TIERS);
  for (const client of opts.clients ?? []) requireOneOf('--clients', client, installerMod.SUPPORTED_CLIENTS);
  const day = opts.billingDay;
  if (day !== undefined && !(Number.isInteger(day) && day >= 1 && day <= 31)) {
    throw new Error('--billing-day must be a day of the month from 1 to 31.');
  }
}

function hasLocalRepoRuntime(root) {
  return (
    fsSync.existsSync(path.join(root, 'scripts', 'lib', 'sessionAwarenessInstaller.mjs')) &&
    fsSync.existsSync(path.join(root, 'scripts', 'pooldeck-mcp.mjs')) &&
    fsSync.existsSync(path.join(root, 'scripts', 'session-brief-hook.mjs')) &&
    fsSync.existsSync(path.join(root, 'scripts', 'pooldeck-route-guard.mjs'))
  );
}

async function downloadZeroCloneRuntime(targetRoot) {
  console.error(`Downloading PoolDeck session-awareness runtime into ${targetRoot}...`); // stdout is for --json
  const files = await Promise.all(
    ZERO_CLONE_RUNTIME_FILES.map(async (rel) => {
      const resp = await fetch(`${GITHUB_RAW_BASE}${rel}`, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      if (!resp.ok) throw new Error(`Failed to fetch ${rel} (HTTP ${resp.status})`);
      return { outPath: path.join(targetRoot, ...rel.split('/')), content: await resp.text() };
    })
  );
  // Written only once everything has arrived, so a dropped connection never leaves a mix of versions.
  for (const { outPath, content } of files) {
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, content, 'utf8');
  }
}

async function resolveInstallerRuntime(homeDir, mode) {
  if (hasLocalRepoRuntime(REPO_CANDIDATE)) {
    return {
      runtimeRoot: REPO_CANDIDATE,
      installerMod: await import('./lib/sessionAwarenessInstaller.mjs'),
    };
  }

  const standaloneRoot = path.join(homeDir, '.pooldeck', 'runtime');
  // Status, preview, and uninstall work offline with the runtime that is already there.
  if (mode === 'install' || !hasLocalRepoRuntime(standaloneRoot)) await downloadZeroCloneRuntime(standaloneRoot);
  const installerUrl = pathToFileURL(
    path.join(standaloneRoot, 'scripts', 'lib', 'sessionAwarenessInstaller.mjs')
  ).href;
  return {
    runtimeRoot: standaloneRoot,
    installerMod: await import(installerUrl),
  };
}

function printHelp() {
  console.log(`PoolDeck Session Awareness Setup

Usage:
  node setup-session-awareness.mjs [options]

Options:
  --tier <id>          Set Google AI plan tier (free | ai_plus | ai_pro | ai_ultra_5x | ai_ultra_20x)
  --billing-day <1-31> Set monthly billing renewal day
  --codex [plus|pro]   Include OpenAI Codex subscription in session brief & routing
  --claude [pro|max_5x|max_20x]
                       Include standalone Anthropic Claude subscription
  --grok [plus|premium|super|ultra]
                       Include xAI Grok shared weekly pool (Grok Build / Ultra)
  --clients <csv>      Specific clients (antigravity,claude,cursor,gemini-cli,codex,grok)
  --status             Inspect detected clients and current awareness status
  --preview            Print the exact SessionStart capability brief sessions will see
  --uninstall          Cleanly remove PoolDeck MCP, hooks, and skills (preserves all other config)
  --json               Output machine-readable JSON
`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mode === 'help') {
    printHelp();
    return;
  }

  const { runtimeRoot, installerMod } = await resolveInstallerRuntime(opts.homeDir, opts.mode);
  validateOptions(opts, installerMod);
  // `--home` is a sandbox, so it must not read or change the real plan in ~/.pooldeck either.
  const stateFile = process.env.POOLDECK_STATE_FILE ? undefined : path.join(opts.homeDir, '.pooldeck', 'live-state.json');
  const target = { homeDir: opts.homeDir, repoRoot: runtimeRoot, stateFile };

  if (opts.mode === 'status' || opts.mode === 'preview') {
    const status = await installerMod.inspectSessionAwareness(target);
    if (opts.json) {
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    if (opts.mode === 'preview') {
      console.log(status.briefPreview);
      console.log(`\n(~${status.briefTokensEstimate} tokens)`);
      return;
    }
    console.log('\nPoolDeck Session Awareness Status:');
    for (const c of status.clients) {
      const badge = c.aware ? 'AWARE' : c.detected ? 'NOT CONNECTED' : 'not detected';
      console.log(`  - ${c.name.padEnd(14)} [${badge}] (${c.mechanisms.join(', ')})`);
    }
    console.log(`\nLive Brief Preview (~${status.briefTokensEstimate} tokens):\n${status.briefPreview}\n`);
    return;
  }

  if (opts.mode === 'uninstall') {
    const res = await installerMod.uninstallSessionAwareness({ ...target, clients: opts.clients });
    if (!res.ok) process.exitCode = 1;
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    console.log(res.ok ? '\nRemoved PoolDeck Session Awareness cleanly:' : '\nPoolDeck Session Awareness was only partly removed:');
    for (const r of res.results) {
      for (const action of r.actions) console.log(`  - ${action}`);
      if (!r.ok) console.error(`  [ERROR] ${r.client}: ${r.error}`);
    }
    if (res.ok && res.removedClients.length === 0) {
      console.log('  (No PoolDeck entries were installed.)');
    }
    console.log('');
    return;
  }

  const externalSubscriptions =
    opts.codexTier || opts.claudeTier || opts.grokTier
      ? {
          ...(opts.codexTier ? { codexEnabled: true, codexTier: opts.codexTier } : {}),
          ...(opts.claudeTier ? { claudeEnabled: true, claudeTier: opts.claudeTier } : {}),
          ...(opts.grokTier ? { grokEnabled: true, grokTier: opts.grokTier } : {}),
        }
      : undefined;

  const res = await installerMod.installSessionAwareness({
    ...target,
    clients: opts.clients,
    selectedTier: opts.tier,
    billingDayOfMonth: opts.billingDay,
    externalSubscriptions,
  });

  if (!res.ok) process.exitCode = 1;
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.log(res.ok ? '\nPoolDeck Session Awareness Enabled!' : '\nPoolDeck Session Awareness is only partly set up:');
  for (const r of res.results) {
    for (const action of r.actions) console.log(`  [OK] ${action}`);
    if (!r.ok) console.error(`  [ERROR] ${r.client}: ${r.error}`);
  }
  console.log(`\nWhat every new session will now see (~${res.status.briefTokensEstimate} tokens):`);
  console.log('------------------------------------------------------------');
  console.log(res.status.briefPreview);
  console.log('------------------------------------------------------------');
  console.log('Open a new session in Antigravity, Claude Code, Cursor, Gemini CLI, Codex, or Grok Build — it will automatically know your included tools!\n');
}

main().catch((err) => {
  console.error(`PoolDeck setup failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
