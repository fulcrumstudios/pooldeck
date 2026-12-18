#!/usr/bin/env node
/**
 * PoolDeck PreToolUse Smart-Routing Guard Hook (Antigravity + Claude Code)
 *
 * Enforces PoolDeck's Flow-first routing so sessions never silently bypass open
 * expiring Google Flow credits (Nano Banana 3 Studio / Veo 3.1) to burn paid
 * `gemini-api image`/`video` billing or Antigravity Gemini weekly quota via
 * the older Nano Banana 2 `image-generator` subagent.
 *
 * Guarantees:
 *  - Zero external dependencies, pure Node ESM, ~10-15ms fast-path (no subprocesses).
 *  - Strictly read-only & secret-free (never reads API keys or credentials).
 *  - Fails open on malformed stdin or unexpected errors so normal coding never breaks.
 *  - Honors explicit user overrides (`lastUserInput` or `POOLDECK_ALLOW_PAID_MEDIA=1`),
 *    dry-runs/help flags, Free-tier accounts, and exhausted/depleted Flow pools.
 *
 * Hook usage (stdin JSON -> stdout JSON):
 *   node pooldeck-route-guard.mjs                  # Antigravity PreToolUse hook
 *   node pooldeck-route-guard.mjs --client claude  # Claude Code PreToolUse hook
 *
 * Manual test CLI:
 *   node pooldeck-route-guard.mjs --test-cmd "gemini-api image \"hero\" -m gemini-nano-banana-3"
 *   node pooldeck-route-guard.mjs --test-subagent image-generator
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateRouteGuard } from './lib/routeGuard.mjs';

function resolveStateFilePath() {
  const custom = process.env.POOLDECK_STATE_FILE?.trim();
  if (custom) return path.resolve(custom);
  return path.join(os.homedir(), '.pooldeck', 'live-state.json');
}

function readLocalStateSync(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function parseCliArgs(argv) {
  let client = 'antigravity';
  let testCmd = null;
  let testSubagent = null;
  let userInput = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--client' && argv[i + 1]) {
      client = String(argv[++i]).toLowerCase();
    } else if (arg === '--test-cmd' && argv[i + 1]) {
      testCmd = argv[++i];
    } else if (arg === '--test-subagent' && argv[i + 1]) {
      testSubagent = argv[++i];
    } else if (arg === '--user-input' && argv[i + 1]) {
      userInput = argv[++i];
    }
  }
  return { client, testCmd, testSubagent, userInput };
}

function emitAllow(client) {
  if (client !== 'claude') {
    process.stdout.write(`${JSON.stringify({ decision: 'allow' })}\n`);
  }
}

function emitDeny(client, reason) {
  if (client === 'claude') {
    process.stdout.write(
      `${JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: reason,
        },
      })}\n`
    );
  } else {
    process.stdout.write(`${JSON.stringify({ decision: 'deny', reason })}\n`);
  }
}

function main() {
  const { client, testCmd, testSubagent, userInput } = parseCliArgs(process.argv.slice(2));

  try {
    const state = readLocalStateSync(resolveStateFilePath());

    if (testCmd !== null || testSubagent !== null) {
      const syntheticPayload =
        testSubagent !== null
          ? {
              hookEventName: 'PreToolUse',
              lastUserInput: userInput,
              toolCall: { name: 'invoke_subagent', args: { TypeName: testSubagent } },
            }
          : client === 'claude'
            ? {
                hook_event_name: 'PreToolUse',
                tool_name: 'Bash',
                tool_input: { command: testCmd },
              }
            : {
                hookEventName: 'PreToolUse',
                lastUserInput: userInput,
                toolCall: { name: 'run_command', args: { CommandLine: testCmd } },
              };
      const verdict = evaluateRouteGuard(syntheticPayload, state, { client });
      process.stdout.write(`${JSON.stringify(verdict, null, 2)}\n`);
      return;
    }

    if (process.stdin.isTTY) {
      emitAllow(client);
      return;
    }

    let payload = null;
    try {
      const raw = fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '');
      if (!raw.trim()) {
        emitAllow(client);
        return;
      }
      payload = JSON.parse(raw);
    } catch {
      emitAllow(client);
      return;
    }

    const eventName = client === 'claude' ? payload?.hook_event_name : payload?.hookEventName;
    if (eventName && eventName !== 'PreToolUse') {
      emitAllow(client);
      return;
    }

    const verdict = evaluateRouteGuard(payload, state, { client });
    if (verdict.decision === 'deny' && verdict.reason) {
      emitDeny(client, verdict.reason);
    } else {
      emitAllow(client);
    }
  } catch {
    emitAllow(client);
  }
}

main();
