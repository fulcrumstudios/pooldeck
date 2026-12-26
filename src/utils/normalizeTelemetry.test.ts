// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error ESM script module without TS declaration
import { mergeTelemetryPatch, readTelemetryState } from '../../scripts/lib/telemetryStore.mjs';

const spawnStaticCliMock = vi.fn<(...args: unknown[]) => Promise<string>>();

vi.mock('../../scripts/lib/subprocess.mjs', () => ({
  AGY_BIN: 'agy',
  buildSubscriptionCliEnv: (env = process.env) => ({ ...env }),
  spawnStaticCli: (...args: unknown[]) => spawnStaticCliMock(...args),
}));

interface DiskOps {
  lockMkdir: number;
  lockRmdir: number;
  writeFile: number;
  rename: number;
  reset: () => void;
}

function spyOnStateDiskOps(stateFile: string): DiskOps {
  const target = path.resolve(stateFile).toLowerCase();
  const lockTarget = `${target}.lock`;
  const ops: DiskOps = {
    lockMkdir: 0,
    lockRmdir: 0,
    writeFile: 0,
    rename: 0,
    reset() {
      ops.lockMkdir = 0;
      ops.lockRmdir = 0;
      ops.writeFile = 0;
      ops.rename = 0;
    },
  };

  const origMkdir = fs.mkdir.bind(fs);
  const origRmdir = fs.rmdir.bind(fs);
  const origWriteFile = fs.writeFile.bind(fs);
  const origRename = fs.rename.bind(fs);

  vi.spyOn(fs, 'mkdir').mockImplementation(async (p, ...rest) => {
    if (path.resolve(String(p)).toLowerCase() === lockTarget) ops.lockMkdir += 1;
    return origMkdir(p, ...rest);
  });
  vi.spyOn(fs, 'rmdir').mockImplementation(async (p, ...rest) => {
    if (path.resolve(String(p)).toLowerCase() === lockTarget) ops.lockRmdir += 1;
    return origRmdir(p, ...rest);
  });
  vi.spyOn(fs, 'writeFile').mockImplementation(async (p, ...rest) => {
    if (path.resolve(String(p)).toLowerCase().startsWith(target)) ops.writeFile += 1;
    return origWriteFile(p, ...rest);
  });
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (path.resolve(String(to)).toLowerCase() === target) ops.rename += 1;
    return origRename(from, to);
  });

  return ops;
}

function makeAgyPayload(gemini5h = 0.84, geminiWk = 0.62, partner5h = 1.0, partnerWk = 0.25, nowMs = Date.now()): string {
  return JSON.stringify({
    command: {
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-5h', window: '5h', remaining_fraction: gemini5h, reset_time: new Date(nowMs + 3 * 3600_000).toISOString() },
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: geminiWk, reset_time: new Date(nowMs + 5 * 86400_000).toISOString() },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-5h', window: '5h', remaining_fraction: partner5h, reset_time: new Date(nowMs + 4 * 3600_000).toISOString() },
              { id: '3p-weekly', window: 'weekly', remaining_fraction: partnerWk, reset_time: new Date(nowMs + 2 * 86400_000).toISOString() },
            ],
          },
        ],
      },
    },
  });
}

function dateSegments(d: Date): string[] {
  return [String(d.getUTCFullYear()), String(d.getUTCMonth() + 1).padStart(2, '0'), String(d.getUTCDate()).padStart(2, '0')];
}

function codexLine(usedPct: number, timestampIso: string, resetPrimarySec: number, resetWeeklySec: number): string {
  return JSON.stringify({
    timestamp: timestampIso,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      rate_limits: {
        plan_type: 'pro',
        primary: { used_percent: usedPct, window_minutes: 300, resets_at: resetPrimarySec },
        secondary: { used_percent: 20, window_minutes: 10080, resets_at: resetWeeklySec },
      },
    },
  });
}

async function loadNormalize() {
  vi.resetModules();
  // @ts-expect-error ESM script module without TS declaration
  return await import('../../scripts/providers/normalize.mjs');
}

describe('collectMultiProviderTelemetry persistence deduplication (PD-04)', () => {
  let tmpDir: string;
  let stateFile: string;
  let codexHome: string;
  let claudeHome: string;
  let prevStateFile: string | undefined;
  let prevDisableAgy: string | undefined;
  let prevDisableLocal: string | undefined;

  const BASE_MS = Date.parse('2026-12-20T12:00:00.000Z');

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: BASE_MS });
    spawnStaticCliMock.mockReset();

    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-normalize-'));
    stateFile = path.join(tmpDir, 'live-state.json');
    codexHome = path.join(tmpDir, 'codex');
    claudeHome = path.join(tmpDir, 'claude');

    prevStateFile = process.env.POOLDECK_STATE_FILE;
    prevDisableAgy = process.env.POOLDECK_DISABLE_LIVE_AGY;
    prevDisableLocal = process.env.POOLDECK_DISABLE_LOCAL_PROVIDERS;
    process.env.POOLDECK_STATE_FILE = stateFile;
    delete process.env.POOLDECK_DISABLE_LIVE_AGY;
    delete process.env.POOLDECK_DISABLE_LOCAL_PROVIDERS;
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (prevStateFile === undefined) delete process.env.POOLDECK_STATE_FILE;
    else process.env.POOLDECK_STATE_FILE = prevStateFile;
    if (prevDisableAgy === undefined) delete process.env.POOLDECK_DISABLE_LIVE_AGY;
    else process.env.POOLDECK_DISABLE_LIVE_AGY = prevDisableAgy;
    if (prevDisableLocal === undefined) delete process.env.POOLDECK_DISABLE_LOCAL_PROVIDERS;
    else process.env.POOLDECK_DISABLE_LOCAL_PROVIDERS = prevDisableLocal;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function seedCodexFile(usedPct: number, observedAtMs: number, fileName = 'rollout-a.jsonl') {
    const dayDir = path.join(codexHome, 'sessions', ...dateSegments(new Date(observedAtMs)));
    await fs.mkdir(dayDir, { recursive: true });
    const file = path.join(dayDir, fileName);
    const primaryReset = Math.floor((observedAtMs + 10 * 3600_000) / 1000);
    const weeklyReset = Math.floor((observedAtMs + 5 * 86400_000) / 1000);
    await fs.writeFile(file, `${codexLine(usedPct, new Date(observedAtMs).toISOString(), primaryReset, weeklyReset)}\n`, 'utf8');
    const mtime = new Date(observedAtMs);
    await fs.utimes(file, mtime, mtime);
    return file;
  }

  async function seedClaudeFile(usd: number, startMs: number, fileName = 'sess-1.jsonl') {
    const projDir = path.join(claudeHome, 'projects', 'demo-project');
    await fs.mkdir(projDir, { recursive: true });
    const file = path.join(projDir, fileName);
    const line = JSON.stringify({
      type: 'cost-state',
      sessionId: 'sess-1',
      totalCostUSD: usd,
      startTime: startMs,
      totalDuration: 60_000,
      modelUsage: { 'claude-opus-5-5': { inputTokens: 200 } },
    });
    await fs.writeFile(file, `${line}\n`, 'utf8');
    const mtime = new Date(startMs + 60_000);
    await fs.utimes(file, mtime, mtime);
    return file;
  }

  it('still writes on first poll when live-state.json is missing, even if agy cache is already warm', async () => {
    spawnStaticCliMock.mockResolvedValue(makeAgyPayload(0.84, 0.62, 1.0, 0.25, BASE_MS));
    await seedCodexFile(30, BASE_MS - 60_000);
    await seedClaudeFile(2.5, BASE_MS - 120_000);

    const { collectMultiProviderTelemetry, tryFetchLiveAgyPools } = await loadNormalize();
    const ops = spyOnStateDiskOps(stateFile);

    // Pre-warm agyCache (like GET /agy-usage) before live-state.json exists.
    const warmAgy = await tryFetchLiveAgyPools();
    expect(warmAgy.live).toBe(true);
    expect(ops.writeFile).toBe(0);

    const first = await collectMultiProviderTelemetry({ refreshAgy: true, persist: true, codexHome, claudeHome });
    expect(ops.lockMkdir).toBe(1);
    expect(ops.writeFile).toBe(1);
    expect(ops.rename).toBe(1);
    expect(first.state.updatedAt).toBeTruthy();
    expect(Object.keys(first.state.pools).sort()).toEqual(['antigravity', 'antigravity-partner', 'claude-code', 'openai-codex']);

    const onDisk = JSON.parse(await fs.readFile(stateFile, 'utf8'));
    expect(onDisk.updatedAt).toBeTruthy();
    expect(onDisk.pools.antigravity.primaryRemainingPct).toBe(84);
    expect(onDisk.pools['openai-codex'].primaryRemainingPct).toBe(70);
    expect(onDisk.pools['claude-code'].observedApiActivityUsd7d).toBe(2.5);
  });

  it('performs 0 lock, writeFile, and rename ops across repeated cached polls when readings are unchanged', async () => {
    spawnStaticCliMock.mockResolvedValue(makeAgyPayload(0.84, 0.62, 1.0, 0.25, BASE_MS));
    await seedCodexFile(15, BASE_MS - 60_000);
    await seedClaudeFile(4.25, BASE_MS - 120_000);

    const { collectMultiProviderTelemetry } = await loadNormalize();
    const ops = spyOnStateDiskOps(stateFile);

    const initial = await collectMultiProviderTelemetry({ refreshAgy: true, persist: true, codexHome, claudeHome });
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(1);
    expect(ops.lockMkdir).toBe(1);
    expect(ops.writeFile).toBe(1);
    expect(ops.rename).toBe(1);
    const initialUpdatedAt = initial.state.updatedAt;

    ops.reset();
    for (let i = 1; i <= 10; i += 1) {
      vi.setSystemTime(BASE_MS + i * 1000);
      const res = await collectMultiProviderTelemetry({ refreshAgy: true, persist: true, codexHome, claudeHome });
      expect(res.agyStatus).toBe('live_agy_cli');
      expect(res.state.updatedAt).toBe(initialUpdatedAt);
      expect(Object.keys(res.poolsPatch).sort()).toEqual(['antigravity', 'antigravity-partner', 'claude-code', 'openai-codex']);
      expect(res.state.pools.antigravity.primaryRemainingPct).toBe(84);
      expect(res.state.pools['openai-codex'].primaryRemainingPct).toBe(85);
      expect(res.state.pools['claude-code'].observedApiActivityUsd7d).toBe(4.25);
    }

    expect(spawnStaticCliMock).toHaveBeenCalledTimes(1);
    expect(ops.lockMkdir).toBe(0);
    expect(ops.lockRmdir).toBe(0);
    expect(ops.writeFile).toBe(0);
    expect(ops.rename).toBe(0);
  });

  it('always persists fresh live !agyRes.cached probes so quotaObservedAt advances and clears lapsed depletion flags', async () => {
    const payload = makeAgyPayload(0.8, 0.9, 1.0, 0.9, BASE_MS);
    spawnStaticCliMock.mockResolvedValue(payload);

    const { collectMultiProviderTelemetry } = await loadNormalize();
    const ops = spyOnStateDiskOps(stateFile);

    // 1. Initial live probe at T0 persists 80%/90%.
    await collectMultiProviderTelemetry({ refreshAgy: true, persist: true, codexHome, claudeHome });
    expect(ops.writeFile).toBe(1);

    // 2. Agent flags antigravity depleted at T0 + 1 min (without changing stored percentages).
    const flaggedAt = new Date(BASE_MS + 60_000).toISOString();
    await mergeTelemetryPatch(
      { poolFlags: { antigravity: { depleted: true, note: '429 rate limited', flaggedAt, source: 'mcp_agent' } } },
      stateFile
    );
    expect((await readTelemetryState(stateFile)).poolFlags.antigravity?.depleted).toBe(true);

    // 3. Six hours later (>5h flag window and >120s SWR TTL), a fresh live probe returns identical 80%/90%.
    const laterMs = BASE_MS + 6 * 3600_000;
    vi.setSystemTime(laterMs);
    spawnStaticCliMock.mockResolvedValue(makeAgyPayload(0.8, 0.9, 1.0, 0.9, laterMs));
    ops.reset();

    const refreshed = await collectMultiProviderTelemetry({ refreshAgy: true, persist: true, codexHome, claudeHome });
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(2);
    expect(ops.lockMkdir).toBe(1);
    expect(ops.writeFile).toBe(1);
    expect(ops.rename).toBe(1);
    expect(refreshed.state.pools.antigravity.quotaObservedAt).toBe(new Date(laterMs).toISOString());
    expect(refreshed.state.poolFlags.antigravity).toBeUndefined();

    const persisted = await readTelemetryState(stateFile);
    expect(persisted.pools.antigravity.quotaObservedAt).toBe(new Date(laterMs).toISOString());
    expect(persisted.poolFlags.antigravity).toBeUndefined();

    // 4. Explicit forceAgy probe within soft TTL also persists and advances quotaObservedAt even with identical numbers.
    const forcedMs = laterMs + 5_000;
    vi.setSystemTime(forcedMs);
    spawnStaticCliMock.mockResolvedValue(makeAgyPayload(0.8, 0.9, 1.0, 0.9, forcedMs));
    ops.reset();

    const forced = await collectMultiProviderTelemetry({ refreshAgy: true, forceAgy: true, persist: true, codexHome, claudeHome });
    expect(ops.writeFile).toBe(1);
    expect(forced.state.pools.antigravity.quotaObservedAt).toBe(new Date(forcedMs).toISOString());
  });

  it('persists once when SWR background revalidation updates agyCache, then skips subsequent cached hits', async () => {
    spawnStaticCliMock.mockResolvedValueOnce(makeAgyPayload(0.84, 0.62, 1.0, 0.25, BASE_MS));
    const { collectMultiProviderTelemetry } = await loadNormalize();
    const ops = spyOnStateDiskOps(stateFile);

    await collectMultiProviderTelemetry({ refreshAgy: true, persist: true, codexHome, claudeHome });
    ops.reset();

    // 40s later: within SWR window (25s..120s). Triggers background refresh returning 65%, returns cached 84%.
    const swrMs = BASE_MS + 40_000;
    vi.setSystemTime(swrMs);
    spawnStaticCliMock.mockResolvedValueOnce(makeAgyPayload(0.65, 0.62, 1.0, 0.25, swrMs));

    const duringSwr = await collectMultiProviderTelemetry({ refreshAgy: true, persist: true, codexHome, claudeHome });
    expect(duringSwr.state.pools.antigravity.primaryRemainingPct).toBe(84);
    expect(ops.writeFile).toBe(0);

    // Let background SWR promise settle.
    await Promise.resolve();
    await Promise.resolve();

    // Next call gets cached result with the newly revalidated timestamp -> must persist once.
    vi.setSystemTime(swrMs + 2_000);
    const afterSwr = await collectMultiProviderTelemetry({ refreshAgy: true, persist: true, codexHome, claudeHome });
    expect(ops.writeFile).toBe(1);
    expect(afterSwr.state.pools.antigravity.primaryRemainingPct).toBe(65);
    expect(afterSwr.state.pools.antigravity.lastVerifiedAt).toBe(new Date(swrMs).toISOString());

    // Subsequent cached hit skips writing again.
    ops.reset();
    vi.setSystemTime(swrMs + 4_000);
    await collectMultiProviderTelemetry({ refreshAgy: true, persist: true, codexHome, claudeHome });
    expect(ops.writeFile).toBe(0);
  });

  it('persists Codex changes and freshness transitions while skipping unchanged or stale local readings', async () => {
    process.env.POOLDECK_DISABLE_LIVE_AGY = '1';
    const observed1 = BASE_MS - 60_000;
    const file = await seedCodexFile(30, observed1);
    const { collectMultiProviderTelemetry } = await loadNormalize();
    const ops = spyOnStateDiskOps(stateFile);

    const first = await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(first.state.pools['openai-codex'].primaryRemainingPct).toBe(70);
    expect(ops.writeFile).toBe(1);

    // Identical poll -> 0 writes.
    ops.reset();
    await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(ops.writeFile).toBe(0);

    // New rollout observation -> writes once, then skips.
    const observed2 = BASE_MS + 10_000;
    vi.setSystemTime(observed2);
    const primaryReset = Math.floor((observed2 + 10 * 3600_000) / 1000);
    const weeklyReset = Math.floor((observed2 + 5 * 86400_000) / 1000);
    await fs.appendFile(file, `${codexLine(55, new Date(observed2).toISOString(), primaryReset, weeklyReset)}\n`, 'utf8');
    await fs.utimes(file, new Date(observed2), new Date(observed2));

    ops.reset();
    const updated = await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(ops.writeFile).toBe(1);
    expect(updated.state.pools['openai-codex'].primaryRemainingPct).toBe(45);

    ops.reset();
    await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(ops.writeFile).toBe(0);

    // 7h later (> 6h CODEX_LIVE_WINDOW_MS, before 10h reset): freshnessState transitions 'live' -> 'stale'.
    const staleCheckMs = observed2 + 7 * 3600_000;
    vi.setSystemTime(staleCheckMs);
    ops.reset();
    const staleState = await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(ops.writeFile).toBe(1);
    expect(staleState.state.pools['openai-codex'].freshnessState).toBe('stale');

    ops.reset();
    await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(ops.writeFile).toBe(0);

    // A newer extension_live reading supersedes the older local rollout -> local poll performs 0 writes.
    const extAt = new Date(staleCheckMs + 60_000).toISOString();
    vi.setSystemTime(staleCheckMs + 60_000);
    await mergeTelemetryPatch(
      {
        pools: {
          'openai-codex': {
            primaryRemainingPct: 90,
            weeklyRemainingPct: 92,
            verifiedSource: 'extension_live',
            lastVerifiedAt: extAt,
            lastUpdatedAt: extAt,
          },
        },
      },
      stateFile
    );

    ops.reset();
    const keptExt = await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(ops.writeFile).toBe(0);
    expect(keptExt.state.pools['openai-codex'].primaryRemainingPct).toBe(90);
    expect(keptExt.state.pools['openai-codex'].verifiedSource).toBe('extension_live');
  });

  it('persists Claude Code activity changes, skips unchanged polls, and preserves extension_live source', async () => {
    process.env.POOLDECK_DISABLE_LIVE_AGY = '1';
    const file = await seedClaudeFile(1.5, BASE_MS - 120_000);
    const { collectMultiProviderTelemetry } = await loadNormalize();
    const ops = spyOnStateDiskOps(stateFile);

    const first = await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(first.state.pools['claude-code'].observedApiActivityUsd7d).toBe(1.5);
    expect(first.state.pools['claude-code'].verifiedSource).toBe('claude_local_activity');
    expect(ops.writeFile).toBe(1);

    // Unchanged poll -> 0 writes.
    ops.reset();
    await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(ops.writeFile).toBe(0);

    // Updated activity USD -> writes once, then skips.
    const nextMs = BASE_MS + 30_000;
    vi.setSystemTime(nextMs);
    await fs.appendFile(
      file,
      `${JSON.stringify({ type: 'cost-state', sessionId: 'sess-1', totalCostUSD: 3.75, startTime: BASE_MS - 120_000, totalDuration: 150_000 })}\n`,
      'utf8'
    );
    await fs.utimes(file, new Date(nextMs), new Date(nextMs));

    ops.reset();
    const updated = await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(ops.writeFile).toBe(1);
    expect(updated.state.pools['claude-code'].observedApiActivityUsd7d).toBe(3.75);

    // Extension captures live Claude quota: unchanged local activity skips writes and preserves extension_live.
    const extAt = new Date(nextMs + 10_000).toISOString();
    vi.setSystemTime(nextMs + 10_000);
    await mergeTelemetryPatch(
      {
        pools: {
          'claude-code': {
            primaryRemainingPct: 72,
            weeklyRemainingPct: 88,
            verifiedSource: 'extension_live',
            lastVerifiedAt: extAt,
            lastUpdatedAt: extAt,
          },
        },
      },
      stateFile
    );

    ops.reset();
    const afterExt = await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(ops.writeFile).toBe(0);
    expect(afterExt.state.pools['claude-code'].verifiedSource).toBe('extension_live');

    // New Claude local spend persists updated USD while keeping extension_live source, then skips next poll.
    const laterMs = nextMs + 20_000;
    vi.setSystemTime(laterMs);
    await fs.appendFile(
      file,
      `${JSON.stringify({ type: 'cost-state', sessionId: 'sess-1', totalCostUSD: 5.0, startTime: BASE_MS - 120_000, totalDuration: 170_000 })}\n`,
      'utf8'
    );
    await fs.utimes(file, new Date(laterMs), new Date(laterMs));

    ops.reset();
    const afterMoreSpend = await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(ops.writeFile).toBe(1);
    expect(afterMoreSpend.state.pools['claude-code'].observedApiActivityUsd7d).toBe(5);
    expect(afterMoreSpend.state.pools['claude-code'].verifiedSource).toBe('extension_live');

    ops.reset();
    await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(ops.writeFile).toBe(0);
  });

  it('keeps mergeTelemetryPatch writing unconditionally for direct callers', async () => {
    const ops = spyOnStateDiskOps(stateFile);
    const patch = { pools: { 'google-flow': { used: 120, limit: 1000 } } };

    const first = await mergeTelemetryPatch(patch, stateFile);
    expect(ops.writeFile).toBe(1);
    expect(ops.rename).toBe(1);

    vi.setSystemTime(BASE_MS + 5_000);
    ops.reset();
    const second = await mergeTelemetryPatch(patch, stateFile);
    expect(ops.lockMkdir).toBe(1);
    expect(ops.writeFile).toBe(1);
    expect(ops.rename).toBe(1);
    expect(second.updatedAt).not.toBe(first.updatedAt);
  });
});
