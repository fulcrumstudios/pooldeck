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

/** Allowlisted relative paths downloaded when running in zero-clone mode. */
const ZERO_CLONE_RUNTIME_FILES = [
  'scripts/pooldeck-mcp.mjs',
  'scripts/session-brief-hook.mjs',
  'scripts/pooldeck-route-guard.mjs',
  'scripts/lib/atomicJson.mjs',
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
    clients: undefined,
    json: false,
    homeDir: os.homedir(),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--status') opts.mode = 'status';
    else if (a === '--preview') opts.mode = 'preview';
    else if (a === '--uninstall' || a === '--remove') opts.mode = 'uninstall';
    else if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.mode = 'help';
    else if (a === '--tier' && argv[i + 1]) {
      opts.tier = argv[++i].trim();
    } else if (a === '--billing-day' && argv[i + 1]) {
      opts.billingDay = Number(argv[++i]);
    } else if (a === '--codex') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        opts.codexTier = next.trim().toLowerCase();
        i += 1;
      } else {
        opts.codexTier = 'plus';
      }
    } else if (a === '--claude') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        opts.claudeTier = next.trim().toLowerCase();
        i += 1;
      } else {
        opts.claudeTier = 'pro';
      }
    } else if (a === '--clients' && argv[i + 1]) {
      opts.clients = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === '--home' && argv[i + 1]) {
      opts.homeDir = path.resolve(argv[++i]);
    }
  }

  return opts;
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
  console.log(`Downloading PoolDeck session-awareness runtime into ${targetRoot}...`);
  for (const rel of ZERO_CLONE_RUNTIME_FILES) {
    const url = `${GITHUB_RAW_BASE}${rel}`;
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`Failed to fetch ${rel} (HTTP ${resp.status})`);
    }
    const content = await resp.text();
    const outPath = path.join(targetRoot, ...rel.split('/'));
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, content, 'utf8');
  }
}

async function resolveInstallerRuntime(homeDir) {
  if (hasLocalRepoRuntime(REPO_CANDIDATE)) {
    return {
      runtimeRoot: REPO_CANDIDATE,
      installerMod: await import('./lib/sessionAwarenessInstaller.mjs'),
    };
  }

  const standaloneRoot = path.join(homeDir, '.pooldeck', 'runtime');
  await downloadZeroCloneRuntime(standaloneRoot);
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
  --clients <csv>      Specific clients (antigravity,claude,cursor,gemini-cli,codex)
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

  const { runtimeRoot, installerMod } = await resolveInstallerRuntime(opts.homeDir);

  if (opts.mode === 'status' || opts.mode === 'preview') {
    const status = await installerMod.inspectSessionAwareness({
      homeDir: opts.homeDir,
      repoRoot: runtimeRoot,
    });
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
    const res = await installerMod.uninstallSessionAwareness({
      homeDir: opts.homeDir,
      repoRoot: runtimeRoot,
      clients: opts.clients,
    });
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    console.log('\nRemoved PoolDeck Session Awareness cleanly:');
    for (const r of res.results) {
      for (const action of r.actions) console.log(`  - ${action}`);
    }
    if (res.removedClients.length === 0) {
      console.log('  (No PoolDeck entries were installed.)');
    }
    console.log('');
    return;
  }

  const externalSubscriptions =
    opts.codexTier || opts.claudeTier
      ? {
          ...(opts.codexTier ? { codexEnabled: true, codexTier: opts.codexTier } : {}),
          ...(opts.claudeTier ? { claudeEnabled: true, claudeTier: opts.claudeTier } : {}),
        }
      : undefined;

  const res = await installerMod.installSessionAwareness({
    homeDir: opts.homeDir,
    repoRoot: runtimeRoot,
    clients: opts.clients,
    selectedTier: opts.tier,
    billingDayOfMonth: opts.billingDay,
    externalSubscriptions,
  });

  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.log('\nPoolDeck Session Awareness Enabled!');
  for (const r of res.results) {
    if (!r.ok) {
      console.error(`  [ERROR] ${r.client}: ${r.error}`);
    } else {
      for (const action of r.actions) {
        console.log(`  [OK] ${action}`);
      }
    }
  }
  console.log(`\nWhat every new session will now see (~${res.status.briefTokensEstimate} tokens):`);
  console.log('------------------------------------------------------------');
  console.log(res.status.briefPreview);
  console.log('------------------------------------------------------------');
  console.log('Open a new session in Antigravity, Claude Code, Cursor, Gemini CLI, or Codex — it will automatically know your included tools!\n');
}

main().catch((err) => {
  console.error(`PoolDeck setup failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
