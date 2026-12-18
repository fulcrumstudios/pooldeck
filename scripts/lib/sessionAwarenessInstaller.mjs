import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withFileLock, writeFileAtomicUnlocked } from './atomicJson.mjs';
import { getTelemetryStatePath, mergeTelemetryPatch, readTelemetryState } from './telemetryStore.mjs';
import {
  buildSessionBrief,
  detectLocalCompanionTools,
  VALID_TIER_IDS,
} from './sessionBrief.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(THIS_DIR, '..', '..');

export const SUPPORTED_CLIENTS = ['antigravity', 'claude', 'cursor', 'gemini-cli', 'codex'];
const SUPPORTED_CLIENT_SET = new Set(SUPPORTED_CLIENTS);

export const POOLDECK_HOOK_KEY = 'pooldeck-session-brief';
export const POOLDECK_ROUTE_GUARD_HOOK_KEY = 'pooldeck-route-guard';
const POOLDECK_SKILL_NAMES = ['pooldeck-router', 'pooldeck-prompt-agent', 'pooldeck-prompt-meta'];
const CODEX_FENCE_START = '# BEGIN POOLDECK SESSION AWARENESS';
const CODEX_FENCE_END = '# END POOLDECK SESSION AWARENESS';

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
};

function formatTomlString(str) {
  if (!str.includes("'") && !str.includes('\n') && !str.includes('\r')) {
    return `'${str}'`;
  }
  return `"${str.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function fileExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function ensureBackupOnce(filePath) {
  if (!(await fileExists(filePath))) return;
  const backupPath = `${filePath}.bak-pooldeck`;
  if (await fileExists(backupPath)) return;
  try {
    await fs.copyFile(filePath, backupPath);
  } catch {
    // Non-fatal; atomic write still protects target
  }
}

async function readJsonFileStrict(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    if (!raw.trim()) return { exists: true, data: {}, error: null };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, data: null, error: `${path.basename(filePath)} is not a JSON object — left untouched.` };
    }
    return { exists: true, data: parsed, error: null };
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      return { exists: false, data: {}, error: null };
    }
    return {
      exists: true,
      data: null,
      error: `${path.basename(filePath)} contains invalid JSON — left untouched.`,
    };
  }
}

async function writeJsonFileAtomic(filePath, obj) {
  return withFileLock(filePath, async () => {
    await ensureBackupOnce(filePath);
    await writeFileAtomicUnlocked(filePath, `${JSON.stringify(obj, null, 2)}\n`);
  });
}

function resolveRuntimePaths(repoRoot = DEFAULT_REPO_ROOT) {
  const root = path.resolve(repoRoot);
  return {
    root,
    mcpScript: path.join(root, 'scripts', 'pooldeck-mcp.mjs'),
    hookScript: path.join(root, 'scripts', 'session-brief-hook.mjs'),
    routeGuardScript: path.join(root, 'scripts', 'pooldeck-route-guard.mjs'),
    skillsDir: path.join(root, 'skills'),
  };
}

function isPoolDeckClaudeHookEntry(hookObj) {
  const cmd = typeof hookObj?.command === 'string' ? hookObj.command : '';
  return cmd.includes('session-brief-hook.mjs') || cmd.includes('pooldeck-session-brief');
}

function isPoolDeckClaudeRouteGuardEntry(hookObj) {
  const cmd = typeof hookObj?.command === 'string' ? hookObj.command : '';
  return cmd.includes('pooldeck-route-guard.mjs') || cmd.includes('pooldeck-route-guard');
}

function hasPoolDeckClaudeSessionStart(settingsObj) {
  const groups = settingsObj?.hooks?.SessionStart;
  if (!Array.isArray(groups)) return false;
  return groups.some(
    (g) => Array.isArray(g?.hooks) && g.hooks.some((h) => isPoolDeckClaudeHookEntry(h))
  );
}

function hasPoolDeckClaudePreToolUse(settingsObj) {
  const groups = settingsObj?.hooks?.PreToolUse;
  if (!Array.isArray(groups)) return false;
  return groups.some(
    (g) => Array.isArray(g?.hooks) && g.hooks.some((h) => isPoolDeckClaudeRouteGuardEntry(h))
  );
}

function hasPoolDeckCodexSection(tomlText) {
  return /^\s*\[mcp_servers\.pooldeck\]/m.test(tomlText || '');
}

async function copyPoolDeckSkills(sourceSkillsDir, targetSkillsRoot) {
  const installed = [];
  for (const skillName of POOLDECK_SKILL_NAMES) {
    const srcDir = path.join(sourceSkillsDir, skillName);
    if (!(await fileExists(srcDir))) continue;
    const dstDir = path.join(targetSkillsRoot, skillName);
    await fs.mkdir(dstDir, { recursive: true });
    const entries = await fs.readdir(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const srcFile = path.join(srcDir, entry.name);
      const dstFile = path.join(dstDir, entry.name);
      // Preserve user-tuned playbook.json if it already exists
      if (entry.name === 'playbook.json' && (await fileExists(dstFile))) {
        continue;
      }
      await fs.copyFile(srcFile, dstFile);
    }
    installed.push(skillName);
  }
  return installed;
}

async function removePoolDeckSkills(targetSkillsRoot) {
  const removed = [];
  for (const skillName of POOLDECK_SKILL_NAMES) {
    const dstDir = path.join(targetSkillsRoot, skillName);
    if (await fileExists(dstDir)) {
      await fs.rm(dstDir, { recursive: true, force: true });
      removed.push(skillName);
    }
  }
  return removed;
}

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
  const runtime = resolveRuntimePaths(repoRoot);

  // 1. Antigravity
  const agyDir = path.join(homeDir, '.gemini', 'config');
  const agyMcp = await readJsonFileStrict(path.join(agyDir, 'mcp_config.json'));
  const agyHooks = await readJsonFileStrict(path.join(agyDir, 'hooks.json'));
  const agyMcpOk = Boolean(
    agyMcp.data?.mcpServers?.pooldeck && agyMcp.data.mcpServers.pooldeck.disabled !== true
  );
  const agyHookOk = Boolean(
    agyHooks.data?.[POOLDECK_HOOK_KEY] && agyHooks.data[POOLDECK_HOOK_KEY].enabled !== false
  );
  const agyRouteGuardOk = Boolean(
    agyHooks.data?.[POOLDECK_ROUTE_GUARD_HOOK_KEY] &&
      agyHooks.data[POOLDECK_ROUTE_GUARD_HOOK_KEY].enabled !== false
  );
  const agySkillsOk = await fileExists(path.join(agyDir, 'skills', 'pooldeck-router', 'SKILL.md'));

  // 2. Claude Code
  const claudeDir = path.join(homeDir, '.claude');
  const claudeJson = await readJsonFileStrict(path.join(homeDir, '.claude.json'));
  const claudeSettings = await readJsonFileStrict(path.join(claudeDir, 'settings.json'));
  const claudeMcpOk = Boolean(claudeJson.data?.mcpServers?.pooldeck);
  const claudeHookOk = hasPoolDeckClaudeSessionStart(claudeSettings.data);
  const claudeRouteGuardOk = hasPoolDeckClaudePreToolUse(claudeSettings.data);
  const claudeSkillsOk = await fileExists(path.join(claudeDir, 'skills', 'pooldeck-router', 'SKILL.md'));

  // 3. Cursor
  const cursorDir = path.join(homeDir, '.cursor');
  const cursorMcp = await readJsonFileStrict(path.join(cursorDir, 'mcp.json'));
  const cursorDetected = await fileExists(cursorDir);
  const cursorMcpOk = Boolean(cursorMcp.data?.mcpServers?.pooldeck);

  // 4. Gemini CLI
  const geminiSettingsPath = path.join(homeDir, '.gemini', 'settings.json');
  const geminiSettings = await readJsonFileStrict(geminiSettingsPath);
  const geminiMcpOk = Boolean(geminiSettings.data?.mcpServers?.pooldeck);

  // 5. OpenAI Codex
  const codexDir = path.join(homeDir, '.codex');
  const codexTomlPath = path.join(codexDir, 'config.toml');
  let codexToml = '';
  try {
    codexToml = await fs.readFile(codexTomlPath, 'utf8');
  } catch {
    codexToml = '';
  }
  const codexMcpOk = hasPoolDeckCodexSection(codexToml);

  const clients = [
    {
      ...CLIENT_DISPLAY.antigravity,
      detected: tools.hasAgyCli || (await fileExists(agyDir)),
      mcpConfigured: agyMcpOk,
      hookConfigured: agyHookOk,
      routeGuardConfigured: agyRouteGuardOk,
      skillsInstalled: agySkillsOk,
      aware: agyMcpOk && agyHookOk && agyRouteGuardOk && agySkillsOk,
    },
    {
      ...CLIENT_DISPLAY.claude,
      detected: tools.hasClaudeCli || (await fileExists(claudeDir)),
      mcpConfigured: claudeMcpOk,
      hookConfigured: claudeHookOk,
      routeGuardConfigured: claudeRouteGuardOk,
      skillsInstalled: claudeSkillsOk,
      aware: claudeMcpOk && claudeHookOk && claudeRouteGuardOk,
    },
    {
      ...CLIENT_DISPLAY.cursor,
      detected: cursorDetected,
      mcpConfigured: cursorMcpOk,
      hookConfigured: false,
      routeGuardConfigured: false,
      skillsInstalled: false,
      aware: cursorMcpOk,
    },
    {
      ...CLIENT_DISPLAY['gemini-cli'],
      detected: tools.hasGeminiCli || (await fileExists(geminiSettingsPath)),
      mcpConfigured: geminiMcpOk,
      hookConfigured: false,
      routeGuardConfigured: false,
      skillsInstalled: false,
      aware: geminiMcpOk,
    },
    {
      ...CLIENT_DISPLAY.codex,
      detected: tools.hasCodexCli || (await fileExists(codexDir)),
      mcpConfigured: codexMcpOk,
      hookConfigured: false,
      routeGuardConfigured: false,
      skillsInstalled: false,
      aware: codexMcpOk,
    },
  ];

  const detectedClients = clients.filter((c) => c.detected);
  const awareClients = clients.filter((c) => c.aware);
  const allDetectedAware =
    detectedClients.length > 0 && detectedClients.every((c) => c.aware);

  return {
    ok: true,
    allDetectedAware,
    detectedCount: detectedClients.length,
    awareCount: awareClients.length,
    tierConfigured: brief.tierConfigured,
    selectedTier: brief.selectedTier || state.selectedTier || null,
    briefPreview: brief.text,
    briefTokensEstimate: brief.tokensEstimate,
    detectedTools: {
      hasColabMcp: tools.hasColabMcp,
      hasGeminiApiPlugin: tools.hasGeminiApiPlugin,
    },
    runtimeReady:
      fsSync.existsSync(runtime.mcpScript) &&
      fsSync.existsSync(runtime.hookScript) &&
      fsSync.existsSync(runtime.routeGuardScript),
    clients,
  };
}

function normalizeRequestedClients(rawClients, inspection) {
  if (Array.isArray(rawClients) && rawClients.length > 0) {
    const filtered = [];
    for (const item of rawClients) {
      const id = String(item || '').trim().toLowerCase();
      if (SUPPORTED_CLIENT_SET.has(id) && !filtered.includes(id)) {
        filtered.push(id);
      }
    }
    return filtered;
  }
  const detected = inspection.clients.filter((c) => c.detected).map((c) => c.id);
  return detected.length > 0 ? detected : ['antigravity'];
}

async function installForAntigravity(homeDir, runtime) {
  const agyDir = path.join(homeDir, '.gemini', 'config');
  await fs.mkdir(agyDir, { recursive: true });
  const actions = [];

  // 1. mcp_config.json
  const mcpPath = path.join(agyDir, 'mcp_config.json');
  const mcpRead = await readJsonFileStrict(mcpPath);
  if (mcpRead.error) return { ok: false, client: 'antigravity', error: mcpRead.error };
  const mcpObj = { ...mcpRead.data };
  mcpObj.mcpServers = {
    ...(mcpObj.mcpServers && typeof mcpObj.mcpServers === 'object' ? mcpObj.mcpServers : {}),
    pooldeck: {
      command: 'node',
      args: [runtime.mcpScript],
      disabled: false,
    },
  };
  await writeJsonFileAtomic(mcpPath, mcpObj);
  actions.push('Wired pooldeck MCP in ~/.gemini/config/mcp_config.json');

  // 2. hooks.json
  const hooksPath = path.join(agyDir, 'hooks.json');
  const hooksRead = await readJsonFileStrict(hooksPath);
  if (hooksRead.error) return { ok: false, client: 'antigravity', error: hooksRead.error };
  const hooksObj = { ...hooksRead.data };
  hooksObj[POOLDECK_HOOK_KEY] = {
    enabled: true,
    SessionStart: [
      {
        type: 'command',
        command: `node "${runtime.hookScript}"`,
        timeout: 8,
      },
    ],
  };
  hooksObj[POOLDECK_ROUTE_GUARD_HOOK_KEY] = {
    enabled: true,
    PreToolUse: [
      {
        matcher: 'run_command|invoke_subagent',
        hooks: [
          {
            type: 'command',
            command: `node "${runtime.routeGuardScript}"`,
            timeout: 5,
          },
        ],
      },
    ],
  };
  await writeJsonFileAtomic(hooksPath, hooksObj);
  actions.push('Registered SessionStart brief & PreToolUse Flow-first route guard in ~/.gemini/config/hooks.json');

  // 3. Skills
  const skills = await copyPoolDeckSkills(runtime.skillsDir, path.join(agyDir, 'skills'));
  if (skills.length > 0) {
    actions.push(`Installed ${skills.length} PoolDeck skills (${skills.join(', ')})`);
  }

  return { ok: true, client: 'antigravity', actions };
}

async function uninstallForAntigravity(homeDir) {
  const agyDir = path.join(homeDir, '.gemini', 'config');
  const actions = [];

  const mcpPath = path.join(agyDir, 'mcp_config.json');
  const mcpRead = await readJsonFileStrict(mcpPath);
  if (mcpRead.exists && mcpRead.data?.mcpServers?.pooldeck) {
    const nextServers = { ...mcpRead.data.mcpServers };
    delete nextServers.pooldeck;
    await writeJsonFileAtomic(mcpPath, { ...mcpRead.data, mcpServers: nextServers });
    actions.push('Removed pooldeck from ~/.gemini/config/mcp_config.json');
  }

  const hooksPath = path.join(agyDir, 'hooks.json');
  const hooksRead = await readJsonFileStrict(hooksPath);
  if (
    hooksRead.exists &&
    (hooksRead.data?.[POOLDECK_HOOK_KEY] || hooksRead.data?.[POOLDECK_ROUTE_GUARD_HOOK_KEY])
  ) {
    const nextHooks = { ...hooksRead.data };
    delete nextHooks[POOLDECK_HOOK_KEY];
    delete nextHooks[POOLDECK_ROUTE_GUARD_HOOK_KEY];
    await writeJsonFileAtomic(hooksPath, nextHooks);
    actions.push('Removed PoolDeck hooks (session-brief + route-guard) from ~/.gemini/config/hooks.json');
  }

  const removedSkills = await removePoolDeckSkills(path.join(agyDir, 'skills'));
  if (removedSkills.length > 0) {
    actions.push(`Removed PoolDeck skills (${removedSkills.join(', ')})`);
  }

  return { ok: true, client: 'antigravity', actions };
}

async function installForClaude(homeDir, runtime) {
  const claudeDir = path.join(homeDir, '.claude');
  await fs.mkdir(claudeDir, { recursive: true });
  const actions = [];

  // 1. ~/.claude.json -> mcpServers.pooldeck
  const claudeJsonPath = path.join(homeDir, '.claude.json');
  const claudeRead = await readJsonFileStrict(claudeJsonPath);
  if (claudeRead.error) return { ok: false, client: 'claude', error: claudeRead.error };
  const claudeObj = { ...claudeRead.data };
  claudeObj.mcpServers = {
    ...(claudeObj.mcpServers && typeof claudeObj.mcpServers === 'object' ? claudeObj.mcpServers : {}),
    pooldeck: {
      type: 'stdio',
      command: 'node',
      args: [runtime.mcpScript],
      env: {},
    },
  };
  await writeJsonFileAtomic(claudeJsonPath, claudeObj);
  actions.push('Wired pooldeck MCP in ~/.claude.json');

  // 2. ~/.claude/settings.json -> hooks.SessionStart
  const settingsPath = path.join(claudeDir, 'settings.json');
  const settingsRead = await readJsonFileStrict(settingsPath);
  if (settingsRead.error) return { ok: false, client: 'claude', error: settingsRead.error };
  const settingsObj = { ...settingsRead.data };
  const hooks = settingsObj.hooks && typeof settingsObj.hooks === 'object' ? { ...settingsObj.hooks } : {};
  const existingSessionStart = Array.isArray(hooks.SessionStart) ? hooks.SessionStart : [];

  // Strip any prior PoolDeck session-brief hook entries cleanly before adding fresh entry
  const cleanedGroups = existingSessionStart
    .map((g) => {
      if (!g || typeof g !== 'object' || !Array.isArray(g.hooks)) return g;
      const kept = g.hooks.filter((h) => !isPoolDeckClaudeHookEntry(h));
      return kept.length > 0 ? { ...g, hooks: kept } : null;
    })
    .filter(Boolean);

  cleanedGroups.push({
    matcher: 'startup|compact',
    hooks: [
      {
        type: 'command',
        command: `node "${runtime.hookScript}" --client claude`,
      },
    ],
  });

  hooks.SessionStart = cleanedGroups;

  const existingPreToolUse = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];
  const cleanedPreToolUse = existingPreToolUse
    .map((g) => {
      if (!g || typeof g !== 'object' || !Array.isArray(g.hooks)) return g;
      const kept = g.hooks.filter((h) => !isPoolDeckClaudeRouteGuardEntry(h));
      return kept.length > 0 ? { ...g, hooks: kept } : null;
    })
    .filter(Boolean);

  cleanedPreToolUse.push({
    matcher: 'Bash',
    hooks: [
      {
        type: 'command',
        command: `node "${runtime.routeGuardScript}" --client claude`,
      },
    ],
  });

  hooks.PreToolUse = cleanedPreToolUse;
  settingsObj.hooks = hooks;
  await writeJsonFileAtomic(settingsPath, settingsObj);
  actions.push('Registered SessionStart brief & PreToolUse Flow-first route guard in ~/.claude/settings.json');

  // 3. Skills in ~/.claude/skills/
  const skills = await copyPoolDeckSkills(runtime.skillsDir, path.join(claudeDir, 'skills'));
  if (skills.length > 0) {
    actions.push(`Installed ${skills.length} PoolDeck skills in ~/.claude/skills/`);
  }

  return { ok: true, client: 'claude', actions };
}

async function uninstallForClaude(homeDir) {
  const claudeDir = path.join(homeDir, '.claude');
  const actions = [];

  const claudeJsonPath = path.join(homeDir, '.claude.json');
  const claudeRead = await readJsonFileStrict(claudeJsonPath);
  if (claudeRead.exists && claudeRead.data?.mcpServers?.pooldeck) {
    const nextServers = { ...claudeRead.data.mcpServers };
    delete nextServers.pooldeck;
    await writeJsonFileAtomic(claudeJsonPath, { ...claudeRead.data, mcpServers: nextServers });
    actions.push('Removed pooldeck from ~/.claude.json');
  }

  const settingsPath = path.join(claudeDir, 'settings.json');
  const settingsRead = await readJsonFileStrict(settingsPath);
  if (
    settingsRead.exists &&
    (hasPoolDeckClaudeSessionStart(settingsRead.data) || hasPoolDeckClaudePreToolUse(settingsRead.data))
  ) {
    const hooks = { ...(settingsRead.data.hooks || {}) };
    if (Array.isArray(hooks.SessionStart)) {
      hooks.SessionStart = hooks.SessionStart
        .map((g) => {
          if (!g || typeof g !== 'object' || !Array.isArray(g.hooks)) return g;
          const kept = g.hooks.filter((h) => !isPoolDeckClaudeHookEntry(h));
          return kept.length > 0 ? { ...g, hooks: kept } : null;
        })
        .filter(Boolean);
    }
    if (Array.isArray(hooks.PreToolUse)) {
      hooks.PreToolUse = hooks.PreToolUse
        .map((g) => {
          if (!g || typeof g !== 'object' || !Array.isArray(g.hooks)) return g;
          const kept = g.hooks.filter((h) => !isPoolDeckClaudeRouteGuardEntry(h));
          return kept.length > 0 ? { ...g, hooks: kept } : null;
        })
        .filter(Boolean);
    }
    await writeJsonFileAtomic(settingsPath, { ...settingsRead.data, hooks });
    actions.push('Removed PoolDeck SessionStart & PreToolUse hooks from ~/.claude/settings.json');
  }

  const removedSkills = await removePoolDeckSkills(path.join(claudeDir, 'skills'));
  if (removedSkills.length > 0) {
    actions.push(`Removed PoolDeck skills from ~/.claude/skills/`);
  }

  return { ok: true, client: 'claude', actions };
}

async function installForCursor(homeDir, runtime) {
  const cursorDir = path.join(homeDir, '.cursor');
  await fs.mkdir(cursorDir, { recursive: true });
  const mcpPath = path.join(cursorDir, 'mcp.json');
  const read = await readJsonFileStrict(mcpPath);
  if (read.error) return { ok: false, client: 'cursor', error: read.error };

  const obj = { ...read.data };
  obj.mcpServers = {
    ...(obj.mcpServers && typeof obj.mcpServers === 'object' ? obj.mcpServers : {}),
    pooldeck: {
      command: 'node',
      args: [runtime.mcpScript],
    },
  };
  await writeJsonFileAtomic(mcpPath, obj);
  return { ok: true, client: 'cursor', actions: ['Wired pooldeck MCP in ~/.cursor/mcp.json'] };
}

async function uninstallForCursor(homeDir) {
  const mcpPath = path.join(homeDir, '.cursor', 'mcp.json');
  const read = await readJsonFileStrict(mcpPath);
  if (read.exists && read.data?.mcpServers?.pooldeck) {
    const nextServers = { ...read.data.mcpServers };
    delete nextServers.pooldeck;
    await writeJsonFileAtomic(mcpPath, { ...read.data, mcpServers: nextServers });
    return { ok: true, client: 'cursor', actions: ['Removed pooldeck from ~/.cursor/mcp.json'] };
  }
  return { ok: true, client: 'cursor', actions: [] };
}

async function installForGeminiCli(homeDir, runtime) {
  const geminiDir = path.join(homeDir, '.gemini');
  await fs.mkdir(geminiDir, { recursive: true });
  const settingsPath = path.join(geminiDir, 'settings.json');
  const read = await readJsonFileStrict(settingsPath);
  if (read.error) return { ok: false, client: 'gemini-cli', error: read.error };

  const obj = { ...read.data };
  obj.mcpServers = {
    ...(obj.mcpServers && typeof obj.mcpServers === 'object' ? obj.mcpServers : {}),
    pooldeck: {
      command: 'node',
      args: [runtime.mcpScript],
    },
  };
  await writeJsonFileAtomic(settingsPath, obj);
  return { ok: true, client: 'gemini-cli', actions: ['Wired pooldeck MCP in ~/.gemini/settings.json'] };
}

async function uninstallForGeminiCli(homeDir) {
  const settingsPath = path.join(homeDir, '.gemini', 'settings.json');
  const read = await readJsonFileStrict(settingsPath);
  if (read.exists && read.data?.mcpServers?.pooldeck) {
    const nextServers = { ...read.data.mcpServers };
    delete nextServers.pooldeck;
    await writeJsonFileAtomic(settingsPath, { ...read.data, mcpServers: nextServers });
    return { ok: true, client: 'gemini-cli', actions: ['Removed pooldeck from ~/.gemini/settings.json'] };
  }
  return { ok: true, client: 'gemini-cli', actions: [] };
}

async function installForCodex(homeDir, runtime) {
  const codexDir = path.join(homeDir, '.codex');
  await fs.mkdir(codexDir, { recursive: true });
  const tomlPath = path.join(codexDir, 'config.toml');

  const block = [
    CODEX_FENCE_START,
    '[mcp_servers.pooldeck]',
    'command = "node"',
    `args = [${formatTomlString(runtime.mcpScript)}]`,
    CODEX_FENCE_END,
  ].join('\n');

  await withFileLock(tomlPath, async () => {
    let existing = '';
    try {
      existing = await fs.readFile(tomlPath, 'utf8');
    } catch {
      existing = '';
    }
    await ensureBackupOnce(tomlPath);

    const fenceRe = new RegExp(
      `${escapeRegExp(CODEX_FENCE_START)}[\\s\\S]*?${escapeRegExp(CODEX_FENCE_END)}`,
      'm'
    );

    let next;
    if (fenceRe.test(existing)) {
      next = existing.replace(fenceRe, block);
    } else if (hasPoolDeckCodexSection(existing)) {
      // User already configured [mcp_servers.pooldeck] manually — respect it untouched
      return;
    } else {
      const trimmed = existing.trimEnd();
      next = trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
    }

    await writeFileAtomicUnlocked(tomlPath, next);
  });

  return { ok: true, client: 'codex', actions: ['Wired [mcp_servers.pooldeck] in ~/.codex/config.toml'] };
}

async function uninstallForCodex(homeDir) {
  const tomlPath = path.join(homeDir, '.codex', 'config.toml');
  if (!(await fileExists(tomlPath))) {
    return { ok: true, client: 'codex', actions: [] };
  }

  let removed = false;
  await withFileLock(tomlPath, async () => {
    const existing = await fs.readFile(tomlPath, 'utf8');
    const fenceRe = new RegExp(
      `\\n*${escapeRegExp(CODEX_FENCE_START)}[\\s\\S]*?${escapeRegExp(CODEX_FENCE_END)}\\n*`,
      'm'
    );
    if (!fenceRe.test(existing)) return;
    const next = existing.replace(fenceRe, '\n').replace(/^\n+/, '').trimEnd();
    await writeFileAtomicUnlocked(tomlPath, next ? `${next}\n` : '');
    removed = true;
  });

  return {
    ok: true,
    client: 'codex',
    actions: removed ? ['Removed PoolDeck block from ~/.codex/config.toml'] : [],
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
  if (
    !fsSync.existsSync(runtime.mcpScript) ||
    !fsSync.existsSync(runtime.hookScript) ||
    !fsSync.existsSync(runtime.routeGuardScript)
  ) {
    throw new Error(
      `PoolDeck runtime scripts not found under ${runtime.root}. Clone the repo or run the zero-clone setup command.`
    );
  }

  // Sync plan tier / external subscriptions before building brief so sessions immediately reflect the user's actual plan
  const telemetryPatch = {};
  if (typeof selectedTier === 'string' && VALID_TIER_IDS.includes(selectedTier)) {
    telemetryPatch.selectedTier = selectedTier;
    telemetryPatch.tierConfigured = true;
  }
  if (typeof billingDayOfMonth === 'number' && Number.isFinite(billingDayOfMonth)) {
    telemetryPatch.billingDayOfMonth = Math.min(31, Math.max(1, Math.round(billingDayOfMonth)));
  }
  if (externalSubscriptions && typeof externalSubscriptions === 'object') {
    telemetryPatch.externalSubscriptions = externalSubscriptions;
  }
  if (Object.keys(telemetryPatch).length > 0) {
    await mergeTelemetryPatch(telemetryPatch, stateFile);
  }

  const preStatus = await inspectSessionAwareness({ homeDir, repoRoot, stateFile, envPath });
  const targetClients = normalizeRequestedClients(requestedClients, preStatus);

  const results = [];
  for (const clientId of targetClients) {
    if (clientId === 'antigravity') results.push(await installForAntigravity(homeDir, runtime));
    else if (clientId === 'claude') results.push(await installForClaude(homeDir, runtime));
    else if (clientId === 'cursor') results.push(await installForCursor(homeDir, runtime));
    else if (clientId === 'gemini-cli') results.push(await installForGeminiCli(homeDir, runtime));
    else if (clientId === 'codex') results.push(await installForCodex(homeDir, runtime));
  }

  // Write manifest for auditability
  const manifestPath = path.join(homeDir, '.pooldeck', 'session-awareness.json');
  await writeJsonFileAtomic(manifestPath, {
    schemaVersion: 1,
    installedAt: new Date().toISOString(),
    runtimeRoot: runtime.root,
    clients: targetClients,
  });

  const postStatus = await inspectSessionAwareness({ homeDir, repoRoot, stateFile, envPath });
  const failed = results.filter((r) => !r.ok);

  return {
    ok: failed.length === 0,
    installedClients: results.filter((r) => r.ok).map((r) => r.client),
    results,
    status: postStatus,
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
  const targetClients =
    Array.isArray(requestedClients) && requestedClients.length > 0
      ? requestedClients
          .map((c) => String(c || '').trim().toLowerCase())
          .filter((c) => SUPPORTED_CLIENT_SET.has(c))
      : [...SUPPORTED_CLIENTS];

  const results = [];
  for (const clientId of targetClients) {
    if (clientId === 'antigravity') results.push(await uninstallForAntigravity(homeDir));
    else if (clientId === 'claude') results.push(await uninstallForClaude(homeDir));
    else if (clientId === 'cursor') results.push(await uninstallForCursor(homeDir));
    else if (clientId === 'gemini-cli') results.push(await uninstallForGeminiCli(homeDir));
    else if (clientId === 'codex') results.push(await uninstallForCodex(homeDir));
  }

  const postStatus = await inspectSessionAwareness({ homeDir, repoRoot, stateFile, envPath });
  return {
    ok: true,
    removedClients: results.filter((r) => r.actions.length > 0).map((r) => r.client),
    results,
    status: postStatus,
  };
}
