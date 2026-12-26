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
import { readStdinJsonSync, readTelemetryStateSync } from './lib/localState.mjs';
import { evaluateRouteGuard } from './lib/routeGuard.mjs';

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

function buildTestPayload({ client, testCmd, testSubagent, userInput }) {
  if (testSubagent !== null) {
    return { lastUserInput: userInput, toolCall: { name: 'invoke_subagent', args: { TypeName: testSubagent } } };
  }
  return client === 'claude'
    ? { tool_name: 'Bash', tool_input: { command: testCmd } }
    : { lastUserInput: userInput, toolCall: { name: 'run_command', args: { CommandLine: testCmd } } };
}

function emitAllow(client) {
  if (client !== 'claude') {
    process.stdout.write(`${JSON.stringify({ decision: 'allow' })}\n`);
  }
}

function emitDeny(client, reason) {
  const output =
    client === 'claude'
      ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
      : { decision: 'deny', reason };
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

function main() {
  const cliArgs = parseCliArgs(process.argv.slice(2));
  const { client } = cliArgs;

  try {
    if (cliArgs.testCmd !== null || cliArgs.testSubagent !== null) {
      const verdict = evaluateRouteGuard(buildTestPayload(cliArgs), () => readTelemetryStateSync(), { client });
      process.stdout.write(`${JSON.stringify(verdict, null, 2)}\n`);
      return;
    }

    const payload = readStdinJsonSync();
    const eventName = client === 'claude' ? payload?.hook_event_name : payload?.hookEventName;
    const guarded = payload && (!eventName || eventName === 'PreToolUse');
    const verdict = guarded ? evaluateRouteGuard(payload, () => readTelemetryStateSync(), { client }) : null;
    if (verdict?.decision === 'deny') emitDeny(client, verdict.reason);
    else emitAllow(client);
  } catch {
    emitAllow(client);
  }
}

main();
