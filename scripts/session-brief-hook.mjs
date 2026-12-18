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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSessionBrief } from './lib/sessionBrief.mjs';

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
    const state = readLocalStateSync(resolveStateFilePath());
    const brief = buildSessionBrief(state, { homeDir });

    if (preview || client === 'text') {
      if (asJson) {
        process.stdout.write(`${JSON.stringify(brief, null, 2)}\n`);
      } else {
        process.stdout.write(`${brief.text}\n`);
      }
      return;
    }

    // Read stdin payload when invoked as a lifecycle hook
    let payload = null;
    if (!process.stdin.isTTY) {
      try {
        const raw = fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '');
        if (raw.trim()) {
          payload = JSON.parse(raw);
        }
      } catch {
        // Malformed stdin — fail open quietly
        emitEmpty(client);
        return;
      }
    }

    if (client === 'claude') {
      const eventName = payload?.hook_event_name || 'SessionStart';
      if (eventName !== 'SessionStart') return;
      process.stdout.write(`${brief.text}\n`);
      return;
    }

    // Antigravity SessionStart JSON contract (strict camelCase protojson)
    const eventName = payload?.hookEventName || 'SessionStart';
    if (eventName !== 'SessionStart') {
      process.stdout.write('{}\n');
      return;
    }

    process.stdout.write(
      `${JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: brief.text,
            },
          },
        ],
      })}\n`
    );
  } catch {
    emitEmpty(client);
  }
}

main();
