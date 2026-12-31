import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error ESM script module without TS declaration
import { clearPoolFlags, isStalePoolPatch, mergeTelemetryPatch, readTelemetryState, writeTelemetryStateAtomic } from '../../scripts/lib/telemetryStore.mjs';
// @ts-expect-error ESM script module without TS declaration
import { withFileLock } from '../../scripts/lib/atomicJson.mjs';

let tmpDir: string;
let stateFile: string;

const CLI_AT = '2026-12-11T12:00:00.000Z';

beforeEach(async () => {
  // Stored readings age with the clock, so pin it to the moment these scenarios describe.
  vi.setSystemTime('2026-12-11T14:00:00.000Z');
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-telemetry-'));
  stateFile = path.join(tmpDir, 'live-state.json');
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function seedLiveCliPool() {
  await mergeTelemetryPatch(
    {
      pools: {
        antigravity: {
          primaryRemainingPct: 40,
          weeklyRemainingPct: 60,
          verifiedSource: 'agy_cli_live',
          lastVerifiedAt: CLI_AT,
          lastUpdatedAt: CLI_AT,
        },
      },
    },
    stateFile
  );
}

describe('telemetryStore freshness-based merge', () => {
  it('ignores a stale browser/DOM patch sampled before the live CLI reading (but keeps its metadata)', async () => {
    await seedLiveCliPool();
    const merged = await mergeTelemetryPatch(
      {
        pools: {
          antigravity: {
            name: 'Antigravity · Gemini Models',
            primaryRemainingPct: 95,
            weeklyRemainingPct: 99,
            verifiedSource: 'extension_live',
            lastVerifiedAt: '2026-12-11T10:00:00.000Z',
            lastUpdatedAt: '2026-12-11T10:00:00.000Z',
          },
        },
      },
      stateFile
    );
    expect(merged.pools.antigravity.primaryRemainingPct).toBe(40);
    expect(merged.pools.antigravity.weeklyRemainingPct).toBe(60);
    expect(merged.pools.antigravity.verifiedSource).toBe('agy_cli_live');
    expect(merged.pools.antigravity.lastVerifiedAt).toBe(CLI_AT);
    expect(merged.pools.antigravity.name).toBe('Antigravity · Gemini Models');
  });

  it('lets a same-timestamp web echo lose to the authoritative CLI source', async () => {
    await seedLiveCliPool();
    const merged = await mergeTelemetryPatch(
      {
        pools: {
          antigravity: {
            primaryRemainingPct: 10,
            verifiedSource: 'mcp_bridge',
            lastVerifiedAt: CLI_AT,
            lastUpdatedAt: CLI_AT,
          },
        },
      },
      stateFile
    );
    expect(merged.pools.antigravity.primaryRemainingPct).toBe(40);
  });

  it('applies a genuinely fresher observation from any source', async () => {
    await seedLiveCliPool();
    const later = '2026-12-11T13:00:00.000Z';
    const merged = await mergeTelemetryPatch(
      {
        pools: {
          antigravity: {
            primaryRemainingPct: 5,
            verifiedSource: 'extension_live',
            lastVerifiedAt: later,
            lastUpdatedAt: later,
          },
        },
      },
      stateFile
    );
    expect(merged.pools.antigravity.primaryRemainingPct).toBe(5);
    expect(merged.pools.antigravity.verifiedSource).toBe('extension_live');
  });

  it('treats an untimestamped MCP log patch as "now" (fresh)', async () => {
    await seedLiveCliPool();
    const merged = await mergeTelemetryPatch({ pools: { antigravity: { primaryRemainingPct: 30 } } }, stateFile);
    expect(merged.pools.antigravity.primaryRemainingPct).toBe(30);
  });

  it('times a newer manual (unverified) edit by lastUpdatedAt even if lastVerifiedAt is old', async () => {
    await seedLiveCliPool();
    const merged = await mergeTelemetryPatch(
      {
        pools: {
          antigravity: {
            primaryRemainingPct: 22,
            verifiedSource: null,
            lastVerifiedAt: '2026-12-11T09:00:00.000Z',
            lastUpdatedAt: '2026-12-11T12:30:00.000Z',
          },
        },
      },
      stateFile
    );
    expect(merged.pools.antigravity.primaryRemainingPct).toBe(22);
  });

  it('isStalePoolPatch compares sample times, then source precedence on ties', () => {
    const cli = { verifiedSource: 'codex_local_live', lastVerifiedAt: CLI_AT };
    expect(isStalePoolPatch(cli, { verifiedSource: 'extension_live', lastVerifiedAt: '2026-12-11T11:00:00Z' })).toBe(true);
    expect(isStalePoolPatch(cli, { verifiedSource: 'extension_live', lastVerifiedAt: CLI_AT })).toBe(true);
    expect(isStalePoolPatch(cli, { verifiedSource: 'codex_local_live', lastVerifiedAt: CLI_AT })).toBe(false);
    expect(isStalePoolPatch(cli, { verifiedSource: 'extension_live', lastVerifiedAt: '2026-12-11T12:30:00Z' })).toBe(false);
    expect(isStalePoolPatch({}, { lastVerifiedAt: '2020-01-01T00:00:00Z' })).toBe(false);
  });

  it('merges Claude local activity counters without clobbering extension_live subscription %', async () => {
    await mergeTelemetryPatch(
      {
        pools: {
          'claude-code': {
            primaryRemainingPct: 100,
            weeklyRemainingPct: 100,
            verifiedSource: 'extension_live',
            lastVerifiedAt: '2026-12-11T12:00:00.000Z',
            lastUpdatedAt: '2026-12-11T12:00:00.000Z',
          },
        },
      },
      stateFile
    );
    const merged = await mergeTelemetryPatch(
      {
        pools: {
          'claude-code': {
            observedApiActivityUsd7d: 14.5,
            recentSessions24h: 4,
            verifiedSource: 'claude_local_activity',
            lastVerifiedAt: '2026-12-11T12:30:00.000Z',
            lastUpdatedAt: '2026-12-11T12:30:00.000Z',
          },
        },
      },
      stateFile
    );
    expect(merged.pools['claude-code'].verifiedSource).toBe('extension_live');
    expect(merged.pools['claude-code'].primaryRemainingPct).toBe(100);
    expect(merged.pools['claude-code'].weeklyRemainingPct).toBe(100);
    expect(merged.pools['claude-code'].observedApiActivityUsd7d).toBe(14.5);
    expect(merged.pools['claude-code'].recentSessions24h).toBe(4);
    expect(merged.pools['claude-code'].lastVerifiedAt).toBe('2026-12-11T12:00:00.000Z');
  });
});

describe('telemetryStore pool flag clearing', () => {
  const flag = { depleted: true, note: '402 prepay depleted', flaggedAt: CLI_AT, source: 'mcp_agent' };

  it('clears flags via null, { depleted: false }, and clearPoolFlags()', async () => {
    await mergeTelemetryPatch({ poolFlags: { a: flag, b: flag, c: flag, d: flag } }, stateFile);

    let state = await mergeTelemetryPatch({ poolFlags: { a: null, b: { depleted: false } } }, stateFile);
    expect(Object.keys(state.poolFlags).sort()).toEqual(['c', 'd']);

    state = await clearPoolFlags(['c'], stateFile);
    expect(Object.keys(state.poolFlags)).toEqual(['d']);
    expect(state.poolFlags.d.depleted).toBe(true);

    const reread = await readTelemetryState(stateFile);
    expect(Object.keys(reread.poolFlags)).toEqual(['d']);
  });
});

describe('telemetryStore atomic writes', () => {
  it('serializes concurrent merges without lost updates or leftover temp files', async () => {
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        mergeTelemetryPatch(
          { agentLogs: [{ id: `log-${i}`, timestamp: CLI_AT, poolId: 'jules', label: `l${i}`, delta: 1 }] },
          stateFile
        )
      )
    );
    const state = await readTelemetryState(stateFile);
    expect(state.agentLogs).toHaveLength(12);
    const leftovers = (await fs.readdir(tmpDir)).filter((f) => f.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
  });

  it('retries transient Windows EPERM/EBUSY rename failures, then succeeds', async () => {
    const realRename = fs.rename.bind(fs);
    let failures = 0;
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (failures < 2) {
        failures += 1;
        throw Object.assign(new Error('locked'), { code: failures === 1 ? 'EPERM' : 'EBUSY' });
      }
      return realRename(from, to);
    });
    await writeTelemetryStateAtomic({ schemaVersion: 2, pools: {} }, stateFile);
    expect(failures).toBe(2);
    expect(JSON.parse(await fs.readFile(stateFile, 'utf8')).schemaVersion).toBe(2);
  });

  it('gives up on persistent errors and removes its temp file', async () => {
    vi.spyOn(fs, 'rename').mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }));
    await expect(writeTelemetryStateAtomic({ pools: {} }, stateFile)).rejects.toThrow('denied');
    const leftovers = (await fs.readdir(tmpDir)).filter((f) => f.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
  });

  it('withFileLock runs tasks for the same file strictly in order', async () => {
    const order: number[] = [];
    await Promise.all([
      withFileLock(stateFile, async () => {
        await new Promise((r) => setTimeout(r, 30));
        order.push(1);
      }),
      withFileLock(stateFile, async () => {
        order.push(2);
      }),
    ]);
    expect(order).toEqual([1, 2]);
  });
});

describe('telemetryStore measurement times', () => {
  const minutes = (n: number) => new Date(Date.parse(CLI_AT) + n * 60_000).toISOString();

  it('goes by when stored numbers were measured, not by when something else about the pool changed', async () => {
    const reading = (at: string, pct: number) => ({ pools: { 'openai-codex': { primaryRemainingPct: pct, lastUpdatedAt: at } } });
    await mergeTelemetryPatch(reading(CLI_AT, 80), stateFile);
    // The web app describes the pool an hour later without having measured it.
    await mergeTelemetryPatch({ pools: { 'openai-codex': { name: 'Codex', limit: 100, lastUpdatedAt: minutes(60) } } }, stateFile);

    const state = await mergeTelemetryPatch(reading(minutes(30), 55), stateFile);
    expect(state.pools['openai-codex']).toMatchObject({ name: 'Codex', primaryRemainingPct: 55, quotaObservedAt: minutes(30) });
  });

  it('takes the limit of a new plan even when its own numbers are older', async () => {
    await mergeTelemetryPatch({ pools: { 'google-flow': { used: 528, limit: 1000, lastUpdatedAt: minutes(10) } } }, stateFile);
    const state = await mergeTelemetryPatch({ pools: { 'google-flow': { used: 0, limit: 25_000, lastUpdatedAt: CLI_AT } } }, stateFile);
    expect(state.pools['google-flow']).toMatchObject({ used: 528, limit: 25_000, quotaObservedAt: minutes(10) });
  });
});
