// @vitest-environment node
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let home: string;

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-setup-test-'));
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

function run(script: string, args: string[] = [], stdin = ''): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      POOLDECK_STATE_FILE: '',
      POOLDECK_DISABLE_LIVE_AGY: '1',
      POOLDECK_DISABLE_LOCAL_PROVIDERS: '1',
    };
    const child = spawn(process.execPath, [script, ...args], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += String(chunk)));
    child.stderr.on('data', (chunk) => (stderr += String(chunk)));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
  });
}

describe('setup-session-awareness.mjs', () => {
  it('ships a zero-clone runtime whose MCP server, bridge, and hooks can load every module', async () => {
    const setup = await fs.readFile('scripts/setup-session-awareness.mjs', 'utf8');
    const files = [...setup.matchAll(/^ {2}'([\w./-]+\/[\w./-]+)',\r?$/gm)].map((m) => m[1]);
    expect(files).toContain('scripts/agy-bridge.mjs');

    const missing: string[] = [];
    for (const file of files.filter((name) => name.endsWith('.mjs'))) {
      const source = await fs.readFile(file, 'utf8');
      for (const [, specifier] of source.matchAll(/(?:from|URL\() ?'(\.[^']+)'/g)) {
        const target = path.posix.join(path.posix.dirname(file), specifier);
        if (!files.includes(target)) missing.push(`${file} -> ${target}`);
      }
    }
    expect(missing).toEqual([]);

    const runtime = path.join(home, 'runtime');
    for (const file of files) {
      await fs.mkdir(path.dirname(path.join(runtime, file)), { recursive: true });
      await fs.copyFile(file, path.join(runtime, file));
    }
    const mcp = await run(path.join(runtime, 'scripts/pooldeck-mcp.mjs'), [], '{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
    expect(mcp.stderr).toBe('');
    expect(JSON.parse(mcp.stdout)).toMatchObject({ id: 1, result: {} });
  });

  it.each([
    [['--tier', 'ultra'], 'free, ai_plus, ai_pro, ai_ultra_5x, ai_ultra_20x'],
    [['--billing-day', '45'], 'from 1 to 31'],
    [['--claude', 'max'], 'pro, max_5x, max_20x'],
    [['--clients', 'cursor,windsurf'], 'antigravity, claude, cursor, gemini-cli, codex'],
    [['--teir', 'ai_pro'], 'Unknown option --teir'],
    [['--tier'], '--tier needs a value'],
  ])('refuses %j instead of installing with the wrong plan', async (args, message) => {
    const res = await run('scripts/setup-session-awareness.mjs', args);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain(message);
    expect(await fs.readdir(home)).toEqual([]);
  });

  it('keeps `--home` a sandbox: configs and plan land there, and a failed client sets the exit code', async () => {
    const sandbox = path.join(home, 'sandbox');
    await fs.mkdir(path.join(sandbox, '.cursor'), { recursive: true });
    const args = ['--home', sandbox, '--tier', 'ai_pro', '--clients', 'cursor', '--json'];

    const installed = await run('scripts/setup-session-awareness.mjs', args);
    expect(installed.code).toBe(0);
    expect(JSON.parse(installed.stdout)).toMatchObject({ ok: true, installedClients: ['cursor'], status: { selectedTier: 'ai_pro' } });
    expect(await fs.readdir(home)).toEqual(['sandbox']);

    await fs.writeFile(path.join(sandbox, '.cursor', 'mcp.json'), '{ broken');
    const failed = await run('scripts/setup-session-awareness.mjs', args);
    expect(failed.code).toBe(1);
    expect(JSON.parse(failed.stdout).results[0].error).toContain('invalid JSON');
  });
});
