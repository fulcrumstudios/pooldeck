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

interface ProviderFsOps {
  codexRootReaddir: number;
  claudeRootReaddir: number;
  codexReaddir: number;
  claudeReaddir: number;
  codexStat: number;
  claudeStat: number;
  reset: () => void;
}

function spyOnProviderFsOps(codexHome: string, claudeHome: string): ProviderFsOps {
  const codexRoot = path.resolve(codexHome).toLowerCase();
  const claudeRoot = path.resolve(claudeHome).toLowerCase();
  const codexSessions = path.resolve(codexHome, 'sessions').toLowerCase();
  const claudeProjects = path.resolve(claudeHome, 'projects').toLowerCase();

  const ops: ProviderFsOps = {
    codexRootReaddir: 0,
    claudeRootReaddir: 0,
    codexReaddir: 0,
    claudeReaddir: 0,
    codexStat: 0,
    claudeStat: 0,
    reset() {
      ops.codexRootReaddir = 0;
      ops.claudeRootReaddir = 0;
      ops.codexReaddir = 0;
      ops.claudeReaddir = 0;
      ops.codexStat = 0;
      ops.claudeStat = 0;
    },
  };

  const isInside = (target: string, root: string) => target === root || target.startsWith(`${root}${path.sep}`);
  const origReaddir = fs.readdir.bind(fs);
  const origStat = fs.stat.bind(fs);

  vi.spyOn(fs, 'readdir').mockImplementation(((p: Parameters<typeof fs.readdir>[0], ...rest: unknown[]) => {
    const norm = path.resolve(String(p)).toLowerCase();
    if (norm === codexSessions) ops.codexRootReaddir += 1;
    if (norm === claudeProjects) ops.claudeRootReaddir += 1;
    if (isInside(norm, codexRoot)) ops.codexReaddir += 1;
    if (isInside(norm, claudeRoot)) ops.claudeReaddir += 1;
    return (origReaddir as (...args: unknown[]) => ReturnType<typeof fs.readdir>)(p, ...rest);
  }) as typeof fs.readdir);

  vi.spyOn(fs, 'stat').mockImplementation(((p: Parameters<typeof fs.stat>[0], ...rest: unknown[]) => {
    const norm = path.resolve(String(p)).toLowerCase();
    if (isInside(norm, codexRoot)) ops.codexStat += 1;
    if (isInside(norm, claudeRoot)) ops.claudeStat += 1;
    return (origStat as (...args: unknown[]) => ReturnType<typeof fs.stat>)(p, ...rest);
  }) as typeof fs.stat);

  return ops;
}

describe('collectMultiProviderTelemetry local provider cache & deduplication (PD-03)', () => {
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

    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-pd03-'));
    stateFile = path.join(tmpDir, 'live-state.json');
    codexHome = path.join(tmpDir, 'codex');
    claudeHome = path.join(tmpDir, 'claude');

    prevStateFile = process.env.POOLDECK_STATE_FILE;
    prevDisableAgy = process.env.POOLDECK_DISABLE_LIVE_AGY;
    prevDisableLocal = process.env.POOLDECK_DISABLE_LOCAL_PROVIDERS;
    process.env.POOLDECK_STATE_FILE = stateFile;
    process.env.POOLDECK_DISABLE_LIVE_AGY = '1';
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

  async function seedCodex(
    home: string,
    usedPct: number,
    observedAtMs: number,
    fileName = 'rollout-a.jsonl',
    primaryResetOffsetMs = 10 * 3600_000
  ) {
    const dayDir = path.join(home, 'sessions', ...dateSegments(new Date(observedAtMs)));
    await fs.mkdir(dayDir, { recursive: true });
    const file = path.join(dayDir, fileName);
    const primaryReset = Math.floor((observedAtMs + primaryResetOffsetMs) / 1000);
    const weeklyReset = Math.floor((observedAtMs + 5 * 86400_000) / 1000);
    await fs.writeFile(file, `${codexLine(usedPct, new Date(observedAtMs).toISOString(), primaryReset, weeklyReset)}\n`, 'utf8');
    await fs.utimes(file, new Date(observedAtMs), new Date(observedAtMs));
    return file;
  }

  async function seedClaude(home: string, usd: number, startMs: number, sessionId = 'sess-1', fileName = `${sessionId}.jsonl`) {
    const projDir = path.join(home, 'projects', 'demo-project');
    await fs.mkdir(projDir, { recursive: true });
    const file = path.join(projDir, fileName);
    const line = JSON.stringify({
      type: 'cost-state',
      sessionId,
      totalCostUSD: usd,
      startTime: startMs,
      totalDuration: 60_000,
      modelUsage: { 'claude-opus-5-5': { inputTokens: 200 } },
    });
    await fs.writeFile(file, `${line}\n`, 'utf8');
    await fs.utimes(file, new Date(startMs + 60_000), new Date(startMs + 60_000));
    return file;
  }

  it('performs only 1 Codex and 1 Claude scan across 10 sequential calls within TTL, then refreshes after expiry', async () => {
    const codexFile = await seedCodex(codexHome, 30, BASE_MS - 60_000);
    const claudeFile = await seedClaude(claudeHome, 2.0, BASE_MS - 120_000);

    const { collectMultiProviderTelemetry, LOCAL_PROVIDER_TTL_MS } = await loadNormalize();
    const ops = spyOnProviderFsOps(codexHome, claudeHome);

    for (let i = 0; i < 10; i += 1) {
      vi.setSystemTime(BASE_MS + i * 500);
      const res = await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
      expect(res.codex?.primaryRemainingPct).toBe(70);
      expect(res.claude?.observedApiActivityUsd7d).toBe(2.0);
    }

    expect(ops.codexRootReaddir).toBe(1);
    expect(ops.claudeRootReaddir).toBe(1);
    expect(ops.codexStat).toBe(1);
    expect(ops.claudeStat).toBe(1);

    // Append newer readings while still inside TTL -> still served from cache.
    const withinTtlMs = BASE_MS + LOCAL_PROVIDER_TTL_MS - 1_000;
    vi.setSystemTime(withinTtlMs);
    await fs.appendFile(
      codexFile,
      `${codexLine(60, new Date(withinTtlMs).toISOString(), Math.floor((withinTtlMs + 10 * 3600_000) / 1000), Math.floor((withinTtlMs + 5 * 86400_000) / 1000))}\n`,
      'utf8'
    );
    await fs.utimes(codexFile, new Date(withinTtlMs), new Date(withinTtlMs));
    await fs.appendFile(
      claudeFile,
      `${JSON.stringify({ type: 'cost-state', sessionId: 'sess-1', totalCostUSD: 4.5, startTime: BASE_MS - 120_000, totalDuration: 150_000 })}\n`,
      'utf8'
    );
    await fs.utimes(claudeFile, new Date(withinTtlMs), new Date(withinTtlMs));

    const stillCached = await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(stillCached.codex?.primaryRemainingPct).toBe(70);
    expect(stillCached.claude?.observedApiActivityUsd7d).toBe(2.0);
    expect(ops.codexRootReaddir).toBe(1);
    expect(ops.claudeRootReaddir).toBe(1);

    // Once TTL expires, the next call rescans once and picks up the newly appended readings.
    vi.setSystemTime(BASE_MS + LOCAL_PROVIDER_TTL_MS);
    const refreshed = await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(refreshed.codex?.primaryRemainingPct).toBe(40);
    expect(refreshed.claude?.observedApiActivityUsd7d).toBe(4.5);
    expect(ops.codexRootReaddir).toBe(2);
    expect(ops.claudeRootReaddir).toBe(2);
  });

  it('deduplicates concurrent Promise.all calls to 1 in-flight scan per provider and isolates cached objects', async () => {
    await seedCodex(codexHome, 25, BASE_MS - 60_000);
    await seedClaude(claudeHome, 3.5, BASE_MS - 120_000);

    const { collectMultiProviderTelemetry } = await loadNormalize();
    const codexSessions = path.resolve(codexHome, 'sessions').toLowerCase();
    const claudeProjects = path.resolve(claudeHome, 'projects').toLowerCase();
    const origReaddir = fs.readdir.bind(fs);

    let codexScans = 0;
    let claudeScans = 0;
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });

    vi.spyOn(fs, 'readdir').mockImplementation((async (p: Parameters<typeof fs.readdir>[0], ...rest: unknown[]) => {
      const norm = path.resolve(String(p)).toLowerCase();
      if (norm === codexSessions) {
        codexScans += 1;
        await gate;
      } else if (norm === claudeProjects) {
        claudeScans += 1;
        await gate;
      }
      return (origReaddir as (...args: unknown[]) => ReturnType<typeof fs.readdir>)(p, ...rest);
    }) as typeof fs.readdir);

    const callsPromise = Promise.all(
      Array.from({ length: 8 }, () => collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome }))
    );

    // Yield microtasks so all 8 calls enter collectMultiProviderTelemetry before the first scan completes.
    await Promise.resolve();
    await Promise.resolve();
    releaseGate();

    const results = await callsPromise;
    expect(codexScans).toBe(1);
    expect(claudeScans).toBe(1);
    for (const r of results) {
      expect(r.codex?.primaryRemainingPct).toBe(75);
      expect(r.claude?.observedApiActivityUsd7d).toBe(3.5);
    }

    // Mutating one caller's returned object/array must not corrupt the cached entry.
    results[0].codex.primaryRemainingPct = 0;
    results[0].claude.modelsObserved.push('mutated-model');
    const next = await collectMultiProviderTelemetry({ refreshAgy: false, persist: false, codexHome, claudeHome });
    expect(next.codex?.primaryRemainingPct).toBe(75);
    expect(next.claude?.modelsObserved).not.toContain('mutated-model');
    expect(codexScans).toBe(1);
    expect(claudeScans).toBe(1);
  });

  it('bypasses local provider caches on forceLocal, force, and resetLocalProviderCaches', async () => {
    const codexFile = await seedCodex(codexHome, 20, BASE_MS - 60_000);
    const claudeFile = await seedClaude(claudeHome, 1.0, BASE_MS - 120_000);

    const { collectMultiProviderTelemetry, resetLocalProviderCaches } = await loadNormalize();
    const ops = spyOnProviderFsOps(codexHome, claudeHome);

    const initial = await collectMultiProviderTelemetry({ refreshAgy: false, persist: true, codexHome, claudeHome });
    expect(initial.codex?.primaryRemainingPct).toBe(80);
    expect(initial.claude?.observedApiActivityUsd7d).toBe(1.0);
    expect(ops.codexRootReaddir).toBe(1);
    expect(ops.claudeRootReaddir).toBe(1);

    // Append within TTL and bypass via forceLocal: true
    const t1 = BASE_MS + 1_000;
    vi.setSystemTime(t1);
    await fs.appendFile(
      codexFile,
      `${codexLine(50, new Date(t1).toISOString(), Math.floor((t1 + 10 * 3600_000) / 1000), Math.floor((t1 + 5 * 86400_000) / 1000))}\n`,
      'utf8'
    );
    await fs.utimes(codexFile, new Date(t1), new Date(t1));
    await fs.appendFile(
      claudeFile,
      `${JSON.stringify({ type: 'cost-state', sessionId: 'sess-1', totalCostUSD: 3.25, startTime: BASE_MS - 120_000, totalDuration: 150_000 })}\n`,
      'utf8'
    );
    await fs.utimes(claudeFile, new Date(t1), new Date(t1));

    const forcedLocal = await collectMultiProviderTelemetry({
      refreshAgy: false,
      forceLocal: true,
      persist: true,
      codexHome,
      claudeHome,
    });
    expect(forcedLocal.codex?.primaryRemainingPct).toBe(50);
    expect(forcedLocal.claude?.observedApiActivityUsd7d).toBe(3.25);
    expect(ops.codexRootReaddir).toBe(2);
    expect(ops.claudeRootReaddir).toBe(2);

    // Append again within TTL and bypass via force: true
    const t2 = BASE_MS + 2_000;
    vi.setSystemTime(t2);
    await fs.appendFile(
      codexFile,
      `${codexLine(75, new Date(t2).toISOString(), Math.floor((t2 + 10 * 3600_000) / 1000), Math.floor((t2 + 5 * 86400_000) / 1000))}\n`,
      'utf8'
    );
    await fs.utimes(codexFile, new Date(t2), new Date(t2));
    await fs.appendFile(
      claudeFile,
      `${JSON.stringify({ type: 'cost-state', sessionId: 'sess-1', totalCostUSD: 6.0, startTime: BASE_MS - 120_000, totalDuration: 160_000 })}\n`,
      'utf8'
    );
    await fs.utimes(claudeFile, new Date(t2), new Date(t2));

    const forcedAll = await collectMultiProviderTelemetry({
      refreshAgy: false,
      force: true,
      persist: true,
      codexHome,
      claudeHome,
    });
    expect(forcedAll.codex?.primaryRemainingPct).toBe(25);
    expect(forcedAll.claude?.observedApiActivityUsd7d).toBe(6.0);
    expect(ops.codexRootReaddir).toBe(3);
    expect(ops.claudeRootReaddir).toBe(3);

    // resetLocalProviderCaches clears entries so the next normal call rescans.
    resetLocalProviderCaches();
    await collectMultiProviderTelemetry({ refreshAgy: false, persist: false, codexHome, claudeHome });
    expect(ops.codexRootReaddir).toBe(4);
    expect(ops.claudeRootReaddir).toBe(4);
  });

  it('never caches transient EBUSY errors on open or readdir, including degraded partial reads', async () => {
    const olderCodex = await seedCodex(codexHome, 60, BASE_MS - 120_000, 'rollout-older.jsonl');
    const newerCodex = await seedCodex(codexHome, 10, BASE_MS - 30_000, 'rollout-newer.jsonl');
    const claude1 = await seedClaude(claudeHome, 1.5, BASE_MS - 120_000, 'sess-1');
    const claude2 = await seedClaude(claudeHome, 2.5, BASE_MS - 90_000, 'sess-2');
    expect(olderCodex).toBeTruthy();
    expect(claude1).toBeTruthy();

    const { collectMultiProviderTelemetry, resetLocalProviderCaches } = await loadNormalize();

    // 1. Degraded partial reads: EBUSY on the newer Codex file & one of two Claude files.
    const origOpen = fs.open.bind(fs);
    const newerNorm = path.resolve(newerCodex).toLowerCase();
    const claude2Norm = path.resolve(claude2).toLowerCase();
    let failedNewerCodex = false;
    let failedClaude2 = false;

    const openSpy = vi.spyOn(fs, 'open').mockImplementation(((p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      const norm = path.resolve(String(p)).toLowerCase();
      if (norm === newerNorm && !failedNewerCodex) {
        failedNewerCodex = true;
        return Promise.reject(Object.assign(new Error('locked'), { code: 'EBUSY' }));
      }
      if (norm === claude2Norm && !failedClaude2) {
        failedClaude2 = true;
        return Promise.reject(Object.assign(new Error('locked'), { code: 'EBUSY' }));
      }
      return (origOpen as (...args: unknown[]) => ReturnType<typeof fs.open>)(p, ...rest);
    }) as typeof fs.open);

    const degraded = await collectMultiProviderTelemetry({ refreshAgy: false, persist: false, codexHome, claudeHome });
    expect(degraded.codex?.available).toBe(true);
    expect(degraded.codex?.primaryRemainingPct).toBe(40); // fell back to older file
    expect(degraded.claude?.available).toBe(true);
    expect(degraded.claude?.observedApiActivityUsd7d).toBe(1.5); // missed locked second file

    // Immediate retry (+0 ms) MUST NOT serve the cached degraded values.
    const recovered = await collectMultiProviderTelemetry({ refreshAgy: false, persist: false, codexHome, claudeHome });
    expect(recovered.codex?.primaryRemainingPct).toBe(90);
    expect(recovered.claude?.observedApiActivityUsd7d).toBe(4.0);
    openSpy.mockRestore();

    // 2. Single-file Codex EBUSY (available: false) & Claude readdir EBUSY (available: false) are also never cached.
    resetLocalProviderCaches();
    const codexSingleHome = path.join(tmpDir, 'codex-single');
    const singleFile = await seedCodex(codexSingleHome, 30, BASE_MS - 30_000, 'rollout-only.jsonl');
    const singleNorm = path.resolve(singleFile).toLowerCase();
    let failedSingle = false;
    vi.spyOn(fs, 'open').mockImplementation(((p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      if (path.resolve(String(p)).toLowerCase() === singleNorm && !failedSingle) {
        failedSingle = true;
        return Promise.reject(Object.assign(new Error('locked'), { code: 'EBUSY' }));
      }
      return (origOpen as (...args: unknown[]) => ReturnType<typeof fs.open>)(p, ...rest);
    }) as typeof fs.open);

    const origReaddir = fs.readdir.bind(fs);
    const claudeProjectsNorm = path.resolve(claudeHome, 'projects').toLowerCase();
    let failedClaudeDir = false;
    vi.spyOn(fs, 'readdir').mockImplementation(((p: Parameters<typeof fs.readdir>[0], ...rest: unknown[]) => {
      if (path.resolve(String(p)).toLowerCase() === claudeProjectsNorm && !failedClaudeDir) {
        failedClaudeDir = true;
        return Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }));
      }
      return (origReaddir as (...args: unknown[]) => ReturnType<typeof fs.readdir>)(p, ...rest);
    }) as typeof fs.readdir);

    const unavailable = await collectMultiProviderTelemetry({
      refreshAgy: false,
      persist: false,
      codexHome: codexSingleHome,
      claudeHome,
    });
    expect(unavailable.codex?.available).toBe(false);
    expect(unavailable.claude?.available).toBe(false);

    const immediateRetry = await collectMultiProviderTelemetry({
      refreshAgy: false,
      persist: false,
      codexHome: codexSingleHome,
      claudeHome,
    });
    expect(immediateRetry.codex?.available).toBe(true);
    expect(immediateRetry.codex?.primaryRemainingPct).toBe(70);
    expect(immediateRetry.claude?.available).toBe(true);
    expect(immediateRetry.claude?.observedApiActivityUsd7d).toBe(4.0);
  });

  it('keys caches per home directory and invalidates early when a quota reset boundary passes', async () => {
    const codexHomeB = path.join(tmpDir, 'codex-b');
    const claudeHomeB = path.join(tmpDir, 'claude-b');
    // Primary reset 4s after BASE_MS (inside the 10s TTL).
    await seedCodex(codexHome, 60, BASE_MS - 1_000, 'rollout-a.jsonl', 5_000);
    await seedCodex(codexHomeB, 15, BASE_MS - 1_000, 'rollout-b.jsonl', 10 * 3600_000);
    await seedClaude(claudeHome, 1.25, BASE_MS - 120_000, 'sess-a');
    await seedClaude(claudeHomeB, 7.75, BASE_MS - 120_000, 'sess-b');

    const { collectMultiProviderTelemetry } = await loadNormalize();

    const firstA = await collectMultiProviderTelemetry({ refreshAgy: false, persist: false, codexHome, claudeHome });
    const firstB = await collectMultiProviderTelemetry({
      refreshAgy: false,
      persist: false,
      codexHome: codexHomeB,
      claudeHome: claudeHomeB,
    });

    expect(firstA.codex?.primaryRemainingPct).toBe(40);
    expect(firstA.codex?.freshnessState).toBe('live');
    expect(firstA.claude?.observedApiActivityUsd7d).toBe(1.25);

    expect(firstB.codex?.primaryRemainingPct).toBe(85);
    expect(firstB.claude?.observedApiActivityUsd7d).toBe(7.75);

    // Advance 5s (within 10s TTL, but past codexHome's exactPrimaryResetAt at BASE_MS + 4_000).
    vi.setSystemTime(BASE_MS + 5_000);
    const afterReset = await collectMultiProviderTelemetry({ refreshAgy: false, persist: false, codexHome, claudeHome });
    expect(afterReset.codex?.primaryRemainingPct).toBe(100);
    expect(afterReset.codex?.freshnessState).toBe('reset_expected');
    expect(afterReset.codex?.exactPrimaryResetAt).toBeNull();
  });
});

describe('tryFetchLiveAgyPools failure negative-caching (PD-09)', () => {
  let tmpDir: string;
  let stateFile: string;
  let prevStateFile: string | undefined;
  let prevDisableAgy: string | undefined;
  let prevDisableLocal: string | undefined;

  const BASE_MS = Date.parse('2026-12-20T12:00:00.000Z');

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: BASE_MS });
    spawnStaticCliMock.mockReset();

    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-pd09-'));
    stateFile = path.join(tmpDir, 'live-state.json');

    prevStateFile = process.env.POOLDECK_STATE_FILE;
    prevDisableAgy = process.env.POOLDECK_DISABLE_LIVE_AGY;
    prevDisableLocal = process.env.POOLDECK_DISABLE_LOCAL_PROVIDERS;
    process.env.POOLDECK_STATE_FILE = stateFile;
    delete process.env.POOLDECK_DISABLE_LIVE_AGY;
    process.env.POOLDECK_DISABLE_LOCAL_PROVIDERS = '1';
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

  it('spawns agy only once across repeated calls within the 30s cooldown for spawn errors, empty groups, and malformed JSON', async () => {
    const { tryFetchLiveAgyPools, resetAgyCache, AGY_FAILURE_TTL_MS } = await loadNormalize();
    expect(AGY_FAILURE_TTL_MS).toBe(30_000);

    const failureCases = [
      {
        label: 'spawn error / timeout',
        setup: () => spawnStaticCliMock.mockRejectedValue(new Error('agy timed out after 10s')),
        expectedNote: 'agy CLI unavailable; using cached state',
      },
      {
        label: 'empty groups',
        setup: () => spawnStaticCliMock.mockResolvedValue(JSON.stringify({ command: { data: { groups: [] } } })),
        expectedNote: 'No groups in agy output',
      },
      {
        label: 'malformed JSON',
        setup: () => spawnStaticCliMock.mockResolvedValue('{not valid json'),
        expectedNote: 'Could not parse agy output',
      },
    ];

    for (const [caseIdx, testCase] of failureCases.entries()) {
      resetAgyCache();
      spawnStaticCliMock.mockReset();
      testCase.setup();

      const startMs = BASE_MS + caseIdx * 120_000;
      vi.setSystemTime(startMs);

      const first = await tryFetchLiveAgyPools();
      expect(first.live, testCase.label).toBe(false);
      expect(first.cached, testCase.label).toBeUndefined();
      expect(first.note, testCase.label).toBe(testCase.expectedNote);
      expect(spawnStaticCliMock, testCase.label).toHaveBeenCalledTimes(1);

      for (let i = 1; i < 5; i += 1) {
        vi.setSystemTime(startMs + i * 5_000);
        const cachedFail = await tryFetchLiveAgyPools();
        expect(cachedFail.live, testCase.label).toBe(false);
        expect(cachedFail.cached, testCase.label).toBe(true);
        expect(cachedFail.note, testCase.label).toBe(testCase.expectedNote);
      }

      // Still inside cooldown at TTL - 1 ms -> still 1 spawn total.
      vi.setSystemTime(startMs + AGY_FAILURE_TTL_MS - 1);
      const boundaryBefore = await tryFetchLiveAgyPools();
      expect(boundaryBefore.live, testCase.label).toBe(false);
      expect(boundaryBefore.cached, testCase.label).toBe(true);
      expect(spawnStaticCliMock, testCase.label).toHaveBeenCalledTimes(1);
    }
  });

  it('deduplicates concurrent failing probes via agyInFlight and caches the failure afterward', async () => {
    let rejectProbe!: (err: Error) => void;
    spawnStaticCliMock.mockImplementation(
      () =>
        new Promise<string>((_, reject) => {
          rejectProbe = reject;
        })
    );

    const { tryFetchLiveAgyPools } = await loadNormalize();
    const pending = Promise.all(Array.from({ length: 5 }, () => tryFetchLiveAgyPools()));

    await Promise.resolve();
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(1);

    rejectProbe(new Error('ENOENT'));
    const results = await pending;
    for (const res of results) {
      expect(res.live).toBe(false);
      expect(res.note).toBe('agy CLI unavailable; using cached state');
    }

    vi.setSystemTime(BASE_MS + 5_000);
    const afterCooldownStart = await tryFetchLiveAgyPools();
    expect(afterCooldownStart.live).toBe(false);
    expect(afterCooldownStart.cached).toBe(true);
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(1);
  });

  it('bypasses the negative cache on force / forceAgy and clears it once a probe succeeds', async () => {
    spawnStaticCliMock.mockRejectedValueOnce(new Error('agy unavailable'));

    const { collectMultiProviderTelemetry, tryFetchLiveAgyPools } = await loadNormalize();
    const ops = spyOnStateDiskOps(stateFile);

    // 1. Initial probe fails -> enters 30s negative cache.
    const failed = await tryFetchLiveAgyPools();
    expect(failed.live).toBe(false);
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(1);

    // 2. Normal call within cooldown skips spawning.
    vi.setSystemTime(BASE_MS + 5_000);
    const cachedFail = await tryFetchLiveAgyPools();
    expect(cachedFail.live).toBe(false);
    expect(cachedFail.cached).toBe(true);
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(1);

    // 3. Forced call (`force: true`) bypasses negative cache; if it fails too, cooldown refreshes.
    vi.setSystemTime(BASE_MS + 10_000);
    spawnStaticCliMock.mockRejectedValueOnce(new Error('still failing'));
    const forcedFail = await tryFetchLiveAgyPools({ force: true });
    expect(forcedFail.live).toBe(false);
    expect(forcedFail.cached).toBeUndefined();
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(2);

    // 4. collectMultiProviderTelemetry with forceAgy: true bypasses negative cache and recovers cleanly.
    const recoveryMs = BASE_MS + 15_000;
    vi.setSystemTime(recoveryMs);
    spawnStaticCliMock.mockResolvedValueOnce(makeAgyPayload(0.77, 0.55, 0.9, 0.4, recoveryMs));

    const recovered = await collectMultiProviderTelemetry({ refreshAgy: true, forceAgy: true, persist: true });
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(3);
    expect(recovered.agyStatus).toBe('live_agy_cli');
    expect(recovered.state.pools.antigravity.primaryRemainingPct).toBe(77);
    expect(ops.writeFile).toBe(1);

    // 5. Subsequent normal call within soft TTL serves fresh cached live data with 0 extra spawns.
    vi.setSystemTime(recoveryMs + 5_000);
    const cachedGood = await tryFetchLiveAgyPools();
    expect(cachedGood.live).toBe(true);
    expect(cachedGood.cached).toBe(true);
    expect(cachedGood.poolsPatch.antigravity.primaryRemainingPct).toBe(77);
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(3);
  });

  it('resumes live probing automatically once the 30s failure cooldown expires', async () => {
    spawnStaticCliMock.mockRejectedValueOnce(new Error('temporary outage'));

    const { tryFetchLiveAgyPools, AGY_FAILURE_TTL_MS } = await loadNormalize();

    const first = await tryFetchLiveAgyPools();
    expect(first.live).toBe(false);
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(1);

    // Inside cooldown: no spawn.
    vi.setSystemTime(BASE_MS + AGY_FAILURE_TTL_MS - 1_000);
    expect((await tryFetchLiveAgyPools()).cached).toBe(true);
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(1);

    // Cooldown expired: next normal call probes once and recovers.
    const recoveredMs = BASE_MS + AGY_FAILURE_TTL_MS;
    vi.setSystemTime(recoveredMs);
    spawnStaticCliMock.mockResolvedValueOnce(makeAgyPayload(0.91, 0.88, 0.95, 0.6, recoveredMs));

    const recovered = await tryFetchLiveAgyPools();
    expect(recovered.live).toBe(true);
    expect(recovered.cached).toBeUndefined();
    expect(recovered.poolsPatch.antigravity.primaryRemainingPct).toBe(91);
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(2);

    // Subsequent call hits normal soft cache (negative cache was cleared).
    vi.setSystemTime(recoveredMs + 2_000);
    const cached = await tryFetchLiveAgyPools();
    expect(cached.live).toBe(true);
    expect(cached.cached).toBe(true);
    expect(cached.poolsPatch.antigravity.primaryRemainingPct).toBe(91);
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(2);
  });

  it('preserves last-good agyCache separately when forced or SWR probes fail, and prevents SWR retry storms', async () => {
    spawnStaticCliMock.mockResolvedValueOnce(makeAgyPayload(0.84, 0.62, 1.0, 0.25, BASE_MS));

    const { tryFetchLiveAgyPools, AGY_FAILURE_TTL_MS, AGY_SWR_TTL_MS } = await loadNormalize();

    // 1. Seed last-good agyCache at T0.
    const good = await tryFetchLiveAgyPools();
    expect(good.live).toBe(true);
    expect(good.poolsPatch.antigravity.primaryRemainingPct).toBe(84);
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(1);

    // 2. Forced probe fails at T0 + 5s -> returns failure for forced call, but does NOT clobber agyCache.
    vi.setSystemTime(BASE_MS + 5_000);
    spawnStaticCliMock.mockRejectedValueOnce(new Error('transient hang'));
    const forcedFail = await tryFetchLiveAgyPools({ force: true });
    expect(forcedFail.live).toBe(false);
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(2);

    // 3. Normal call at T0 + 10s (still within 25s soft TTL) still receives preserved last-good agyCache.
    vi.setSystemTime(BASE_MS + 10_000);
    const stillGood = await tryFetchLiveAgyPools();
    expect(stillGood.live).toBe(true);
    expect(stillGood.cached).toBe(true);
    expect(stillGood.poolsPatch.antigravity.primaryRemainingPct).toBe(84);
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(2);

    // 4. At T0 + 26s (in SWR window, still within the 30s cooldown from T0 + 5s), returns preserved cache without re-spawning!
    vi.setSystemTime(BASE_MS + 26_000);
    const swrDuringCooldown = await tryFetchLiveAgyPools();
    expect(swrDuringCooldown.live).toBe(true);
    expect(swrDuringCooldown.cached).toBe(true);
    expect(swrDuringCooldown.revalidating).toBeUndefined();
    expect(swrDuringCooldown.poolsPatch.antigravity.primaryRemainingPct).toBe(84);
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(2);

    // 5. At T0 + 36s (failure cooldown from T0 + 5s expired, still inside 120s SWR), SWR triggers ONE background probe that fails.
    vi.setSystemTime(BASE_MS + 36_000);
    spawnStaticCliMock.mockRejectedValueOnce(new Error('still down'));
    const swrTrigger = await tryFetchLiveAgyPools();
    expect(swrTrigger.live).toBe(true);
    expect(swrTrigger.cached).toBe(true);
    expect(swrTrigger.revalidating).toBe(true);
    expect(swrTrigger.poolsPatch.antigravity.primaryRemainingPct).toBe(84);
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(3);

    // Let background probe settle and populate failure cache at T0 + 36s.
    await Promise.resolve();
    await Promise.resolve();

    // Repeated polls within the new 30s cooldown keep serving preserved 84% without spawning a storm.
    for (const offset of [40_000, 50_000, 60_000]) {
      vi.setSystemTime(BASE_MS + offset);
      const res = await tryFetchLiveAgyPools();
      expect(res.live).toBe(true);
      expect(res.cached).toBe(true);
      expect(res.revalidating).toBeUndefined();
      expect(res.poolsPatch.antigravity.primaryRemainingPct).toBe(84);
    }
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(3);

    // 6. Once SWR expires (>120s) and failure cooldown expires, probe fails -> returns cached failure during new 30s cooldown.
    const expiredMs = BASE_MS + AGY_SWR_TTL_MS + 5_000;
    vi.setSystemTime(expiredMs);
    spawnStaticCliMock.mockRejectedValueOnce(new Error('offline'));
    const expiredFail = await tryFetchLiveAgyPools();
    expect(expiredFail.live).toBe(false);
    expect(expiredFail.cached).toBeUndefined();
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(4);

    vi.setSystemTime(expiredMs + AGY_FAILURE_TTL_MS - 5_000);
    const cachedExpiredFail = await tryFetchLiveAgyPools();
    expect(cachedExpiredFail.live).toBe(false);
    expect(cachedExpiredFail.cached).toBe(true);
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(4);
  });

  it('resetAgyCache clears both caches and ignores stale in-flight completions', async () => {
    let resolveStale!: (value: string) => void;
    spawnStaticCliMock.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveStale = resolve;
        })
    );

    const { tryFetchLiveAgyPools, resetAgyCache } = await loadNormalize();
    const stalePromise = tryFetchLiveAgyPools();

    await Promise.resolve();
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(1);

    // Reset while probe is in-flight; when the stale probe resolves later, it must not populate agyCache.
    resetAgyCache();
    resolveStale(makeAgyPayload(0.5, 0.5, 0.5, 0.5, BASE_MS));
    await stalePromise;

    spawnStaticCliMock.mockResolvedValueOnce(makeAgyPayload(0.95, 0.9, 0.85, 0.8, BASE_MS));
    const fresh = await tryFetchLiveAgyPools();
    expect(fresh.live).toBe(true);
    expect(fresh.cached).toBeUndefined();
    expect(fresh.poolsPatch.antigravity.primaryRemainingPct).toBe(95);
    expect(spawnStaticCliMock).toHaveBeenCalledTimes(2);
  });
});
