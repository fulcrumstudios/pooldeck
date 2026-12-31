import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error ESM script module without TS declaration
import { CODEX_LIVE_WINDOW_MS, isDateFolderBeforeCutoff, readCodexTelemetry } from '../../scripts/providers/codex.mjs';
// @ts-expect-error ESM script module without TS declaration
import { readClaudeTelemetry } from '../../scripts/providers/claude.mjs';
// @ts-expect-error ESM script module without TS declaration
import { buildSubscriptionCliEnv, spawnStaticCli } from '../../scripts/lib/subprocess.mjs';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-providers-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function codexLine(usedPct: number, timestampIso: string): string {
  return JSON.stringify({
    timestamp: timestampIso,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      rate_limits: {
        plan_type: 'plus',
        primary: { used_percent: usedPct, window_minutes: 300, resets_at: Math.floor(Date.now() / 1000) + 3600 },
        secondary: { used_percent: 10, window_minutes: 10080, resets_at: Math.floor(Date.now() / 1000) + 86400 },
      },
    },
  });
}

function dateSegments(d: Date): string[] {
  return [String(d.getUTCFullYear()), String(d.getUTCMonth() + 1).padStart(2, '0'), String(d.getUTCDate()).padStart(2, '0')];
}

describe('Codex adapter', () => {
  it('uses a live window sized to the 5h primary bucket', () => {
    expect(CODEX_LIVE_WINDOW_MS).toBeGreaterThanOrEqual(5 * 3600 * 1000);
    expect(CODEX_LIVE_WINDOW_MS).toBeLessThanOrEqual(6 * 3600 * 1000);
  });

  it('skips YYYY/MM/DD folders that end before the cutoff (with 1 day of timezone slack)', () => {
    const cutoff = Date.parse('2026-12-01T00:00:00Z');
    expect(isDateFolderBeforeCutoff(['2026', '11', '20'], cutoff)).toBe(true);
    expect(isDateFolderBeforeCutoff(['2026', '11', '30'], cutoff)).toBe(false);
    expect(isDateFolderBeforeCutoff(['2026', '12', '05'], cutoff)).toBe(false);
    expect(isDateFolderBeforeCutoff(['2025'], cutoff)).toBe(true);
    expect(isDateFolderBeforeCutoff(['2026', '10'], cutoff)).toBe(true);
    expect(isDateFolderBeforeCutoff(['2026', '11'], cutoff)).toBe(false);
    expect(isDateFolderBeforeCutoff(['archive'], cutoff)).toBe(false);
  });

  it('caches parsed rollouts by mtime+size and re-parses only when a file changes', async () => {
    const now = new Date();
    const dayDir = path.join(tmpDir, 'sessions', ...dateSegments(now));
    await fs.mkdir(dayDir, { recursive: true });
    const file = path.join(dayDir, 'rollout-a.jsonl');
    await fs.writeFile(file, `${codexLine(30, new Date(now.getTime() - 60_000).toISOString())}\n`);

    // Old date folder (fresh mtime) must be skipped entirely by the walk
    const oldDir = path.join(tmpDir, 'sessions', '2020', '01', '01');
    await fs.mkdir(oldDir, { recursive: true });
    await fs.writeFile(path.join(oldDir, 'rollout-old.jsonl'), `${codexLine(99, now.toISOString())}\n`);

    const openSpy = vi.spyOn(fs, 'open');
    const first = await readCodexTelemetry({ codexHome: tmpDir, nowMs: now.getTime() });
    expect(first.primaryRemainingPct).toBe(70);
    expect(first.freshnessState).toBe('live');
    const opensAfterFirst = openSpy.mock.calls.length;
    expect(opensAfterFirst).toBe(1);

    const second = await readCodexTelemetry({ codexHome: tmpDir, nowMs: now.getTime() });
    expect(second.primaryRemainingPct).toBe(70);
    expect(openSpy.mock.calls.length).toBe(opensAfterFirst);

    await fs.appendFile(file, `${codexLine(55, now.toISOString())}\n`);
    const third = await readCodexTelemetry({ codexHome: tmpDir, nowMs: now.getTime() + 1000 });
    expect(third.primaryRemainingPct).toBe(45);
    expect(openSpy.mock.calls.length).toBe(opensAfterFirst + 1);
  });

  it('reports the newest reading even when an older session log was written last', async () => {
    const now = Date.now();
    const dayDir = path.join(tmpDir, 'sessions', ...dateSegments(new Date(now)));
    await fs.mkdir(dayDir, { recursive: true });
    const write = async (name: string, usedPct: number, readingAgeMin: number, writtenAgeMin: number) => {
      const file = path.join(dayDir, name);
      await fs.writeFile(file, `${codexLine(usedPct, new Date(now - readingAgeMin * 60_000).toISOString())}\n`);
      const written = new Date(now - writtenAgeMin * 60_000);
      await fs.utimes(file, written, written);
    };
    await write('rollout-resumed.jsonl', 10, 90, 0);
    await write('rollout-current.jsonl', 80, 5, 5);
    const reading = await readCodexTelemetry({ codexHome: tmpDir, nowMs: now });
    expect(reading.primaryRemainingPct).toBe(20);
    expect(reading.observedAt).toBe(new Date(now - 5 * 60_000).toISOString());
  });

  it('retries a log that could not be opened instead of caching it as empty', async () => {
    const now = Date.now();
    const dayDir = path.join(tmpDir, 'sessions', ...dateSegments(new Date(now)));
    await fs.mkdir(dayDir, { recursive: true });
    await fs.writeFile(path.join(dayDir, 'rollout-locked.jsonl'), `${codexLine(30, new Date(now).toISOString())}\n`);
    vi.spyOn(fs, 'open').mockRejectedValueOnce(Object.assign(new Error('locked'), { code: 'EBUSY' }));
    expect((await readCodexTelemetry({ codexHome: tmpDir, nowMs: now })).available).toBe(false);
    expect((await readCodexTelemetry({ codexHome: tmpDir, nowMs: now })).primaryRemainingPct).toBe(70);
  });

  it('ignores pre-2020 / epoch-zero sentinel resets_at timestamps in Codex telemetry', async () => {
    const now = Date.now();
    const dayDir = path.join(tmpDir, 'sessions', ...dateSegments(new Date(now)));
    await fs.mkdir(dayDir, { recursive: true });
    const zeroResetLine = JSON.stringify({
      timestamp: new Date(now - 5_000).toISOString(),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        rate_limits: {
          plan_type: 'pro',
          primary: { used_percent: 0, window_minutes: 300, resets_at: 0 },
          secondary: { used_percent: 0, window_minutes: 10080, resets_at: 1000 },
        },
      },
    });
    await fs.writeFile(path.join(dayDir, 'rollout-zero.jsonl'), `${zeroResetLine}\n`);
    const res = await readCodexTelemetry({ codexHome: tmpDir, nowMs: now });
    expect(res).toMatchObject({
      available: true,
      primaryRemainingPct: 100,
      weeklyRemainingPct: 100,
      exactPrimaryResetAt: null,
      exactWeeklyResetAt: null,
    });
  });
});

describe('Claude adapter', () => {
  it('caches parsed session logs by mtime+size', async () => {
    const nowMs = Date.now();
    const projectDir = path.join(tmpDir, 'projects', 'demo-project');
    await fs.mkdir(projectDir, { recursive: true });
    const file = path.join(projectDir, 'sess-1.jsonl');
    const costLine = (usd: number) =>
      JSON.stringify({ type: 'cost-state', sessionId: 'sess-1', totalCostUSD: usd, startTime: nowMs - 60_000 });
    await fs.writeFile(file, `${costLine(1.5)}\n`);

    const openSpy = vi.spyOn(fs, 'open');
    const first = await readClaudeTelemetry({ claudeHome: tmpDir, nowMs });
    expect(first.observedApiActivityUsd7d).toBe(1.5);
    const opens = openSpy.mock.calls.length;

    await readClaudeTelemetry({ claudeHome: tmpDir, nowMs });
    expect(openSpy.mock.calls.length).toBe(opens);

    await fs.appendFile(file, `${costLine(2.25)}\n`);
    const updated = await readClaudeTelemetry({ claudeHome: tmpDir, nowMs });
    expect(updated.observedApiActivityUsd7d).toBe(2.25);
    expect(openSpy.mock.calls.length).toBe(opens + 1);
  });
});

describe('Meta Council subprocess safety', () => {
  it('strips metered API keys from the CLI child environment', async () => {
    const env = buildSubscriptionCliEnv({ PATH: 'x', OPENAI_API_KEY: 'sk-1', ANTHROPIC_API_KEY: 'sk-2', KEEP: '1' });
    expect(env).toEqual({ PATH: 'x', KEEP: '1' });

    const prevOpenAi = process.env.OPENAI_API_KEY;
    const prevAnthropic = process.env.ANTHROPIC_API_KEY;
    process.env.OPENAI_API_KEY = 'sk-test-openai';
    process.env.ANTHROPIC_API_KEY = 'sk-test-anthropic';
    try {
      const out = await spawnStaticCli(process.execPath, [
        '-e',
        'process.stdout.write(JSON.stringify([!!process.env.OPENAI_API_KEY, !!process.env.ANTHROPIC_API_KEY]))',
      ]);
      expect(JSON.parse(out)).toEqual([false, false]);
    } finally {
      if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAi;
      if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevAnthropic;
    }
  });

  it('kills the timed-out child process (tree) instead of orphaning it', async () => {
    const pidFile = path.join(tmpDir, 'child.pid');
    await expect(
      spawnStaticCli(
        process.execPath,
        ['-e', `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 30000)`],
        { timeoutMs: 2500 }
      )
    ).rejects.toThrow(/timed out/);

    const pid = Number(await fs.readFile(pidFile, 'utf8'));
    const isAlive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const deadline = Date.now() + 5000;
    while (isAlive() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(isAlive()).toBe(false);
  }, 15_000);
});
