/**
 * Runs the user's AI CLIs (`agy`, `codex`, `claude`) as short-lived children: inside `os.tmpdir()`, without metered API
 * keys in their environment, with bounded output, and with the whole process tree killed on timeout.
 */
import { execFile, spawn } from 'node:child_process';
import os from 'node:os';

export const AGY_BIN = process.platform === 'win32' ? 'agy.exe' : 'agy';
const METERED_API_KEY_VARS = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY'];
const MAX_STDOUT_CHARS = 4 * 1024 * 1024;
const MAX_STDERR_CHARS = 512 * 1024;

export function buildSubscriptionCliEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  for (const key of METERED_API_KEY_VARS) delete env[key];
  return env;
}

function killProcessTree(child) {
  const fallbackKill = () => { try { child.kill(); } catch { /* exited */ } };
  if (process.platform !== 'win32' || !child.pid) return fallbackKill();
  execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, (err) => {
    if (err && child.exitCode === null) fallbackKill();
  });
}

/**
 * Resolves with trimmed stdout, or rejects on a non-zero exit, a spawn failure, or the timeout. `.cmd` shims need a
 * shell on Windows, so `staticArgs` must never contain user text for them; pass that through `stdinText`.
 */
export function spawnStaticCli(bin, staticArgs, { stdinText = null, timeoutMs = 110_000, env = buildSubscriptionCliEnv() } = {}) {
  return new Promise((resolve, reject) => {
    const needsCmdShell = process.platform === 'win32' && /\.cmd$/i.test(bin);
    const options = { cwd: os.tmpdir(), env, windowsHide: true, shell: needsCmdShell, stdio: ['pipe', 'pipe', 'pipe'] };
    let child;
    try {
      child = needsCmdShell ? spawn([bin, ...staticArgs].join(' '), [], options) : spawn(bin, staticArgs, options);
    } catch (err) {
      return reject(err);
    }

    let stdout = '', stderr = '';
    const timer = setTimeout(() => {
      killProcessTree(child);
      reject(new Error(`${bin} timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    // Decode as a stream: a multi-byte character can straddle two chunks.
    child.stdout.setEncoding('utf8').on('data', (text) => { if (stdout.length < MAX_STDOUT_CHARS) stdout += text; });
    child.stderr.setEncoding('utf8').on('data', (text) => { if (stderr.length < MAX_STDERR_CHARS) stderr += text; });
    child.stdin.on('error', () => {}); // a CLI that exits before reading its prompt; `close` reports why
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve(stdout.trim());
      const message = (stderr || stdout || `${bin} exited with code ${code}`).trim();
      reject(new Error(message.length > 340 ? `...${message.slice(-340)}` : message));
    });
    child.stdin.end(stdinText ?? undefined);
  });
}
