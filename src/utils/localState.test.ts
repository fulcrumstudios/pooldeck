import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error ESM script module without TS declaration
import { writeFileAtomic } from '../../scripts/lib/atomicJson.mjs';
// @ts-expect-error ESM script module without TS declaration
import { ageTelemetryState, daysUntilBillingDay, getFlowCredits, TIER_CAPABILITY_SPECS } from '../../scripts/lib/planState.mjs';
// @ts-expect-error ESM script module without TS declaration
import { readTelemetryStateSync } from '../../scripts/lib/localState.mjs';
// @ts-expect-error ESM script module without TS declaration
import { mergeTelemetryPatch, readTelemetryState, scrubSecretsDeep } from '../../scripts/lib/telemetryStore.mjs';
import { PLAN_TIERS } from '../data/plans';

const NOW = new Date('2026-12-20T12:00:00.000Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();
const age = (state: Record<string, unknown>) => ageTelemetryState({ selectedTier: 'ai_ultra_20x', billingDayOfMonth: 15, ...state }, NOW);

let tmpDir: string;
let stateFile: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-local-state-'));
  stateFile = path.join(tmpDir, 'live-state.json');
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('plan specs shared with Node scripts', () => {
  it('match src/data/plans.ts for every tier', () => {
    const fromPlans = Object.fromEntries(
      Object.values(PLAN_TIERS).map(({ colabMonthlyCu, contextWindowLabel, ...plan }) => [
        plan.id,
        { ...plan, colabDefaultCu: colabMonthlyCu, contextWindowLabel: contextWindowLabel.replace(' tokens', '') },
      ])
    );
    expect(Object.keys(TIER_CAPABILITY_SPECS)).toEqual(Object.keys(fromPlans));
    for (const [id, spec] of Object.entries<Record<string, unknown>>(TIER_CAPABILITY_SPECS)) {
      const { notebookLmMaxSources: _sources, notebookLmCinematicVideo: _video, ...shared } = spec;
      expect(fromPlans[id]).toMatchObject(shared);
    }
  });

  it('counts down to billing days 29-31 on the last day of shorter months', () => {
    expect(daysUntilBillingDay(31, new Date(2027, 1, 20))).toBe(8);
    expect(daysUntilBillingDay(15, new Date(2026, 11, 15, 9))).toBe(31);
  });
});

describe('ageTelemetryState', () => {
  it('refills an elapsed 5h window up to the weekly headroom', () => {
    const { pools } = age({ pools: { 'claude-code': { primaryRemainingPct: 0, weeklyRemainingPct: 64, quotaObservedAt: hoursAgo(6) } } });
    expect(pools['claude-code'].primaryRemainingPct).toBe(64);
    expect(pools['claude-code'].weeklyRemainingPct).toBe(64);
  });

  it('keeps a reading taken after the stored reset time', () => {
    const { pools } = age({
      pools: { antigravity: { primaryRemainingPct: 12, weeklyRemainingPct: 70, exactPrimaryResetAt: hoursAgo(2), quotaObservedAt: hoursAgo(1) } },
    });
    expect(pools.antigravity.primaryRemainingPct).toBe(12);
  });

  it('resets both windows once the weekly reset has passed', () => {
    const { pools } = age({
      pools: { 'openai-codex': { primaryRemainingPct: 5, weeklyRemainingPct: 0, exactWeeklyResetAt: hoursAgo(1), quotaObservedAt: hoursAgo(20) } },
    });
    expect(pools['openai-codex']).toMatchObject({ primaryRemainingPct: 100, weeklyRemainingPct: 100, exactWeeklyResetAt: null });
  });

  it('does not invent a 5h refill for plans that only have a weekly Antigravity limit', () => {
    const { pools } = age({ selectedTier: 'free', pools: { antigravity: { primaryRemainingPct: 0, weeklyRemainingPct: 40, quotaObservedAt: hoursAgo(30) } } });
    expect(pools.antigravity.primaryRemainingPct).toBe(0);
  });

  it('zeroes monthly usage after the billing day but not within the cycle', () => {
    const flow = (lastUpdatedAt: string) => age({ pools: { 'google-flow': { used: 9000, limit: 25000, lastUpdatedAt } } });
    expect(getFlowCredits(flow('2026-12-10T12:00:00.000Z')).remaining).toBe(25000);
    expect(getFlowCredits(flow('2026-12-18T12:00:00.000Z')).remaining).toBe(16000);
  });

  it('drops depletion flags whose quota window has rolled over', () => {
    const flag = (flaggedAt: string) => ({ depleted: true, note: 'quota', flaggedAt, source: 'mcp_agent' });
    const { poolFlags } = age({
      pools: {
        'openai-codex': { primaryRemainingPct: 90, weeklyRemainingPct: 60, quotaObservedAt: hoursAgo(1) },
        'antigravity-partner': { primaryRemainingPct: 100, weeklyRemainingPct: 5, quotaObservedAt: hoursAgo(1) },
        'claude-code': { observedApiActivityUsd5h: 4, lastVerifiedAt: hoursAgo(1) },
      },
      poolFlags: {
        'google-flow': flag('2026-12-14T12:00:00.000Z'),
        jules: flag(hoursAgo(25)),
        'openai-codex': flag(hoursAgo(8)),
        'antigravity-partner': flag(hoursAgo(8)),
        'claude-code': flag(hoursAgo(8)),
        'gemini-app': flag(hoursAgo(2)),
        'cloud-credits': flag('2026-10-01T00:00:00.000Z'),
      },
    });
    // Still believable: weekly quota is nearly gone, the 5h window is still running, or it is a billing state.
    expect(Object.keys(poolFlags).sort()).toEqual(['antigravity-partner', 'cloud-credits', 'gemini-app']);
  });
});

describe('live-state.json safety', () => {
  const seeded = { selectedTier: 'ai_pro', tierConfigured: true, updatedAt: new Date().toISOString(), pools: { 'google-flow': { used: 40, limit: 1000, lastUpdatedAt: new Date().toISOString() } } };

  it('keeps the plan and pools when the file was saved with a UTF-8 BOM', async () => {
    await fs.writeFile(stateFile, `\uFEFF${JSON.stringify(seeded)}`);
    expect(readTelemetryStateSync(stateFile).selectedTier).toBe('ai_pro');
    const merged = await mergeTelemetryPatch({ agentLogs: [{ id: 'a', label: 'x' }] }, stateFile);
    expect(merged.selectedTier).toBe('ai_pro');
    expect(merged.pools['google-flow'].used).toBe(40);
  });

  it('sets a damaged file aside instead of overwriting it', async () => {
    const damaged = JSON.stringify(seeded).slice(0, 60);
    await fs.writeFile(stateFile, damaged);
    expect(readTelemetryStateSync(stateFile)).toBeNull();
    await mergeTelemetryPatch({ selectedTier: 'ai_plus' }, stateFile);
    const kept = (await fs.readdir(tmpDir)).find((name) => name.includes('.corrupt-'));
    expect(await fs.readFile(path.join(tmpDir, kept!), 'utf8')).toBe(damaged);
  });

  it('survives hand-edited shapes and ignores unusable patch values', async () => {
    await fs.writeFile(stateFile, JSON.stringify({ ...seeded, creditVault: null, poolFlags: 'x', pools: { ...seeded.pools, broken: 7 } }));
    const merged = await mergeTelemetryPatch(
      { selectedTier: 'constructor', creditVault: { activeBalanceUsd: 12 }, pools: JSON.parse('{"__proto__":{"used":1},"bad id":{"used":1}}') },
      stateFile
    );
    expect(merged.selectedTier).toBe('ai_pro');
    expect(merged.creditVault.activeBalanceUsd).toBe(12);
    expect(Object.keys(merged.pools)).toEqual(['google-flow']);
  });

  it('does not let a reading stamped in the future block every later one', async () => {
    await mergeTelemetryPatch({ pools: { 'openai-codex': { primaryRemainingPct: 3, lastUpdatedAt: '2099-01-01T00:00:00.000Z' } } }, stateFile);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const merged = await mergeTelemetryPatch({ pools: { 'openai-codex': { primaryRemainingPct: 88 } } }, stateFile);
    expect(merged.pools['openai-codex'].primaryRemainingPct).toBe(88);
  });

  it('ages percentages from their own sample time, not from later activity patches', async () => {
    const sampledAt = new Date(Date.now() - 6 * 3600_000).toISOString();
    await mergeTelemetryPatch({ pools: { 'claude-code': { primaryRemainingPct: 0, weeklyRemainingPct: 80, lastUpdatedAt: sampledAt } } }, stateFile);
    const merged = await mergeTelemetryPatch({ pools: { 'claude-code': { observedApiActivityUsd5h: 2 } } }, stateFile);
    expect(merged.pools['claude-code'].quotaObservedAt).toBe(sampledAt);
    expect(merged.pools['claude-code'].primaryRemainingPct).toBe(80);
  });

  it('keeps usage an agent logged on top of a verified reading when the web app echoes that reading back', async () => {
    const verifiedAt = new Date(Date.now() - 60 * 60_000).toISOString();
    const echo = {
      pools: {
        'google-flow': { used: 500, limit: 25000, verifiedSource: 'extension_live', lastVerifiedAt: verifiedAt, lastUpdatedAt: verifiedAt },
        antigravity: { primaryRemainingPct: 90, weeklyRemainingPct: 95, verifiedSource: 'agy_cli_live', lastVerifiedAt: verifiedAt, lastUpdatedAt: verifiedAt },
      },
    };
    await mergeTelemetryPatch(echo, stateFile);
    await mergeTelemetryPatch({ pools: { 'google-flow': { used: 600 }, antigravity: { primaryRemainingPct: 40 } } }, stateFile);
    const merged = await mergeTelemetryPatch(echo, stateFile);
    expect(merged.pools['google-flow'].used).toBe(600);
    expect(merged.pools.antigravity).toMatchObject({ primaryRemainingPct: 40, weeklyRemainingPct: 95 });
  });

  it.skipIf(process.platform === 'win32')('keeps a private file private when rewriting it', async () => {
    await fs.writeFile(stateFile, '{}', { mode: 0o600 });
    await writeFileAtomic(stateFile, '{"rewritten":true}');
    expect((await fs.stat(stateFile)).mode & 0o777).toBe(0o600);
  });

  it('redacts credential formats at any depth', () => {
    const secret = `sk-ant-api03-${'a'.repeat(40)}`;
    let nested: unknown = secret;
    for (let i = 0; i < 12; i += 1) nested = { nested };
    const scrubbed = JSON.stringify(
      scrubSecretsDeep({ note: `used ${secret}`, oauth: `ya29.${'b'.repeat(40)}`, nested, apiKey: 'hidden', plain: 'task-list-with-a-long-kebab-name' })
    );
    expect(scrubbed).not.toMatch(/sk-ant|ya29|hidden/);
    expect(scrubbed).toContain('task-list-with-a-long-kebab-name');
  });

  it('loses no updates when several processes write at once', async () => {
    const store = pathToFileURL(path.resolve('scripts/lib/telemetryStore.mjs')).href;
    const writer = (id: number) => `
      import { mergeTelemetryPatch } from ${JSON.stringify(store)};
      for (let i = 0; i < 6; i += 1) {
        await mergeTelemetryPatch((current) => ({
          pools: { 'google-flow': { used: (current.pools['google-flow']?.used ?? 0) + 10 } },
          agentLogs: [{ id: '${id}-' + i, label: 'clip', delta: 10 }],
        }), ${JSON.stringify(stateFile)});
      }`;
    await Promise.all([0, 1, 2, 3].map((id) => promisify(execFile)(process.execPath, ['--input-type=module', '-e', writer(id)])));
    const state = await readTelemetryState(stateFile);
    expect(state.agentLogs).toHaveLength(24);
    expect(state.pools['google-flow'].used).toBe(240);
    expect(await fs.readdir(tmpDir)).toEqual(['live-state.json']);
  }, 20_000);
});
