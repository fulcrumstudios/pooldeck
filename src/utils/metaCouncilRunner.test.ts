// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error ESM script module without TS declaration
import { evaluateCouncilPoolEligibility, inspectCouncilAvailability, runHighEffortCouncil } from '../../scripts/lib/metaCouncilRunner.mjs';

const NOW = new Date('2026-12-26T12:00:00.000Z');
const ONE_HOUR_AGO = new Date(NOW.getTime() - 3600_000).toISOString();
const SIX_HOURS_AGO = new Date(NOW.getTime() - 6 * 3600_000).toISOString();
const EIGHT_DAYS_AGO = new Date(NOW.getTime() - 8 * 24 * 3600_000).toISOString();

let tmpDir: string;
let workflowsPath: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-council-'));
  workflowsPath = path.join(tmpDir, 'workflows.json');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function makeBaseState(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 2,
    tierConfigured: true,
    selectedTier: 'ai_ultra_20x',
    billingDayOfMonth: 15,
    externalSubscriptions: {
      codexEnabled: false,
      codexTier: 'plus',
      claudeEnabled: false,
      claudeTier: 'pro',
    },
    pools: {
      antigravity: { visible: true, primaryRemainingPct: 80, weeklyRemainingPct: 85, quotaObservedAt: ONE_HOUR_AGO },
      'antigravity-partner': { visible: true, primaryRemainingPct: 90, weeklyRemainingPct: 92, quotaObservedAt: ONE_HOUR_AGO },
      'openai-codex': { visible: false, primaryRemainingPct: 95, weeklyRemainingPct: 95, quotaObservedAt: ONE_HOUR_AGO },
      'claude-code': { visible: false, primaryRemainingPct: 100, weeklyRemainingPct: 100, quotaObservedAt: ONE_HOUR_AGO },
    },
    poolFlags: {},
    ...overrides,
  };
}

function createFakeSpawnCli() {
  const calls: Array<{ bin: string; args: string[] }> = [];
  const spawnCli = vi.fn(async (bin: string, args: string[]) => {
    calls.push({ bin, args });
    if (args[0] === '--version') return `${bin} 1.0.0`;
    if (bin.startsWith('agy')) {
      const modelIdx = args.indexOf('--model');
      const model = modelIdx >= 0 ? args[modelIdx + 1] : 'unknown';
      return JSON.stringify({ response: JSON.stringify({ headlineTake: `AGY ${model} review ok.` }) });
    }
    if (bin.startsWith('codex')) {
      return JSON.stringify({ headlineTake: 'Codex Astra review ok.' });
    }
    if (bin.startsWith('claude')) {
      return JSON.stringify({ result: JSON.stringify({ headlineTake: 'Claude Pro review ok.' }) });
    }
    throw new Error(`Unexpected CLI: ${bin}`);
  });
  return { spawnCli, calls };
}

describe('metaCouncilRunner seat eligibility & quota enforcement (PD-16)', () => {
  it('refuses to spawn Codex or direct Claude CLIs when disabled in externalSubscriptions', async () => {
    const { spawnCli, calls } = createFakeSpawnCli();
    const state = makeBaseState({
      externalSubscriptions: { codexEnabled: false, codexTier: 'plus', claudeEnabled: false, claudeTier: 'pro' },
      // Even if a stale pool object had visible: true & codex_local_live, explicit codexEnabled: false must win
      pools: {
        ...makeBaseState().pools,
        'openai-codex': { visible: true, primaryRemainingPct: 95, weeklyRemainingPct: 95, verifiedSource: 'codex_local_live', quotaObservedAt: ONE_HOUR_AGO },
      },
    });

    const session = await runHighEffortCouncil({
      seats: ['gemini_neon', 'codex_astra', 'claude_opus'],
      focusTopic: 'Verify disabled seat skipping',
      state,
      now: NOW,
      spawnCli,
      workflowsPath,
    });

    expect(calls.filter((c) => c.bin.startsWith('codex'))).toHaveLength(0);
    expect(calls.filter((c) => c.bin.startsWith('claude'))).toHaveLength(0);
    expect(calls.filter((c) => c.bin.startsWith('agy') && c.args[0] === '--print')).toHaveLength(2);

    const bySeat = Object.fromEntries(session.seats.map((s: { seatId: string }) => [s.seatId, s]));
    expect(bySeat.gemini_neon.status).toBe('ok');
    expect(bySeat.claude_opus.status).toBe('ok');
    expect(bySeat.claude_opus.quotaSourceNote).toContain('Google Antigravity 3P');
    expect(bySeat.codex_astra.status).toBe('skipped');
    expect(bySeat.codex_astra.headlineTake).toMatch(/disabled in PoolDeck/i);
  });

  it('refuses to spawn CLIs for actively depleted pools and reports explicit skip reasons', async () => {
    const { spawnCli, calls } = createFakeSpawnCli();
    const state = makeBaseState({
      externalSubscriptions: { codexEnabled: true, codexTier: 'pro', claudeEnabled: false, claudeTier: 'pro' },
      pools: {
        antigravity: { visible: true, primaryRemainingPct: 70, weeklyRemainingPct: 70, quotaObservedAt: ONE_HOUR_AGO },
        'antigravity-partner': { visible: true, primaryRemainingPct: 80, weeklyRemainingPct: 80, quotaObservedAt: ONE_HOUR_AGO },
        'openai-codex': { visible: true, primaryRemainingPct: 85, weeklyRemainingPct: 90, quotaObservedAt: ONE_HOUR_AGO },
      },
      poolFlags: {
        'openai-codex': { depleted: true, note: '429 codex cap', flaggedAt: ONE_HOUR_AGO, source: 'mcp_agent' },
        'antigravity-partner': { depleted: true, note: '3P weekly cap', flaggedAt: ONE_HOUR_AGO, source: 'mcp_agent' },
      },
    });

    const session = await runHighEffortCouncil({
      seats: ['gemini_neon', 'codex_astra', 'claude_opus'],
      state,
      now: NOW,
      spawnCli,
      workflowsPath,
    });

    // Zero subprocesses (neither --version nor exec/-p) for codex or claude!
    expect(calls.filter((c) => c.bin.startsWith('codex'))).toHaveLength(0);
    expect(calls.filter((c) => c.bin.startsWith('claude'))).toHaveLength(0);
    // Only gemini_neon ran on agy
    expect(calls.filter((c) => c.bin.startsWith('agy') && c.args[0] === '--print')).toHaveLength(1);

    const bySeat = Object.fromEntries(session.seats.map((s: { seatId: string }) => [s.seatId, s]));
    expect(bySeat.gemini_neon.status).toBe('ok');
    expect(bySeat.codex_astra.status).toBe('skipped');
    expect(bySeat.codex_astra.headlineTake).toContain('flagged depleted');
    expect(bySeat.codex_astra.headlineTake).toContain('429 codex cap');
    expect(bySeat.claude_opus.status).toBe('skipped');
    expect(bySeat.claude_opus.headlineTake).toContain('flagged depleted');
    expect(bySeat.claude_opus.headlineTake).toContain('Claude Pro/Max subscription is disabled');
  });

  it('allows lapsed depletion flags per isFlagActive while blocking active flags', async () => {
    const { spawnCli, calls } = createFakeSpawnCli();
    const state = makeBaseState({
      externalSubscriptions: { codexEnabled: true, codexTier: 'plus', claudeEnabled: false, claudeTier: 'pro' },
      pools: {
        antigravity: { visible: true, primaryRemainingPct: 80, weeklyRemainingPct: 80, quotaObservedAt: ONE_HOUR_AGO },
        'antigravity-partner': { visible: true, primaryRemainingPct: 80, weeklyRemainingPct: 80, quotaObservedAt: ONE_HOUR_AGO },
        // Healthy reading observed AFTER the 6h-old flag -> isFlagActive clears it
        'openai-codex': { visible: true, primaryRemainingPct: 75, weeklyRemainingPct: 80, quotaObservedAt: ONE_HOUR_AGO },
      },
      poolFlags: {
        // Active (<5h) -> blocks antigravity
        antigravity: { depleted: true, note: 'recent 429', flaggedAt: ONE_HOUR_AGO, source: 'mcp_agent' },
        // Lapsed (>5h + newer healthy reading >20%) -> unblocks openai-codex
        'openai-codex': { depleted: true, note: 'old 429', flaggedAt: SIX_HOURS_AGO, source: 'mcp_agent' },
        // Lapsed (>7d) -> unblocks antigravity-partner
        'antigravity-partner': { depleted: true, note: 'last week cap', flaggedAt: EIGHT_DAYS_AGO, source: 'mcp_agent' },
      },
    });

    const session = await runHighEffortCouncil({
      seats: ['gemini_neon', 'codex_astra', 'claude_opus'],
      state,
      now: NOW,
      spawnCli,
      workflowsPath,
    });

    const bySeat = Object.fromEntries(session.seats.map((s: { seatId: string }) => [s.seatId, s]));
    expect(bySeat.gemini_neon.status).toBe('skipped');
    expect(bySeat.gemini_neon.headlineTake).toContain('recent 429');
    expect(bySeat.codex_astra.status).toBe('ok');
    expect(bySeat.claude_opus.status).toBe('ok');
    expect(calls.some((c) => c.bin.startsWith('codex') && c.args[0] === 'exec')).toBe(true);
    expect(calls.some((c) => c.bin.startsWith('agy') && c.args.includes('gemini-4-neon-high'))).toBe(false);
    expect(calls.some((c) => c.bin.startsWith('agy') && c.args.includes('claude-opus-5-5-high'))).toBe(true);
  });

  it('skips low-headroom pools (<10%) and falls back from low AGY 3P to enabled Claude direct only', async () => {
    const { spawnCli, calls } = createFakeSpawnCli();
    const state = makeBaseState({
      externalSubscriptions: { codexEnabled: true, codexTier: 'plus', claudeEnabled: true, claudeTier: 'pro' },
      pools: {
        antigravity: { visible: true, primaryRemainingPct: 5, weeklyRemainingPct: 80, quotaObservedAt: ONE_HOUR_AGO },
        'antigravity-partner': { visible: true, primaryRemainingPct: 100, weeklyRemainingPct: 4, quotaObservedAt: ONE_HOUR_AGO },
        'openai-codex': { visible: true, primaryRemainingPct: 80, weeklyRemainingPct: 8, quotaObservedAt: ONE_HOUR_AGO },
        // Activity-only Claude direct (no numeric % fields) remains eligible when enabled
        'claude-code': { visible: true, observedApiActivityUsd7d: 12.5, lastUpdatedAt: ONE_HOUR_AGO },
      },
    });

    const avail = await inspectCouncilAvailability({ force: true, state, now: NOW, spawnCli });
    expect(avail.seats.gemini_neon).toMatchObject({ available: false, eligible: false });
    expect(avail.seats.codex_astra).toMatchObject({ available: false, eligible: false });
    expect(avail.seats.claude_opus).toMatchObject({ available: true, eligible: true, route: expect.stringContaining('claude -p') });

    const session = await runHighEffortCouncil({
      seats: ['gemini_neon', 'codex_astra', 'claude_opus'],
      state,
      now: NOW,
      spawnCli,
      workflowsPath,
    });

    // Neither agy nor codex should ever be spawned!
    expect(calls.filter((c) => c.bin.startsWith('agy'))).toHaveLength(0);
    expect(calls.filter((c) => c.bin.startsWith('codex'))).toHaveLength(0);
    expect(calls.filter((c) => c.bin.startsWith('claude') && c.args[0] === '-p')).toHaveLength(1);

    const bySeat = Object.fromEntries(session.seats.map((s: { seatId: string }) => [s.seatId, s]));
    expect(bySeat.gemini_neon.status).toBe('skipped');
    expect(bySeat.gemini_neon.headlineTake).toContain('low quota headroom');
    expect(bySeat.codex_astra.status).toBe('skipped');
    expect(bySeat.codex_astra.headlineTake).toContain('low quota headroom');
    expect(bySeat.claude_opus.status).toBe('ok');
    expect(bySeat.claude_opus.quotaSourceNote).toContain('Claude Pro/Max');
    expect(bySeat.claude_opus.modelName).toBe('Claude Opus (opus)');

    const claudeRunCall = calls.find((c) => c.bin.startsWith('claude') && c.args[0] === '-p')!;
    expect(claudeRunCall.args).toEqual(['-p', '--model', 'opus', '--output-format', 'json']);
  });

  it('passes explicit --model in Claude Pro fallback, attributes returned Claude model metadata, and aligns availability when agy is missing (W2-PD-08)', async () => {
    const calls: Array<{ bin: string; args: string[] }> = [];
    const spawnCli = vi.fn(async (bin: string, args: string[]) => {
      calls.push({ bin, args });
      if (bin.startsWith('agy')) throw new Error('ENOENT: agy not found');
      if (args[0] === '--version') return `${bin} 2.0.0`;
      if (bin.startsWith('claude')) {
        return JSON.stringify({
          result: JSON.stringify({ headlineTake: 'Direct Claude fallback review ok.' }),
          modelUsage: { 'claude-opus-4-6': { inputTokens: 120, outputTokens: 40 } },
        });
      }
      throw new Error(`Unexpected CLI: ${bin}`);
    });

    const state = makeBaseState({
      externalSubscriptions: { codexEnabled: false, codexTier: 'plus', claudeEnabled: true, claudeTier: 'pro' },
      pools: {
        ...makeBaseState().pools,
        'claude-code': { visible: true, observedApiActivityUsd7d: 5, lastUpdatedAt: ONE_HOUR_AGO },
      },
    });

    const avail = await inspectCouncilAvailability({ force: true, state, now: NOW, spawnCli });
    expect(avail.clis.agy).toEqual({ installed: false, version: null });
    expect(avail.clis.claude).toMatchObject({ installed: true });
    expect(avail.seats.gemini_neon).toMatchObject({ available: false, eligible: true });
    expect(avail.seats.claude_opus).toMatchObject({
      available: true,
      eligible: true,
      modelName: 'Claude Opus (opus)',
      quotaSource: 'claude-code',
      route: 'claude -p --model opus (Claude Pro/Max fallback)',
    });

    const session = await runHighEffortCouncil({
      seats: ['claude_opus'],
      state,
      now: NOW,
      spawnCli,
      workflowsPath,
    });

    const claudeCall = calls.find((c) => c.bin.startsWith('claude') && c.args[0] === '-p')!;
    expect(claudeCall.args).toEqual(['-p', '--model', 'opus', '--output-format', 'json']);
    expect(session.seats[0]).toMatchObject({
      seatId: 'claude_opus',
      status: 'ok',
      modelName: 'Claude (claude-opus-4-6)',
      quotaSourceNote: 'Claude Pro/Max CLI fallback (claude -p --model claude-opus-4-6)',
    });
  });

  it('spawns 0 subprocesses for explicit empty seat list and hidden pools', async () => {
    const { spawnCli, calls } = createFakeSpawnCli();
    const state = makeBaseState({
      pools: {
        ...makeBaseState().pools,
        antigravity: { visible: false, primaryRemainingPct: 90, weeklyRemainingPct: 90, quotaObservedAt: ONE_HOUR_AGO },
      },
    });

    const hiddenCheck = evaluateCouncilPoolEligibility('antigravity', state, NOW);
    expect(hiddenCheck).toEqual({ eligible: false, reason: 'Pool "antigravity" is hidden in PoolDeck.' });

    const emptySession = await runHighEffortCouncil({ seats: [], state, now: NOW, spawnCli, workflowsPath });
    expect(emptySession.seats).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('reads live-state.json from disk and spawns 0 real subprocesses for disabled/depleted Codex CLI on PATH', async () => {
    const stateFile = path.join(tmpDir, 'live-state.json');
    const logFile = path.join(tmpDir, 'spawns.log');
    await fs.writeFile(
      stateFile,
      JSON.stringify(
        makeBaseState({
          externalSubscriptions: { codexEnabled: false, codexTier: 'plus', claudeEnabled: false, claudeTier: 'pro' },
          poolFlags: {
            'openai-codex': { depleted: true, note: '429 test', flaggedAt: new Date().toISOString(), source: 'test' },
          },
        })
      ),
      'utf8'
    );

    if (process.platform === 'win32') {
      const cmdBody = `@echo off\r\necho codex %*>> "${logFile}"\r\necho {"headlineTake":"should-never-run"}\r\n`;
      await fs.writeFile(path.join(tmpDir, 'codex.cmd'), cmdBody, 'utf8');
      await fs.writeFile(path.join(tmpDir, 'claude.cmd'), cmdBody.replace('codex', 'claude'), 'utf8');
    } else {
      const shBody = `#!/bin/sh\necho "codex $*" >> "${logFile}"\necho '{"headlineTake":"should-never-run"}'\n`;
      await fs.writeFile(path.join(tmpDir, 'codex'), shBody, 'utf8');
      await fs.writeFile(path.join(tmpDir, 'claude'), shBody.replace('codex', 'claude'), 'utf8');
      await fs.chmod(path.join(tmpDir, 'codex'), 0o755);
      await fs.chmod(path.join(tmpDir, 'claude'), 0o755);
    }

    const prevPath = process.env.PATH;
    const prevStateFile = process.env.POOLDECK_STATE_FILE;
    const prevWfFile = process.env.POOLDECK_WORKFLOWS_FILE;
    try {
      process.env.PATH = process.platform === 'win32'
        ? `${tmpDir}${path.delimiter}${process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32') : ''}`
        : `${tmpDir}${path.delimiter}/usr/bin${path.delimiter}/bin`;
      process.env.POOLDECK_STATE_FILE = stateFile;
      process.env.POOLDECK_WORKFLOWS_FILE = workflowsPath;

      const session = await runHighEffortCouncil({ seats: ['codex_astra'], focusTopic: 'disk integration check' });
      const logContent = await fs.readFile(logFile, 'utf8').catch(() => '');

      expect(session.seats).toHaveLength(1);
      expect(session.seats[0].status).toBe('skipped');
      expect(session.seats[0].headlineTake).toMatch(/disabled in PoolDeck/i);
      expect(logContent.trim()).toBe('');
    } finally {
      process.env.PATH = prevPath;
      if (prevStateFile === undefined) delete process.env.POOLDECK_STATE_FILE;
      else process.env.POOLDECK_STATE_FILE = prevStateFile;
      if (prevWfFile === undefined) delete process.env.POOLDECK_WORKFLOWS_FILE;
      else process.env.POOLDECK_WORKFLOWS_FILE = prevWfFile;
    }
  });
});
