import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error ESM script module without TS declaration
import { getMergedPool, resolveRecipeForMcp, routeTaskForMcp } from '../../scripts/lib/mcpRouter.mjs';
// @ts-expect-error ESM script module without TS declaration
import { evaluateCouncilPoolEligibility } from '../../scripts/lib/metaCouncilRunner.mjs';

class StdioMcpHarness {
  private child;
  private pending = new Map<number, (msg: Record<string, unknown>) => void>();
  private nextId = 1;

  constructor(stateFile: string, options: { env?: Record<string, string | undefined>; nodeArgs?: string[] } = {}) {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      POOLDECK_STATE_FILE: stateFile,
      POOLDECK_HOME: path.dirname(stateFile),
      POOLDECK_PROJECTS_CONFIG: path.join(path.dirname(stateFile), 'projects.json'),
      POOLDECK_DISABLE_LIVE_AGY: '1',
      POOLDECK_DISABLE_LOCAL_PROVIDERS: '1',
      ...options.env,
    };
    for (const [key, value] of Object.entries(options.env ?? {})) {
      if (value === undefined) delete env[key];
    }
    this.child = spawn(process.execPath, [...(options.nodeArgs ?? []), path.resolve('scripts/pooldeck-mcp.mjs')], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const rl = readline.createInterface({ input: this.child.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const parsed = JSON.parse(trimmed) as { id?: number } & Record<string, unknown>;
      if (typeof parsed.id === 'number') {
        const resolver = this.pending.get(parsed.id);
        if (resolver) {
          this.pending.delete(parsed.id);
          resolver(parsed);
        }
      }
    });
  }

  request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request timed out: ${method}`));
      }, 6000);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      this.sendLine(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  sendLine(line: string): void {
    this.child.stdin.write(`${line}\n`);
  }

  async callTool(name: string, args: Record<string, unknown> = {}) {
    const { result } = await this.request('tools/call', { name, arguments: args });
    const { isError = false, content } = result as { isError?: boolean; content: Array<{ text: string }> };
    return { isError, text: content[0].text, json: isError ? null : JSON.parse(content[0].text) };
  }

  async close(): Promise<void> {
    this.child.stdin.end();
    this.child.kill();
  }
}

describe('pooldeck-mcp stdio server & telemetry store', () => {
  it('handles initialize, tools/list, routing, depletion-flag failover, recipes, reminders, and secret scrubbing', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-mcp-test-'));
    const stateFile = path.join(tmpDir, 'live-state.json');

    // Seed initial telemetry state with active Cloud balance + Flow credits + an injected secret to verify scrubbing
    await fs.writeFile(
      stateFile,
      JSON.stringify({
        schemaVersion: 2,
        selectedTier: 'ai_ultra_20x',
        billingDayOfMonth: 15,
        creditVault: {
          activeBalanceUsd: 100,
          unclaimedUsd: 100,
          expiringSoonUsd: 25,
          currentMonthClaimed: false,
        },
        pools: {
          'google-flow': { used: 10, limit: 25050, unit: 'credits', metering: 'numeric_credits' },
          'gemini-app': { primaryRemainingPct: 95, weeklyRemainingPct: 95, metering: 'dual_percent' },
        },
        poolFlags: {},
        agentLogs: [],
      }),
      'utf8'
    );

    const mcp = new StdioMcpHarness(stateFile);
    try {
      const initResp = await mcp.request('initialize', { protocolVersion: '2024-11-05' });
      const initResult = initResp.result as { serverInfo: { name: string }; instructions?: string };
      expect(initResult.serverInfo.name).toBe('pooldeck-mcp');
      expect(initResult.instructions).toContain('Google AI Ultra (20x)');
      expect(initResult.instructions).toContain('pooldeck_route_task');

      const toolsResp = await mcp.request('tools/list');
      const tools = (toolsResp.result as { tools: Array<{ name: string }> }).tools;
      expect(tools.map((t) => t.name)).toEqual([
        'pooldeck_status',
        'pooldeck_route_task',
        'pooldeck_log_usage',
        'pooldeck_workflow_recipe',
        'pooldeck_claim_reminders',
        'pooldeck_project_signals',
        'pooldeck_next_moves',
        'pooldeck_record_card_outcome',
        'pooldeck_meta_review',
        'pooldeck_council_brief',
        'pooldeck_save_workflow_update',
      ]);

      // 1. Before flagging cloud-credits depleted, TTS/voiceover routes to cloud-credits
      const routeBefore = await mcp.request('tools/call', {
        name: 'pooldeck_route_task',
        arguments: { task: 'generate TTS voiceover and music soundtrack' },
      });
      const routeBeforeJson = JSON.parse(
        ((routeBefore.result as { content: Array<{ text: string }> }).content[0] ?? {}).text
      );
      expect(routeBeforeJson.best.poolId).toBe('cloud-credits');

      // 2. Agent hits 402 prepayment depleted and logs a flag (including a fake API key string to verify scrubbing!)
      const logResp = await mcp.request('tools/call', {
        name: 'pooldeck_log_usage',
        arguments: {
          poolId: 'cloud-credits',
          label: '402 prepayment credits depleted for AIzaSyFakeKey12345678901234567890',
          flagDepleted: true,
        },
      });
      const logJson = JSON.parse(
        ((logResp.result as { content: Array<{ text: string }> }).content[0] ?? {}).text
      );
      expect(logJson.ok).toBe(true);
      expect(logJson.activeFlag.depleted).toBe(true);
      expect(logJson.activeFlag.note).toContain('[REDACTED_API_KEY]');
      expect(logJson.activeFlag.note).not.toContain('AIzaSyFakeKey');

      // 3. Re-routing TTS/music now automatically skips cloud-credits and picks gemini-app!
      const routeAfter = await mcp.request('tools/call', {
        name: 'pooldeck_route_task',
        arguments: { task: 'generate TTS voiceover and music soundtrack' },
      });
      const routeAfterJson = JSON.parse(
        ((routeAfter.result as { content: Array<{ text: string }> }).content[0] ?? {}).text
      );
      expect(routeAfterJson.best.poolId).toBe('gemini-app');
      expect(routeAfterJson.skipped.some((s: { poolId: string }) => s.poolId === 'cloud-credits')).toBe(true);

      // 4. Launch Video recipe automatically reroutes Step 3 off depleted cloud-credits
      const recipeResp = await mcp.request('tools/call', {
        name: 'pooldeck_workflow_recipe',
        arguments: { recipeId: 'launch_video', projectName: 'PoolDeck' },
      });
      const recipeJson = JSON.parse(
        ((recipeResp.result as { content: Array<{ text: string }> }).content[0] ?? {}).text
      );
      const step3 = recipeJson.steps.find((s: { step: number }) => s.step === 3);
      expect(step3.poolId).toBe('gemini-app');
      expect(step3.reroutedFrom?.poolId).toBe('cloud-credits');

      // 5. Claim reminders reports unclaimed + expiring Cloud credits (pointing directly to /billing)
      const remindersResp = await mcp.request('tools/call', {
        name: 'pooldeck_claim_reminders',
        arguments: {},
      });
      const remindersJson = JSON.parse(
        ((remindersResp.result as { content: Array<{ text: string }> }).content[0] ?? {}).text
      );
      expect(remindersJson.reminderCount).toBeGreaterThanOrEqual(2);
      const claimReminder = remindersJson.reminders.find((r: { title: string }) =>
        r.title.includes('Claim monthly AI Studio')
      );
      expect(claimReminder?.actionUrl).toBe('https://aistudio.google.com/billing');

      // 5b. Nano Banana 3 concept art batch routes to Google Flow with enforced executionPlaybook
      const imgRouteResp = await mcp.request('tools/call', {
        name: 'pooldeck_route_task',
        arguments: { task: 'batch generate 6 4K concept art plates with gemini-nano-banana-3' },
      });
      const imgRouteJson = JSON.parse(
        ((imgRouteResp.result as { content: Array<{ text: string }> }).content[0] ?? {}).text
      );
      expect(imgRouteJson.best.poolId).toBe('google-flow');
      expect(imgRouteJson.executionPlaybook?.mode).toBe('flow_first_enforced');
      expect(imgRouteJson.executionPlaybook?.avoidWithoutUserApproval?.length).toBeGreaterThanOrEqual(2);

      // 5c. Logging integer plate counts on cloud-credits emits a USD unit guardrail warning
      const unitWarnResp = await mcp.request('tools/call', {
        name: 'pooldeck_log_usage',
        arguments: { poolId: 'cloud-credits', delta: 5, label: 'Generated 5 4K concept art plates' },
      });
      const unitWarnJson = JSON.parse(
        ((unitWarnResp.result as { content: Array<{ text: string }> }).content[0] ?? {}).text
      );
      expect(unitWarnJson.warning).toContain('USD');

      // 6. Resource reads work cleanly (recipes + live session-brief)
      const resResp = await mcp.request('resources/read', { uri: 'pooldeck://recipes' });
      const resContents = (resResp.result as { contents: Array<{ text: string }> }).contents;
      const recipesMeta = JSON.parse(resContents[0].text);
      expect(recipesMeta.recipes.length).toBeGreaterThanOrEqual(5);

      const briefRes = await mcp.request('resources/read', { uri: 'pooldeck://session-brief' });
      const briefContents = (briefRes.result as { contents: Array<{ text: string; mimeType: string }> }).contents;
      expect(briefContents[0].mimeType).toBe('text/plain');
      expect(briefContents[0].text).toContain('[PoolDeck Session Brief');
    } finally {
      await mcp.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('respects AI Pro tier limits and routes coding reviews to opt-in Codex when AGY pools are depleted', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-mcp-pro-'));
    const stateFile = path.join(tmpDir, 'live-state.json');

    await fs.writeFile(
      stateFile,
      JSON.stringify({
        schemaVersion: 2,
        updatedAt: '2026-12-15T10:00:00Z',
        tierConfigured: true,
        selectedTier: 'ai_pro',
        billingDayOfMonth: 10,
        externalSubscriptions: {
          codexEnabled: true,
          codexTier: 'plus',
          claudeEnabled: false,
          claudeTier: 'pro',
        },
        pools: {
          antigravity: { primaryRemainingPct: 0, weeklyRemainingPct: 0 },
          'antigravity-partner': { primaryRemainingPct: 0, weeklyRemainingPct: 0 },
          'openai-codex': { primaryRemainingPct: 100, weeklyRemainingPct: 85, visible: true },
        },
        creditVault: { activeBalanceUsd: 10, unclaimedUsd: 0, expiringSoonUsd: 0 },
        poolFlags: {},
        agentLogs: [],
      }),
      'utf8'
    );

    const mcp = new StdioMcpHarness(stateFile);
    try {
      const statusResp = await mcp.request('tools/call', { name: 'pooldeck_status', arguments: { refreshAgy: false } });
      const statusJson = JSON.parse(
        ((statusResp.result as { content: Array<{ text: string }> }).content[0] ?? {}).text
      );
      // Must report AI Pro's 1,000 Flow credits — never Ultra 20x's 25,000!
      expect(statusJson.pools['google-flow'].limit).toBe(1000);
      expect(statusJson.sessionBrief).toContain('Google AI Pro + Codex Plus');

      const routeResp = await mcp.request('tools/call', {
        name: 'pooldeck_route_task',
        arguments: { task: 'refactor architecture and code review' },
      });
      const routeJson = JSON.parse(
        ((routeResp.result as { content: Array<{ text: string }> }).content[0] ?? {}).text
      );
      expect(routeJson.best.poolId).toBe('openai-codex');
    } finally {
      await mcp.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('pooldeck-mcp under real agent traffic', () => {
  let tmpDir: string;
  let mcp: StdioMcpHarness;

  const start = async (state: Record<string, unknown>) => {
    const stateFile = path.join(tmpDir, 'live-state.json');
    await fs.writeFile(stateFile, JSON.stringify({ schemaVersion: 2, tierConfigured: true, selectedTier: 'ai_pro', billingDayOfMonth: 15, ...state }));
    mcp = new StdioMcpHarness(stateFile);
  };

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-mcp-traffic-'));
  });

  afterEach(async () => {
    await mcp.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('ignores lines that are not requests and does not mistake object members for tools', async () => {
    await start({});
    for (const line of ['null', '7', '"ping"', '[]', '{oops', '']) mcp.sendLine(line);
    expect((await mcp.request('ping')).result).toEqual({});
    expect(await mcp.callTool('toString')).toMatchObject({ isError: true, text: 'Unknown tool: toString' });
    expect((await mcp.callTool('pooldeck_workflow_recipe', { recipeId: 'constructor' })).json.id).toBe('feature_ship');
  });

  it('adds up usage logged in parallel and points out pools it does not know', async () => {
    await start({});
    await Promise.all(Array.from({ length: 8 }, () => mcp.callTool('pooldeck_log_usage', { poolId: 'google-flow', label: 'clip', delta: 100 })));
    const { json } = await mcp.callTool('pooldeck_status', { refreshAgy: false });
    expect(json.pools['google-flow']).toMatchObject({ used: 800, limit: 1000, remaining: 200 });

    const typo = await mcp.callTool('pooldeck_log_usage', { poolId: 'google_flow', label: 'clip', delta: 100 });
    expect(typo.json).toMatchObject({ ok: true, warning: expect.stringContaining('`google_flow` is not a PoolDeck pool') });
    expect((await mcp.callTool('pooldeck_log_usage', { poolId: 'google flow', label: 'clip' })).isError).toBe(true);
  });

  it('keeps next moves away from flagged pools and within the Flow credits of the plan', async () => {
    const repo = path.join(tmpDir, 'demo');
    await fs.mkdir(path.join(repo, 'src'), { recursive: true });
    await Promise.all(['a.tsx', 'b.tsx', 'c.tsx'].map((name) => fs.writeFile(path.join(repo, 'src', name), 'export {};\n')));
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { stdio: 'ignore' });
    git('init');
    git('add', '.');
    git('commit', '-m', 'feat: screens');
    await fs.writeFile(path.join(tmpDir, 'projects.json'), JSON.stringify({ roots: [repo] }));

    const flag = { depleted: true, note: '429', flaggedAt: new Date().toISOString(), source: 'mcp_agent' };
    await start({ externalSubscriptions: { codexEnabled: true }, poolFlags: { 'openai-codex': flag, 'google-flow': flag } });
    const { json } = await mcp.callTool('pooldeck_next_moves', { limit: 8 });
    expect(json.poolSurplus.flowRemaining).toBe(1000);
    const targets = json.nextMoves.map((move: { targetPoolId: string }) => move.targetPoolId);
    expect(targets).toContain('antigravity-partner');
    expect(targets).not.toContain('openai-codex');
    expect(targets).not.toContain('google-flow');
  });

  it.each([['ai_plus', 0], ['ai_pro', 1]])('reminds %s of an unconfirmed monthly credit %i times', async (selectedTier, times) => {
    await start({ selectedTier, creditVault: { currentMonthClaimed: false } });
    const { json } = await mcp.callTool('pooldeck_claim_reminders');
    expect(json.reminders.filter((r: { poolId: string }) => r.poolId === 'cloud-credits')).toHaveLength(times);
  });

  it('computes aged claim reminders without scanning Codex/Claude logs or writing live-state.json', async () => {
    const now = new Date();
    const fakeHome = path.join(tmpDir, 'fake-home');
    const codexDir = path.join(
      fakeHome,
      '.codex',
      'sessions',
      String(now.getUTCFullYear()),
      String(now.getUTCMonth() + 1).padStart(2, '0'),
      String(now.getUTCDate()).padStart(2, '0')
    );
    const claudeDir = path.join(fakeHome, '.claude', 'projects', 'demo-project');
    await fs.mkdir(codexDir, { recursive: true });
    await fs.mkdir(claudeDir, { recursive: true });
    await fs.writeFile(
      path.join(codexDir, 'rollout-a.jsonl'),
      `${JSON.stringify({
        timestamp: now.toISOString(),
        type: 'event_msg',
        payload: {
          type: 'token_count',
          rate_limits: {
            plan_type: 'plus',
            primary: { used_percent: 25, window_minutes: 300, resets_at: Math.floor(now.getTime() / 1000) + 3600 },
            secondary: { used_percent: 10, window_minutes: 10080, resets_at: Math.floor(now.getTime() / 1000) + 86400 },
          },
        },
      })}\n`
    );
    await fs.writeFile(
      path.join(claudeDir, 'sess-1.jsonl'),
      `${JSON.stringify({ type: 'cost-state', sessionId: 'sess-1', totalCostUSD: 4.5, startTime: now.getTime() - 60_000 })}\n`
    );

    const stateFile = path.join(tmpDir, 'live-state.json');
    const initialState = JSON.stringify({
      schemaVersion: 2,
      updatedAt: '2026-12-01T00:00:00.000Z',
      tierConfigured: true,
      selectedTier: 'ai_pro',
      billingDayOfMonth: 15,
      creditVault: { activeBalanceUsd: 10, unclaimedUsd: 10, expiringSoonUsd: 0, currentMonthClaimed: false },
      pools: {
        // Stale monthly usage must still be aged to 0 by readTelemetryState()
        'google-colab': { used: 95, limit: 100, lastUpdatedAt: '2020-01-01T00:00:00.000Z' },
      },
      poolFlags: {},
      agentLogs: [],
    });
    await fs.writeFile(stateFile, initialState, 'utf8');

    const spyLogFile = path.join(tmpDir, 'fs-ops.jsonl');
    const spyPreload = path.join(tmpDir, 'fs-spy.mjs');
    await fs.writeFile(
      spyPreload,
      [
        "import fs from 'node:fs/promises';",
        "import { appendFileSync } from 'node:fs';",
        'const logPath = process.env.POOLDECK_FS_SPY_LOG;',
        "for (const op of ['readdir', 'stat', 'open', 'mkdir', 'writeFile', 'rename', 'rmdir']) {",
        '  const orig = fs[op].bind(fs);',
        '  fs[op] = (target, ...rest) => {',
        "    if (logPath) appendFileSync(logPath, `${JSON.stringify({ op, target: String(target) })}\\n`);",
        '    return orig(target, ...rest);',
        '  };',
        '}',
      ].join('\n'),
      'utf8'
    );

    mcp = new StdioMcpHarness(stateFile, {
      nodeArgs: ['--import', pathToFileURL(spyPreload).href],
      env: {
        HOME: fakeHome,
        USERPROFILE: fakeHome,
        POOLDECK_DISABLE_LOCAL_PROVIDERS: undefined,
        POOLDECK_FS_SPY_LOG: spyLogFile,
      },
    });

    const { isError, json } = await mcp.callTool('pooldeck_claim_reminders');
    expect(isError).toBe(false);
    expect(json.reminders.some((r: { poolId: string }) => r.poolId === 'cloud-credits')).toBe(true);
    expect(json.reminders.some((r: { poolId: string }) => r.poolId === 'google-colab')).toBe(true);

    // State file must remain completely untouched (no lock, no write, no provider pool merge)
    expect(await fs.readFile(stateFile, 'utf8')).toBe(initialState);

    // Neither Codex/Claude scanning nor state persistence fs ops may have run
    const loggedOps = await fs.readFile(spyLogFile, 'utf8').catch(() => '');
    expect(loggedOps).toBe('');

    // Positive control: a tool backed by loadState(false) in the same harness DOES scan providers & persist state
    await mcp.callTool('pooldeck_status', { refreshAgy: false });
    const afterStatusOps = await fs.readFile(spyLogFile, 'utf8');
    expect(afterStatusOps).toContain('.codex');
    expect(afterStatusOps).toContain('.claude');
    expect(afterStatusOps).toContain('"op":"writeFile"');
    const persisted = JSON.parse(await fs.readFile(stateFile, 'utf8')) as { pools?: Record<string, unknown> };
    expect(persisted.pools?.['openai-codex']).toBeDefined();
    expect(persisted.pools?.['claude-code']).toBeDefined();
  });

  it('learns from finishing-touches cards under the old name of the playbook too', async () => {
    await start({});
    const card = { cardId: 'c1', fingerprint: 'f1', projectId: 'demo', event: 'completed', targetAgent: 'codex_astra', targetPoolId: 'openai-codex' };
    const { json } = await mcp.callTool('pooldeck_record_card_outcome', { ...card, archetype: 'ux_finishing_touches' });
    expect(json.event).toMatchObject({ event: 'completed', archetype: 'finishing_touches' });
  });

  it('excludes enabled-but-hidden external provider pools across MCP status, routing, Next Moves, and council parity (W2-PD-10)', async () => {
    const repo = path.join(tmpDir, 'hidden-ext-repo');
    await fs.mkdir(path.join(repo, 'src'), { recursive: true });
    await Promise.all(['a.ts', 'b.ts', 'c.ts'].map((name) => fs.writeFile(path.join(repo, 'src', name), 'export const x = 1;\n')));
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { stdio: 'ignore' });
    git('init');
    git('add', '.');
    git('commit', '-m', 'feat: core');
    await fs.writeFile(path.join(tmpDir, 'projects.json'), JSON.stringify({ roots: [repo] }));

    const hiddenExternalState = {
      externalSubscriptions: {
        codexEnabled: true,
        codexTier: 'pro',
        claudeEnabled: true,
        claudeTier: 'pro',
      },
      pools: {
        antigravity: { primaryRemainingPct: 0, weeklyRemainingPct: 0 },
        'antigravity-partner': { primaryRemainingPct: 0, weeklyRemainingPct: 0 },
        'openai-codex': { primaryRemainingPct: 100, weeklyRemainingPct: 90, visible: false },
        'claude-code': { primaryRemainingPct: 100, weeklyRemainingPct: 95, visible: false },
      },
      poolFlags: {},
    };

    // Shared parity: MCP getMergedPool and council eligibility both respect explicit visible: false
    expect(getMergedPool(hiddenExternalState, 'openai-codex').visible).toBe(false);
    expect(getMergedPool(hiddenExternalState, 'claude-code').visible).toBe(false);
    expect(evaluateCouncilPoolEligibility('openai-codex', hiddenExternalState).eligible).toBe(false);
    expect(evaluateCouncilPoolEligibility('claude-code', hiddenExternalState).eligible).toBe(false);

    await start(hiddenExternalState);

    const status = await mcp.callTool('pooldeck_status', { refreshAgy: false });
    expect(status.json.pools['openai-codex']).toBeUndefined();
    expect(status.json.pools['claude-code']).toBeUndefined();
    expect(status.json.sessionBrief).not.toContain('Codex');
    expect(status.json.sessionBrief).not.toContain('Claude Pro');

    const routed = await mcp.callTool('pooldeck_route_task', { task: 'refactor architecture and code review' });
    expect(routed.json.best.poolId).toBe('gemini-cli');
    expect([routed.json.best, ...routed.json.alternatives].map((c: { poolId: string }) => c.poolId)).not.toContain('openai-codex');
    expect([routed.json.best, ...routed.json.alternatives].map((c: { poolId: string }) => c.poolId)).not.toContain('claude-code');

    const nextMoves = await mcp.callTool('pooldeck_next_moves', { limit: 8 });
    expect(nextMoves.json.poolSurplus.codexWk).toBeNull();
    expect(nextMoves.json.nextMoves.map((m: { targetPoolId: string }) => m.targetPoolId)).not.toContain('openai-codex');
  });

  it('blocks workflow recipe failover when fallback is depleted/hidden and emits fallback-specific actions when open (W2-PD-11)', async () => {
    const flag = { depleted: true, note: '402 exhausted', flaggedAt: new Date().toISOString(), source: 'mcp_agent' };
    await start({
      selectedTier: 'ai_ultra_20x',
      creditVault: { activeBalanceUsd: 85, unclaimedUsd: 0, expiringSoonUsd: 0 },
      poolFlags: { 'google-colab': flag },
    });

    // 1. Primary (google-colab) depleted, fallback (cloud-credits) active -> reroute with fallback-specific action
    const rerouted = await mcp.callTool('pooldeck_workflow_recipe', { recipeId: 'colab_gpu_offload', projectName: 'StudioReel' });
    expect(rerouted.json.unavailableCount).toBe(0);
    expect(rerouted.json.steps[0]).toMatchObject({
      poolId: 'cloud-credits',
      unavailable: false,
      reroutedFrom: { poolId: 'google-colab' },
    });
    expect(rerouted.json.steps[0].action).toContain('Vertex AI / Gemini API');
    expect(rerouted.json.steps[0].action).not.toContain('Open Colab MCP bridge');
    expect(rerouted.json.steps[1].action).not.toContain('stage large inputs via Google Drive');

    // 2. Flag cloud-credits depleted too -> steps 1 & 2 must be explicitly unavailable (never recommend depleted cloud-credits)
    await mcp.callTool('pooldeck_log_usage', { poolId: 'cloud-credits', label: '402 prepay depleted', flagDepleted: true });
    const blocked = await mcp.callTool('pooldeck_workflow_recipe', { recipeId: 'colab_gpu_offload', projectName: 'StudioReel' });
    expect(blocked.json.unavailableCount).toBe(2);
    expect(blocked.json.steps[0]).toMatchObject({
      poolId: null,
      tool: null,
      liveStatus: 'Unavailable',
      unavailable: true,
      reroutedFrom: { poolId: 'google-colab' },
    });
    expect(blocked.json.steps[0].unavailableReason).toContain('Google Colab');
    expect(blocked.json.steps[0].unavailableReason).toContain('Cloud / AI Studio Credits');
    expect(blocked.json.steps[0].action).toContain('Blocked:');
    expect(blocked.json.steps[1].unavailable).toBe(true);
    expect(blocked.json.steps[1].poolId).toBeNull();
    // Step 3 falls back to visible, usable antigravity
    expect(blocked.json.steps[2]).toMatchObject({ poolId: 'antigravity', unavailable: false });

    // 3. Hidden primary + hidden fallback -> explicit unavailable; warm usable primary + depleted fallback -> keeps usable primary
    const hiddenRecipe = resolveRecipeForMcp(
      'feature_ship',
      {
        selectedTier: 'ai_ultra_20x',
        pools: {
          antigravity: { visible: false, primaryRemainingPct: 100, weeklyRemainingPct: 100 },
          'antigravity-partner': { visible: false, primaryRemainingPct: 100, weeklyRemainingPct: 100 },
        },
        poolFlags: {},
      },
      'PoolDeck'
    );
    expect(hiddenRecipe.steps[1]).toMatchObject({ poolId: null, unavailable: true });
    expect(hiddenRecipe.steps[1].unavailableReason).toContain('Hidden in PoolDeck');

    const warmPrimaryRecipe = resolveRecipeForMcp(
      'feature_ship',
      {
        selectedTier: 'ai_ultra_20x',
        pools: {
          antigravity: { visible: true, primaryRemainingPct: 15, weeklyRemainingPct: 80 },
        },
        poolFlags: { 'antigravity-partner': flag },
      },
      'PoolDeck'
    );
    expect(warmPrimaryRecipe.steps[1]).toMatchObject({ poolId: 'antigravity', unavailable: false, reroutedFrom: null });

    // 4. Positive control: routeTaskForMcp still selects visible enabled Codex
    const openCodex = routeTaskForMcp('refactor architecture and code review', {
      selectedTier: 'ai_pro',
      externalSubscriptions: { codexEnabled: true, codexTier: 'pro', claudeEnabled: false, claudeTier: 'pro' },
      pools: {
        antigravity: { primaryRemainingPct: 0, weeklyRemainingPct: 0 },
        'antigravity-partner': { primaryRemainingPct: 0, weeklyRemainingPct: 0 },
        'openai-codex': { primaryRemainingPct: 95, weeklyRemainingPct: 90, visible: true },
      },
      poolFlags: {},
    });
    expect(openCodex.best.poolId).toBe('openai-codex');
  });
});
