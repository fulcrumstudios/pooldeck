/**
 * Connects the AI clients on this machine to PoolDeck: MCP server, SessionStart brief, PreToolUse route guard, skills.
 * Only PoolDeck's own entries are added, refreshed, or removed. Everything else in a client's config is kept, and a
 * config that cannot be read or parsed is left untouched and reported.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonOrNull, readTextIfExists, withFileLock, writeFileAtomicUnlocked, writeJsonFileAtomic } from './atomicJson.mjs';
import { VALID_TIER_IDS } from './planState.mjs';
import { buildSessionBrief, detectLocalCompanionTools } from './sessionBrief.mjs';
import { getTelemetryStatePath, mergeTelemetryPatch, readTelemetryState } from './telemetryStore.mjs';

export { VALID_TIER_IDS };

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const CLIENT_DISPLAY = {
  antigravity: {
    id: 'antigravity',
    name: 'Antigravity',
    mechanisms: ['MCP Server', 'SessionStart Hook', 'PreToolUse Route Guard', '3 Skills'],
    detail: 'Injects your live plan brief at Turn 0, enforces Flow-first media routing, and wires pooldeck-mcp + skills.',
  },
  claude: {
    id: 'claude',
    name: 'Claude Code',
    mechanisms: ['MCP Server', 'SessionStart Hook', 'PreToolUse Route Guard', '3 Skills'],
    detail: 'Injects your live plan brief on startup & compact, enforces Flow-first media routing, and wires pooldeck-mcp.',
  },
  cursor: {
    id: 'cursor',
    name: 'Cursor',
    mechanisms: ['MCP Server + Instructions'],
    detail: 'Connects pooldeck-mcp with plan-aware initialize instructions.',
  },
  'gemini-cli': {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    mechanisms: ['MCP Server + Instructions'],
    detail: 'Connects pooldeck-mcp to ~/.gemini/settings.json.',
  },
  codex: {
    id: 'codex',
    name: 'OpenAI Codex',
    mechanisms: ['MCP Server + Instructions'],
    detail: 'Adds [mcp_servers.pooldeck] to ~/.codex/config.toml.',
  },
  grok: {
    id: 'grok',
    name: 'Grok Build',
    mechanisms: ['MCP Server + Instructions'],
    detail: 'Adds [mcp_servers.pooldeck] to ~/.grok/config.toml.',
  },
};
export const SUPPORTED_CLIENTS = Object.keys(CLIENT_DISPLAY);

// All paths are relative to the home directory.
const MCP_CONFIGS = {
  antigravity: { file: '.gemini/config/mcp_config.json', entry: { command: 'node', disabled: false } },
  claude: { file: '.claude.json', entry: { type: 'stdio', command: 'node', env: {} } },
  cursor: { file: '.cursor/mcp.json', entry: { command: 'node' } },
  'gemini-cli': { file: '.gemini/settings.json', entry: { command: 'node' } },
};
const AGY_HOOKS_FILE = '.gemini/config/hooks.json';
const CLAUDE_SETTINGS_FILE = '.claude/settings.json';
const TOML_MCP_CONFIGS = {
  codex: '.codex/config.toml',
  grok: '.grok/config.toml',
};
const MANIFEST_FILE = '.pooldeck/session-awareness.json';
const SKILLS_DIRS = { antigravity: '.gemini/config/skills', claude: '.claude/skills' };
const SKILL_NAMES = ['pooldeck-router', 'pooldeck-prompt-agent', 'pooldeck-prompt-meta'];

const AGY_BRIEF_HOOK = 'pooldeck-session-brief';
const AGY_GUARD_HOOK = 'pooldeck-route-guard';
const CLAUDE_BRIEF_RE = /session-brief-hook\.mjs|pooldeck-session-brief/;
const CLAUDE_GUARD_RE = /pooldeck-route-guard/;
const CODEX_FENCE_RE = /# BEGIN POOLDECK SESSION AWARENESS[\s\S]*?# END POOLDECK SESSION AWARENESS/;
const CODEX_TABLE_RE = /^\s*\[\s*mcp_servers\s*\.\s*(["']?)pooldeck\1\s*\]/m;

const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

function resolveRuntimePaths(repoRoot) {
  const root = path.resolve(repoRoot);
  return {
    root,
    mcpScript: path.join(root, 'scripts', 'pooldeck-mcp.mjs'),
    hookScript: path.join(root, 'scripts', 'session-brief-hook.mjs'),
    routeGuardScript: path.join(root, 'scripts', 'pooldeck-route-guard.mjs'),
    skillsDir: path.join(root, 'skills'),
  };
}

const isRuntimeReady = (runtime) =>
  [runtime.mcpScript, runtime.hookScript, runtime.routeGuardScript].every((script) => fsSync.existsSync(script));

// ---- Client config files ----

/**
 * Replaces a client config with `change(text)` while holding its lock, after a one-time backup. An unchanged config is
 * not rewritten, because running clients (Claude Code, Codex) keep writing to theirs.
 */
async function updateConfigText(homeDir, file, change) {
  const filePath = path.join(homeDir, file);
  const target = await fs.realpath(filePath).catch(() => filePath); // write through dotfile symlinks
  return withFileLock(target, async () => {
    const before = await readTextIfExists(target).catch((err) => {
      throw new Error(`${path.basename(file)} could not be read (${err.code ?? err.message}) — left untouched.`);
    });
    const after = change(before);
    if (after === before) return false;
    if (before !== null) {
      await fs.copyFile(target, `${filePath}.bak-pooldeck`, fs.constants.COPYFILE_EXCL).catch(() => {});
    }
    await writeFileAtomicUnlocked(target, after);
    return true;
  });
}

function parseConfig(text, fileName) {
  if (!text?.trim()) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${fileName} contains invalid JSON — left untouched.`);
  }
  if (asObject(parsed) !== parsed) throw new Error(`${fileName} is not a JSON object — left untouched.`);
  return parsed;
}

const updateJsonConfig = (homeDir, file, change) =>
  updateConfigText(homeDir, file, (text) => {
    const before = parseConfig(text, path.basename(file));
    const after = change(before);
    return JSON.stringify(after) === JSON.stringify(before) ? text : `${JSON.stringify(after, null, 2)}\n`;
  });

/** Taking a lock creates the config's folder, so clients that are not installed are skipped first. */
const removeFromConfig = async (homeDir, file, update, change) =>
  fsSync.existsSync(path.join(homeDir, file)) && update(homeDir, file, change);

// ---- PoolDeck's entries in each config ----

function withMcpServer(config, entry, mcpScript) {
  const servers = asObject(config.mcpServers);
  const customEnv = servers.pooldeck?.env; // e.g. a POOLDECK_STATE_FILE the user added
  return {
    ...config,
    mcpServers: { ...servers, pooldeck: { ...entry, args: [mcpScript], ...(customEnv ? { env: customEnv } : {}) } },
  };
}

function withoutMcpServer(config) {
  const { pooldeck, ...mcpServers } = asObject(config.mcpServers);
  return pooldeck ? { ...config, mcpServers } : config;
}

const withAgyHooks = (config, runtime) => ({
  ...config,
  [AGY_BRIEF_HOOK]: {
    enabled: true,
    SessionStart: [{ type: 'command', command: `node "${runtime.hookScript}"`, timeout: 8 }],
  },
  [AGY_GUARD_HOOK]: {
    enabled: true,
    PreToolUse: [
      {
        matcher: 'run_command|invoke_subagent',
        hooks: [{ type: 'command', command: `node "${runtime.routeGuardScript}"`, timeout: 5 }],
      },
    ],
  },
});

const withoutAgyHooks = ({ [AGY_BRIEF_HOOK]: _brief, [AGY_GUARD_HOOK]: _guard, ...config }) => config;

const hasClaudeHook = (groups, pattern) =>
  Array.isArray(groups) && groups.some((group) => Array.isArray(group?.hooks) && group.hooks.some((hook) => pattern.test(hook?.command)));

/** The groups of a Claude hook event without PoolDeck's own hooks; every other group is kept as it is. */
const withoutClaudeHook = (groups, pattern) =>
  (Array.isArray(groups) ? groups : []).flatMap((group) => {
    if (!hasClaudeHook([group], pattern)) return [group];
    const hooks = group.hooks.filter((hook) => !pattern.test(hook?.command));
    return hooks.length > 0 ? [{ ...group, hooks }] : [];
  });

function withClaudeHooks(settings, runtime) {
  const hooks = asObject(settings.hooks);
  const command = (script) => [{ type: 'command', command: `node "${script}" --client claude` }];
  return {
    ...settings,
    hooks: {
      ...hooks,
      SessionStart: [
        ...withoutClaudeHook(hooks.SessionStart, CLAUDE_BRIEF_RE),
        { matcher: 'startup|compact', hooks: command(runtime.hookScript) },
      ],
      PreToolUse: [
        ...withoutClaudeHook(hooks.PreToolUse, CLAUDE_GUARD_RE),
        { matcher: 'Bash|PowerShell', hooks: command(runtime.routeGuardScript) },
      ],
    },
  };
}

function withoutClaudeHooks(settings) {
  const hooks = { ...asObject(settings.hooks) };
  for (const [event, pattern] of [['SessionStart', CLAUDE_BRIEF_RE], ['PreToolUse', CLAUDE_GUARD_RE]]) {
    if (!hasClaudeHook(hooks[event], pattern)) continue;
    hooks[event] = withoutClaudeHook(hooks[event], pattern);
    if (hooks[event].length === 0) delete hooks[event];
  }
  return settings.hooks ? { ...settings, hooks } : settings;
}

function withCodexServer(toml, mcpScript) {
  const scriptPath = /['\r\n]/.test(mcpScript) ? JSON.stringify(mcpScript) : `'${mcpScript}'`;
  const block = [
    '# BEGIN POOLDECK SESSION AWARENESS',
    '[mcp_servers.pooldeck]',
    'command = "node"',
    `args = [${scriptPath}]`,
    '# END POOLDECK SESSION AWARENESS',
  ].join('\n');
  // A replacer function, because `$` in a path would otherwise be a replacement pattern.
  if (CODEX_FENCE_RE.test(toml ?? '')) return toml.replace(CODEX_FENCE_RE, () => block);
  if (CODEX_TABLE_RE.test(toml ?? '')) return toml; // configured by hand: theirs wins
  return toml?.trim() ? `${toml.trimEnd()}\n\n${block}\n` : `${block}\n`;
}

function withoutCodexServer(toml) {
  if (!CODEX_FENCE_RE.test(toml)) return toml;
  const kept = toml
    .split(CODEX_FENCE_RE)
    .map((part) => part.trim())
    .filter(Boolean);
  return kept.length > 0 ? `${kept.join('\n\n')}\n` : '';
}

async function installSkills(sourceDir, targetDir) {
  const installed = [];
  for (const name of SKILL_NAMES) {
    const from = path.join(sourceDir, name);
    if (!fsSync.existsSync(from)) continue;
    const to = path.join(targetDir, name);
    await fs.mkdir(to, { recursive: true });
    for (const entry of await fs.readdir(from, { withFileTypes: true })) {
      // A playbook that already exists may have been tuned by the user or the Meta Coach.
      const isTuned = entry.name === 'playbook.json' && fsSync.existsSync(path.join(to, entry.name));
      if (entry.isFile() && !isTuned) await fs.copyFile(path.join(from, entry.name), path.join(to, entry.name));
    }
    installed.push(name);
  }
  return installed;
}

async function removeSkills(targetDir) {
  const removed = SKILL_NAMES.filter((name) => fsSync.existsSync(path.join(targetDir, name)));
  await Promise.all(removed.map((name) => fs.rm(path.join(targetDir, name), { recursive: true, force: true })));
  return removed;
}

// ---- Install and uninstall, one client at a time ----

async function installClient(id, homeDir, runtime, actions) {
  if (Object.hasOwn(TOML_MCP_CONFIGS, id)) {
    const tomlFile = TOML_MCP_CONFIGS[id];
    await updateConfigText(homeDir, tomlFile, (toml) => withCodexServer(toml, runtime.mcpScript));
    actions.push(`Wired [mcp_servers.pooldeck] in ~/${tomlFile}`);
    return;
  }

  const { file, entry } = MCP_CONFIGS[id];
  await updateJsonConfig(homeDir, file, (config) => withMcpServer(config, entry, runtime.mcpScript));
  actions.push(`Wired pooldeck MCP in ~/${file}`);
  if (!SKILLS_DIRS[id]) return;

  const [hooksFile, withHooks] = id === 'claude' ? [CLAUDE_SETTINGS_FILE, withClaudeHooks] : [AGY_HOOKS_FILE, withAgyHooks];
  await updateJsonConfig(homeDir, hooksFile, (config) => withHooks(config, runtime));
  actions.push(`Registered SessionStart brief & PreToolUse Flow-first route guard in ~/${hooksFile}`);

  const skills = await installSkills(runtime.skillsDir, path.join(homeDir, SKILLS_DIRS[id]));
  if (skills.length > 0) actions.push(`Installed ${skills.length} PoolDeck skills (${skills.join(', ')}) in ~/${SKILLS_DIRS[id]}`);
}

async function uninstallClient(id, homeDir, _runtime, actions) {
  if (Object.hasOwn(TOML_MCP_CONFIGS, id)) {
    const tomlFile = TOML_MCP_CONFIGS[id];
    if (await removeFromConfig(homeDir, tomlFile, updateConfigText, withoutCodexServer)) {
      actions.push(`Removed PoolDeck block from ~/${tomlFile}`);
    }
    return;
  }

  const { file } = MCP_CONFIGS[id];
  if (await removeFromConfig(homeDir, file, updateJsonConfig, withoutMcpServer)) actions.push(`Removed pooldeck from ~/${file}`);
  if (!SKILLS_DIRS[id]) return;

  const [hooksFile, withoutHooks] =
    id === 'claude' ? [CLAUDE_SETTINGS_FILE, withoutClaudeHooks] : [AGY_HOOKS_FILE, withoutAgyHooks];
  if (await removeFromConfig(homeDir, hooksFile, updateJsonConfig, withoutHooks)) {
    actions.push(`Removed PoolDeck hooks (session-brief + route-guard) from ~/${hooksFile}`);
  }

  const skills = await removeSkills(path.join(homeDir, SKILLS_DIRS[id]));
  if (skills.length > 0) actions.push(`Removed PoolDeck skills (${skills.join(', ')}) from ~/${SKILLS_DIRS[id]}`);
}

/** Runs `step` per client. One client's broken config must not keep the others from being set up. */
async function forEachClient(ids, step, homeDir, runtime) {
  const results = [];
  for (const client of ids) {
    const actions = [];
    try {
      await step(client, homeDir, runtime, actions);
      results.push({ ok: true, client, actions });
    } catch (err) {
      results.push({ ok: false, client, actions, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

function pickClients(requested, fallback) {
  if (!Array.isArray(requested) || requested.length === 0) return fallback;
  const wanted = new Set(requested.map((id) => String(id ?? '').trim().toLowerCase()));
  return SUPPORTED_CLIENTS.filter((id) => wanted.has(id));
}

// ---- Public API ----

/**
 * Inspects local AI clients and builds a live preview of the Session Brief.
 * Strictly read-only and secret-free.
 */
export async function inspectSessionAwareness({
  homeDir = os.homedir(),
  repoRoot = DEFAULT_REPO_ROOT,
  stateFile = getTelemetryStatePath(),
  envPath,
} = {}) {
  const tools = detectLocalCompanionTools({ homeDir, envPath });
  const state = await readTelemetryState(stateFile);
  const brief = buildSessionBrief(state, { homeDir, detectedTools: tools });

  const exists = (file) => fsSync.existsSync(path.join(homeDir, file));
  const readConfig = async (file) => asObject(await readJsonOrNull(path.join(homeDir, file)));
  const agyHooks = await readConfig(AGY_HOOKS_FILE);
  const claudeHooks = asObject((await readConfig(CLAUDE_SETTINGS_FILE)).hooks);
  const tomlByClient = {
    codex: (await readTextIfExists(path.join(homeDir, TOML_MCP_CONFIGS.codex)).catch(() => null)) ?? '',
    grok: (await readTextIfExists(path.join(homeDir, TOML_MCP_CONFIGS.grok)).catch(() => null)) ?? '',
  };

  const isAgyHookOn = (key) => Boolean(agyHooks[key] && agyHooks[key].enabled !== false);
  const hooksByClient = {
    antigravity: { brief: isAgyHookOn(AGY_BRIEF_HOOK), guard: isAgyHookOn(AGY_GUARD_HOOK) },
    claude: {
      brief: hasClaudeHook(claudeHooks.SessionStart, CLAUDE_BRIEF_RE),
      guard: hasClaudeHook(claudeHooks.PreToolUse, CLAUDE_GUARD_RE),
    },
  };
  const detected = {
    antigravity: tools.hasAgyCli,
    claude: tools.hasClaudeCli,
    cursor: exists('.cursor'),
    'gemini-cli': tools.hasGeminiCli,
    codex: tools.hasCodexCli,
    grok: tools.hasGrokCli,
  };

  const clients = [];
  for (const id of SUPPORTED_CLIENTS) {
    const isTomlClient = Object.hasOwn(TOML_MCP_CONFIGS, id);
    const server = isTomlClient ? null : asObject((await readConfig(MCP_CONFIGS[id].file)).mcpServers).pooldeck;
    const mcpConfigured = isTomlClient ? CODEX_TABLE_RE.test(tomlByClient[id]) : Boolean(server && server.disabled !== true);
    const hooks = hooksByClient[id];
    const skillsInstalled = Boolean(SKILLS_DIRS[id]) && exists(`${SKILLS_DIRS[id]}/${SKILL_NAMES[0]}/SKILL.md`);
    clients.push({
      ...CLIENT_DISPLAY[id],
      detected: detected[id],
      mcpConfigured,
      hookConfigured: Boolean(hooks?.brief),
      routeGuardConfigured: Boolean(hooks?.guard),
      skillsInstalled,
      aware: mcpConfigured && (!hooks || (hooks.brief && hooks.guard)) && (id !== 'antigravity' || skillsInstalled),
    });
  }

  const detectedClients = clients.filter((c) => c.detected);
  return {
    ok: true,
    allDetectedAware: detectedClients.length > 0 && detectedClients.every((c) => c.aware),
    detectedCount: detectedClients.length,
    awareCount: clients.filter((c) => c.aware).length,
    tierConfigured: brief.tierConfigured,
    selectedTier: brief.selectedTier || state.selectedTier || null,
    briefPreview: brief.text,
    briefTokensEstimate: brief.tokensEstimate,
    detectedTools: {
      hasColabMcp: tools.hasColabMcp,
      hasGeminiApiPlugin: tools.hasGeminiApiPlugin,
    },
    runtimeReady: isRuntimeReady(resolveRuntimePaths(repoRoot)),
    clients,
  };
}

/**
 * Idempotently installs PoolDeck Session Awareness across requested (or auto-detected) clients.
 * Optionally updates selectedTier / billingDayOfMonth / externalSubscriptions in live-state.json first.
 */
export async function installSessionAwareness({
  homeDir = os.homedir(),
  repoRoot = DEFAULT_REPO_ROOT,
  stateFile = getTelemetryStatePath(),
  clients: requestedClients,
  selectedTier,
  billingDayOfMonth,
  externalSubscriptions,
  envPath,
} = {}) {
  const runtime = resolveRuntimePaths(repoRoot);
  if (!isRuntimeReady(runtime)) {
    throw new Error(
      `PoolDeck runtime scripts not found under ${runtime.root}. Clone the repo or run the zero-clone setup command.`
    );
  }

  // Sync plan tier / external subscriptions before building brief so sessions immediately reflect the user's actual plan
  const hasTierUpdate = VALID_TIER_IDS.includes(selectedTier);
  const hasBillingUpdate = typeof billingDayOfMonth === 'number' && Number.isFinite(billingDayOfMonth);
  const hasExternalUpdate = Boolean(externalSubscriptions && typeof externalSubscriptions === 'object');
  if (hasTierUpdate || hasBillingUpdate || hasExternalUpdate) {
    await mergeTelemetryPatch((current) => {
      const telemetryPatch = {};
      if (hasTierUpdate) {
        telemetryPatch.selectedTier = selectedTier;
        telemetryPatch.tierConfigured = true;
      }
      if (hasBillingUpdate) {
        telemetryPatch.billingDayOfMonth = Math.min(31, Math.max(1, Math.round(billingDayOfMonth)));
      }
      if (hasExternalUpdate) {
        telemetryPatch.externalSubscriptions = externalSubscriptions;
        const unhiddenPools = {};
        for (const [poolId, enabledKey] of [
          ['openai-codex', 'codexEnabled'],
          ['claude-code', 'claudeEnabled'],
          ['xai-grok', 'grokEnabled'],
        ]) {
          // Freshly enabling an external provider via setup clears stale browser-synced `visible: false`
          // without overriding an already-enabled provider that the user intentionally hid.
          if (
            externalSubscriptions[enabledKey] === true &&
            !current.externalSubscriptions?.[enabledKey] &&
            current.pools?.[poolId]?.visible === false
          ) {
            unhiddenPools[poolId] = { visible: true };
          }
        }
        if (Object.keys(unhiddenPools).length > 0) {
          telemetryPatch.pools = unhiddenPools;
        }
      }
      return telemetryPatch;
    }, stateFile);
  }

  const before = await inspectSessionAwareness({ homeDir, repoRoot, stateFile, envPath });
  const detected = before.clients.filter((c) => c.detected).map((c) => c.id);
  const targets = pickClients(requestedClients, detected.length > 0 ? detected : ['antigravity']);
  const results = await forEachClient(targets, installClient, homeDir, runtime);

  await writeJsonFileAtomic(path.join(homeDir, MANIFEST_FILE), {
    schemaVersion: 1,
    installedAt: new Date().toISOString(),
    runtimeRoot: runtime.root,
    clients: targets,
  });

  return {
    ok: results.every((r) => r.ok),
    installedClients: results.filter((r) => r.ok).map((r) => r.client),
    results,
    status: await inspectSessionAwareness({ homeDir, repoRoot, stateFile, envPath }),
  };
}

/**
 * Cleanly removes ONLY PoolDeck's MCP, SessionStart hook, and skill entries.
 * Never deletes user settings or ~/.pooldeck/live-state.json.
 */
export async function uninstallSessionAwareness({
  homeDir = os.homedir(),
  repoRoot = DEFAULT_REPO_ROOT,
  stateFile = getTelemetryStatePath(),
  clients: requestedClients,
  envPath,
} = {}) {
  const targets = pickClients(requestedClients, SUPPORTED_CLIENTS);
  const results = await forEachClient(targets, uninstallClient, homeDir, null);
  if (targets.length === SUPPORTED_CLIENTS.length) await fs.rm(path.join(homeDir, MANIFEST_FILE), { force: true });

  return {
    ok: results.every((r) => r.ok),
    removedClients: results.filter((r) => r.actions.length > 0).map((r) => r.client),
    results,
    status: await inspectSessionAwareness({ homeDir, repoRoot, stateFile, envPath }),
  };
}
