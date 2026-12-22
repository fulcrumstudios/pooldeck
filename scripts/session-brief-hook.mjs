#!/usr/bin/env node
/**
 * PoolDeck SessionStart Capability Brief Hook (Antigravity + Claude Code)
 *
 * Injects a compact (~90-140 token), tier-accurate summary of the tools already
 * included in the user's AI subscription(s) at the start of every session so
 * agents never fall back to sub-par generic workflows when better included tools
 * (Google Flow, Colab GPU, AI Studio credits, NotebookLM, AGY Claude/GPT, Codex, etc.)
 * are already available.
 *
 * Guarantees:
 *  - Zero external dependencies, pure Node ESM, ~10-20ms fast-path (no subprocesses).
 *  - Strictly read-only & secret-free (never reads API keys, auth.json, or credentials).
 *  - Always fails open so a hook error can never block a user session.
 *
 * Usage:
 *   node session-brief-hook.mjs                    # Antigravity SessionStart hook (JSON)
 *   node session-brief-hook.mjs --client claude    # Claude Code SessionStart hook (plain text)
 *   node session-brief-hook.mjs --preview          # Print the live brief to stdout
 */
import os from 'node:os';
import path from 'node:path';
import { readStdinJsonSync, readTelemetryStateSync } from './lib/localState.mjs';
import { buildSessionBrief } from './lib/sessionBrief.mjs';

function parseCliArgs(argv) {
  let client = 'antigravity';
  let preview = false;
  let asJson = false;
  let homeDir = os.homedir();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--client' && argv[i + 1]) {
      client = String(argv[i + 1]).toLowerCase();
      i += 1;
    } else if (arg === '--preview' || arg === '--text') {
      preview = true;
    } else if (arg === '--json') {
      asJson = true;
    } else if (arg === '--home' && argv[i + 1]) {
      homeDir = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { client, preview, asJson, homeDir };
}

function emitEmpty(client) {
  if (client !== 'claude') {
    process.stdout.write('{}\n');
  }
}

function main() {
  const { client, preview, asJson, homeDir } = parseCliArgs(process.argv.slice(2));

  try {
    if (preview || client === 'text') {
      const brief = buildSessionBrief(readTelemetryStateSync(), { homeDir });
      process.stdout.write(asJson ? `${JSON.stringify(brief, null, 2)}\n` : `${brief.text}\n`);
      return;
    }

    const payload = readStdinJsonSync();
    const eventName = client === 'claude' ? payload?.hook_event_name : payload?.hookEventName;
    if (eventName && eventName !== 'SessionStart') {
      emitEmpty(client);
      return;
    }

    const { text } = buildSessionBrief(readTelemetryStateSync(), { homeDir });
    if (client === 'claude') {
      process.stdout.write(`${text}\n`);
    } else {
      // Antigravity SessionStart JSON contract (strict camelCase protojson)
      process.stdout.write(`${JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] })}\n`);
    }
  } catch {
    emitEmpty(client);
  }
}

main();
