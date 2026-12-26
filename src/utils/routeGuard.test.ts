import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error ESM script module without TS declaration
import { classifyMediaToolCall, evaluateRouteGuard, splitShellStatements } from '../../scripts/lib/routeGuard.mjs';

function runGuardProcess(
  args: string[],
  stdinText: string,
  envOverrides: Record<string, string>
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.resolve('scripts/pooldeck-route-guard.mjs'), ...args], {
      env: { ...process.env, ...envOverrides },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(stdinText);
  });
}

const ULTRA_OPEN_FLOW_STATE = {
  schemaVersion: 2,
  updatedAt: '2026-12-18T18:00:00Z',
  tierConfigured: true,
  selectedTier: 'ai_ultra_20x',
  billingDayOfMonth: 15,
  creditVault: { activeBalanceUsd: 0, unclaimedUsd: 0, expiringSoonUsd: 0, currentMonthClaimed: false },
  pools: {
    antigravity: { primaryRemainingPct: 82, weeklyRemainingPct: 46 },
    'google-flow': { used: 0, limit: 25000, unit: 'credits' },
  },
  poolFlags: {},
};

describe('routeGuard (Flow-first PreToolUse enforcement)', () => {
  it('splits shell & PowerShell statements while respecting quotes and here-strings', () => {
    const ps = `$out = "plate.png"; $prompt = @"\nLine 1; not a split\nLine 2\n"@; gemini-api image $prompt -m gemini-nano-banana-3 --image-size 4K`;
    const stmts = splitShellStatements(ps);
    expect(stmts).toHaveLength(3);
    expect(stmts[2]).toContain('gemini-api image');
  });

  it('blocks the exact chained PowerShell gemini-api image command when Flow credits are open', () => {
    const psCmd =
      '$out = "C:\\\\concept_05.png"; $prompt = @"\nAAA 4K turnaround\n"@; gemini-api image $prompt -m gemini-nano-banana-3 --aspect-ratio 16:9 --image-size 4K --thinking-level high --out $out -o json 2>&1';
    const verdict = evaluateRouteGuard(
      {
        hookEventName: 'PreToolUse',
        lastUserInput: "Let's keep building out the concept art. Use the new nano banana.",
        toolCall: { name: 'run_command', args: { CommandLine: psCmd } },
      },
      ULTRA_OPEN_FLOW_STATE,
      { now: new Date('2026-12-18T18:00:00Z'), env: {} }
    );
    expect(verdict.decision).toBe('deny');
    expect(verdict.reason).toContain('25,000/25,000 monthly Google Flow credits open');
    expect(verdict.reason).toContain('https://flow.google.com/');
    expect(verdict.reason).toContain('POOLDECK_ALLOW_PAID_MEDIA=1');
  });

  it('unconditionally blocks Nano Banana 2/2.1/legacy image models, built-in image-generator, and lyria-3* even when Flow is exhausted or paid API is approved', () => {
    const exhaustedState = {
      ...ULTRA_OPEN_FLOW_STATE,
      pools: { 'google-flow': { used: 25000, limit: 25000 } },
    };

    const legacyCalls = [
      {
        name: 'invoke_subagent',
        args: { TypeName: 'image-generator', Role: 'Artist', Prompt: 'Draw a shrine' },
      },
      {
        name: 'run_command',
        args: { CommandLine: 'POOLDECK_ALLOW_PAID_MEDIA=1 gemini-api image "hero" -m gemini-nano-banana-2.1' },
      },
      {
        name: 'run_command',
        args: { CommandLine: 'POOLDECK_ALLOW_PAID_MEDIA=1 gemini-api image "hero" -m gemini-3.1-flash-image' },
      },
      {
        name: 'run_command',
        args: { CommandLine: 'gemini-api image "hero" -m gemini-3-pro-image' },
      },
      {
        name: 'run_command',
        args: { CommandLine: 'gemini-api image "hero" -m gemini-2.5-flash-image' },
      },
      {
        name: 'run_command',
        args: { CommandLine: 'python -c "client.interactions.create(model=\'gemini-nano-banana-2.1\', input=\'castle\')"' },
      },
      {
        name: 'run_command',
        args: { CommandLine: 'gemini-api music "ambient" -m lyria-3.5 --out track.wav' },
      },
    ];

    for (const toolCall of legacyCalls) {
      const verdict = evaluateRouteGuard(
        { hookEventName: 'PreToolUse', lastUserInput: 'Go ahead and use gemini-api for this', toolCall },
        exhaustedState,
        { env: { POOLDECK_ALLOW_PAID_MEDIA: '1' } }
      );
      expect(verdict.decision, `Expected unconditional deny for legacy call ${JSON.stringify(toolCall)}`).toBe('deny');
      expect(verdict.reason).toContain('Quality Guard');
    }

    // Explicit Nano Banana 3 API call IS allowed when Flow is exhausted or paid API is approved
    expect(
      evaluateRouteGuard(
        {
          hookEventName: 'PreToolUse',
          lastUserInput: 'Go ahead and use gemini-api',
          toolCall: {
            name: 'run_command',
            args: { CommandLine: 'POOLDECK_ALLOW_PAID_MEDIA=1 gemini-api image "hero" -m gemini-nano-banana-3' },
          },
        },
        ULTRA_OPEN_FLOW_STATE,
        { env: {} }
      ).decision
    ).toBe('allow');

    // Explicit legacy override allows when user specifically asks for the older model
    expect(
      evaluateRouteGuard(
        {
          hookEventName: 'PreToolUse',
          lastUserInput: 'Use nano banana 2 for an A/B comparison',
          toolCall: {
            name: 'run_command',
            args: { CommandLine: 'POOLDECK_ALLOW_PAID_MEDIA=1 gemini-api image "hero" -m gemini-nano-banana-2.1' },
          },
        },
        exhaustedState,
        { env: {} }
      ).decision
    ).toBe('allow');

    expect(
      evaluateRouteGuard(
        {
          hookEventName: 'PreToolUse',
          toolCall: {
            name: 'run_command',
            args: {
              CommandLine:
                'POOLDECK_ALLOW_LEGACY_IMAGE_MODEL=1 POOLDECK_ALLOW_PAID_MEDIA=1 gemini-api image "hero" -m gemini-3.1-flash-image',
            },
          },
        },
        exhaustedState,
        { env: {} }
      ).decision
    ).toBe('allow');
  });

  it('blocks gemini-api video, wrapped commands, bash subshells, direct API scripts, and image-generator subagent', () => {
    const cases = [
      {
        name: 'run_command',
        args: { CommandLine: 'Write-Host "Rendering"; gemini-api video "sunrise" -m gemini-omni-1.2-flash' },
      },
      {
        name: 'run_command',
        args: { CommandLine: 'with-agent-env.ps1 gemini-api image "logo icon" --image-size 2K' },
      },
      {
        name: 'run_command',
        args: { CommandLine: 'HERO=$(gemini-api image "Isometric icon" --out ./hero.jpg)' },
      },
      {
        name: 'run_command',
        args: {
          CommandLine:
            'python -c "client.interactions.create(model=\'gemini-nano-banana-3\', input=\'castle\')"',
        },
      },
      {
        name: 'invoke_subagent',
        args: { TypeName: 'image-generator', Role: 'Concept Artist', Prompt: 'Draw a shrine' },
      },
    ];

    for (const toolCall of cases) {
      const verdict = evaluateRouteGuard(
        { hookEventName: 'PreToolUse', lastUserInput: 'Generate art for the game', toolCall },
        ULTRA_OPEN_FLOW_STATE,
        { now: new Date('2026-12-18T18:00:00Z'), env: {} }
      );
      expect(verdict.decision, `Expected deny for ${JSON.stringify(toolCall)}`).toBe('deny');
    }
  });

  it('never false-triggers on dry-runs, help, TTS/Lyria music, git commits, grep, or research subagents', () => {
    const allowedCalls = [
      { name: 'run_command', args: { CommandLine: 'Stop-Process -Name foo; gemini-api image "test" --dry-run' } },
      { name: 'run_command', args: { CommandLine: 'gemini-api image --help' } },
      { name: 'run_command', args: { CommandLine: 'gemini-api tts "Hello world" --out voice.wav' } },
      { name: 'run_command', args: { CommandLine: 'gemini-api music "ambient shakuhachi" -m lyria-4 --out track.wav' } },
      { name: 'run_command', args: { CommandLine: 'git commit -m "guard gemini-api image bypass"' } },
      { name: 'run_command', args: { CommandLine: 'Select-String -Pattern "gemini-api image" README.md' } },
      { name: 'invoke_subagent', args: { TypeName: 'research', Role: 'Code Researcher', Prompt: 'Inspect Flow' } },
    ];

    for (const toolCall of allowedCalls) {
      const verdict = evaluateRouteGuard(
        { hookEventName: 'PreToolUse', lastUserInput: 'Run checks', toolCall },
        ULTRA_OPEN_FLOW_STATE,
        { now: new Date('2026-12-18T18:00:00Z'), env: {} }
      );
      expect(verdict.decision, `Expected allow for ${JSON.stringify(toolCall)}`).toBe('allow');
    }
  });

  it('honors POOLDECK_ALLOW_PAID_MEDIA=1, explicit lastUserInput overrides, Free tier, and depleted Flow', () => {
    // 1. Inline env override (Bash + PowerShell)
    expect(
      evaluateRouteGuard(
        {
          hookEventName: 'PreToolUse',
          toolCall: { name: 'run_command', args: { CommandLine: 'POOLDECK_ALLOW_PAID_MEDIA=1 gemini-api image "hero"' } },
        },
        ULTRA_OPEN_FLOW_STATE,
        { env: {} }
      ).decision
    ).toBe('allow');

    expect(
      evaluateRouteGuard(
        {
          hookEventName: 'PreToolUse',
          toolCall: {
            name: 'run_command',
            args: { CommandLine: '$env:POOLDECK_ALLOW_PAID_MEDIA="1"; gemini-api image "hero"' },
          },
        },
        ULTRA_OPEN_FLOW_STATE,
        { env: {} }
      ).decision
    ).toBe('allow');

    // 2. Explicit user approval in lastUserInput
    expect(
      evaluateRouteGuard(
        {
          hookEventName: 'PreToolUse',
          lastUserInput: 'Go ahead and use gemini-api for this 4K batch',
          toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api image "hero" --image-size 4K' } },
        },
        ULTRA_OPEN_FLOW_STATE,
        { env: {} }
      ).decision
    ).toBe('allow');

    expect(
      evaluateRouteGuard(
        {
          hookEventName: 'PreToolUse',
          lastUserInput: 'Use image-generator for a quick wireframe',
          toolCall: { name: 'invoke_subagent', args: { TypeName: 'image-generator', Prompt: 'Quick wireframe' } },
        },
        ULTRA_OPEN_FLOW_STATE,
        { env: {} }
      ).decision
    ).toBe('allow');

    // 3. Free tier (0 Flow credits) -> allow
    expect(
      evaluateRouteGuard(
        {
          hookEventName: 'PreToolUse',
          toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api image "hero"' } },
        },
        { ...ULTRA_OPEN_FLOW_STATE, selectedTier: 'free', pools: {} },
        { env: {} }
      ).decision
    ).toBe('allow');

    // 4. Flow flagged depleted -> allow
    expect(
      evaluateRouteGuard(
        {
          hookEventName: 'PreToolUse',
          toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api image "hero"' } },
        },
        { ...ULTRA_OPEN_FLOW_STATE, poolFlags: { 'google-flow': { depleted: true, note: 'limit hit' } } },
        { env: {} }
      ).decision
    ).toBe('allow');

    // 5. Flow exhausted (used >= limit) -> allow
    expect(
      evaluateRouteGuard(
        {
          hookEventName: 'PreToolUse',
          toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api image "hero"' } },
        },
        { ...ULTRA_OPEN_FLOW_STATE, pools: { 'google-flow': { used: 25000, limit: 25000 } } },
        { env: {} }
      ).decision
    ).toBe('allow');
  });

  it('classifies Claude Code Bash tool calls accurately', () => {
    const det = classifyMediaToolCall('Bash', { command: 'gemini-api image "hero" --image-size 4K' });
    expect(det?.kind).toBe('cli_gemini_api_image');
  });

  const claudeVerdict = (command: string, state: unknown, tool = 'Bash') =>
    evaluateRouteGuard({ tool_name: tool, tool_input: { command } }, state, { client: 'claude', env: {} });

  // Flow is exhausted here, so only the unconditional model ban can deny.
  const FLOW_EXHAUSTED_STATE = { ...ULTRA_OPEN_FLOW_STATE, pools: { 'google-flow': { used: 25000, limit: 25000 } } };
  const OUTDATED = '-m gemini-nano-banana-2.1';
  const API = 'https://generativelanguage.googleapis.com/v1beta';

  it.each([
    `for i in 1 2 3; do gemini-api image "hero $i" ${OUTDATED}; done`,
    `if [ -f a.png ]; then gemini-api image "x" ${OUTDATED}; fi`,
    `sleep 1 & gemini-api image "x" ${OUTDATED}`,
    `timeout 60 nohup gemini-api image "x" ${OUTDATED} > out.log 2>&1 &`,
    `(cd art && gemini-api image "x" ${OUTDATED})`,
    `{ gemini-api image "x" ${OUTDATED}; }`,
    `echo $(gemini-api image "x" ${OUTDATED})`,
    `gemini-api.cmd image "x" ${OUTDATED}`,
    `gemini-api -o json image "x" ${OUTDATED}`,
    `gemini-api image "wide shot -h detail" ${OUTDATED}`,
    `gemini-api image "x" \\\n  ${OUTDATED}`,
    `gemini-api image --body '{"model": "gemini-nano-banana-2.1", "input": "x"}'`,
    `MODEL=gemini-nano-banana-2.1\ngemini-api image "x" -m "$MODEL"`,
    `# don't forget the logo\ngemini-api image "x" ${OUTDATED}`,
    `bash -lc "gemini-api image \\"x\\" ${OUTDATED}"`,
    `powershell -NoProfile -Command "gemini-api image x ${OUTDATED}"`,
    `POOLDECK_ALLOW_PAID_MEDIA=1 gemini-api image "a" -m gemini-nano-banana-3 && gemini-api image "b" ${OUTDATED}`,
    `curl -s -H "x-goog-api-key: $KEY" -d @body.json ${API}/models/gemini-3.1-flash-image:generateContent`,
    `BODY='{"model": "gemini-nano-banana-2.1"}'\ncurl -s -d "$BODY" ${API}/interactions`,
    `timeout 90 python - <<'EOF'\nclient.models.generate_content(model="gemini-3-pro-image", contents="castle")\nEOF`,
    'gemini-api music "ambient shakuhachi" --out track.wav', // the CLI default is lyria-3.5
  ])('finds an outdated model however Bash wraps the call: %s', (command) => {
    const verdict = claudeVerdict(command, FLOW_EXHAUSTED_STATE);
    expect(verdict.decision).toBe('deny');
    expect(verdict.reason).toContain('Quality Guard');
  });

  it.each([
    `gemini-api image "x" ${OUTDATED}`,
    `$out = "C:\\art\\"; gemini-api image "x" ${OUTDATED} --out $out`,
    `& "C:\\Program Files\\Gemini\\gemini-api.exe" image "x" ${OUTDATED}`,
    `1..3 | ForEach-Object { gemini-api image "x $_" ${OUTDATED} }`,
    `gemini-api image "x" \`\n  ${OUTDATED}`,
    `@'\nclient.models.generate_images(model="imagen-4.0-ultra", prompt="castle")\n'@ | python -`,
    `$body = @{\n  model = "gemini-nano-banana-2.1"\n} | ConvertTo-Json\nInvoke-RestMethod -Uri "${API}/interactions" -Body $body`,
  ])("guards Claude Code's PowerShell tool as well: %s", (command) => {
    const verdict = claudeVerdict(command, FLOW_EXHAUSTED_STATE, 'PowerShell');
    expect(verdict.decision).toBe('deny');
    expect(verdict.reason).toContain('Quality Guard');
  });

  it.each([
    `git commit -F - <<'EOF'\nfix(guard): block wrapped calls\n\ngemini-api image "x" ${OUTDATED} used to slip through\nEOF`,
    `cat > notes.md <<'EOF'\ngemini-api image "x" ${OUTDATED}\nEOF\nnpm run build`,
    `gh pr create --title "Guard" --body "gemini-api image is blocked now"`,
    `# gemini-api image comes later\nnpm run build`,
    'echo gemini-api image is blocked',
    'grep -rn gemini-api image docs/',
    `curl -s -H "x-goog-api-key: $KEY" ${API}/models/gemini-4-hydrogen:generateContent -d @body.json`,
    'POOLDECK_ALLOW_PAID_MEDIA=1 gemini-api image "sharper than nano-banana-2 renders" -m gemini-nano-banana-3',
    `gemini-api -o json tts "image of a castle" --out voice.wav`,
  ])('ignores text that only mentions a guarded call: %s', (command) => {
    expect(claudeVerdict(command, ULTRA_OPEN_FLOW_STATE).decision).toBe('allow');
  });

  it.each([
    ['Make a hero image, but NEVER use nano banana 2', 'gemini-nano-banana-2.1', 'deny'],
    ["Do not generate anything with nano banana 2", 'gemini-nano-banana-2.1', 'deny'],
    ["Don't use gemini-api, stick to Flow", 'gemini-nano-banana-3', 'deny'],
    ['Do not bypass Google Flow', 'gemini-nano-banana-3', 'deny'],
    ['Don’t use Flow, use gemini-api', 'gemini-nano-banana-3', 'allow'],
  ])('reads "%s" with %s as %s', (lastUserInput, model, decision) => {
    const toolCall = { name: 'run_command', args: { CommandLine: `gemini-api image "hero" -m ${model}` } };
    expect(evaluateRouteGuard({ lastUserInput, toolCall }, ULTRA_OPEN_FLOW_STATE, { env: {} }).decision).toBe(decision);
  });

  it('skips lazy telemetry loading for unguarded commands, overrides, and legacy music, and loads once when needed', () => {
    const zeroReadCases: Array<{ payload: Record<string, unknown>; options?: Record<string, unknown>; expected: 'allow' | 'deny' }> = [
      { payload: { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } }, expected: 'allow' },
      { payload: { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } } }, expected: 'allow' },
      { payload: { hookEventName: 'PreToolUse', toolCall: { name: 'invoke_subagent', args: { TypeName: 'research', Prompt: 'Inspect code' } } }, expected: 'allow' },
      { payload: { tool_name: 'Bash', tool_input: { command: 'git status' } }, options: { client: 'claude' }, expected: 'allow' },
      {
        payload: { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'POOLDECK_ALLOW_PAID_MEDIA=1 gemini-api image "hero" -m gemini-nano-banana-3' } } },
        expected: 'allow',
      },
      {
        payload: { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api image "hero" -m gemini-nano-banana-3' } } },
        options: { env: { POOLDECK_ALLOW_PAID_MEDIA: '1' } },
        expected: 'allow',
      },
      {
        payload: {
          hookEventName: 'PreToolUse',
          lastUserInput: 'Go ahead and use gemini-api for this batch',
          toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api image "hero" -m gemini-nano-banana-3' } },
        },
        expected: 'allow',
      },
      {
        payload: {
          hookEventName: 'PreToolUse',
          lastUserInput: 'Use nano banana 2 for an A/B comparison',
          toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api image "hero" -m gemini-nano-banana-2.1' } },
        },
        expected: 'allow',
      },
      {
        payload: { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api image "hero" -m gemini-nano-banana-2.1' } } },
        options: { env: { POOLDECK_ALLOW_LEGACY_IMAGE_MODEL: '1' } },
        expected: 'allow',
      },
      {
        payload: { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api music "ambient" -m lyria-3.5 --out track.wav' } } },
        expected: 'deny',
      },
      {
        payload: { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api music "ambient" --out track.wav' } } },
        expected: 'deny',
      },
    ];

    for (const { payload, options, expected } of zeroReadCases) {
      const loader = vi.fn(() => ULTRA_OPEN_FLOW_STATE);
      const verdict = evaluateRouteGuard(payload, loader, { env: {}, ...options });
      expect(verdict.decision).toBe(expected);
      expect(loader).not.toHaveBeenCalled();
    }

    // Guarded billed image command: invokes lazy loader exactly once (memoized)
    const billedLoader = vi.fn(() => ULTRA_OPEN_FLOW_STATE);
    const billedVerdict = evaluateRouteGuard(
      {
        hookEventName: 'PreToolUse',
        lastUserInput: 'Generate concept art',
        toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api image "hero" -m gemini-nano-banana-3' } },
      },
      billedLoader,
      { now: new Date('2026-12-18T18:00:00Z'), env: {} }
    );
    expect(billedVerdict.decision).toBe('deny');
    expect(billedVerdict.reason).toContain('25,000/25,000 monthly Google Flow credits open');
    expect(billedLoader).toHaveBeenCalledTimes(1);

    // Guarded legacy image command: invokes lazy loader exactly once for Flow balance hint
    const legacyLoader = vi.fn(() => ULTRA_OPEN_FLOW_STATE);
    const legacyVerdict = evaluateRouteGuard(
      {
        hookEventName: 'PreToolUse',
        lastUserInput: 'Generate concept art',
        toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api image "hero" -m gemini-nano-banana-2.1' } },
      },
      legacyLoader,
      { env: {} }
    );
    expect(legacyVerdict.decision).toBe('deny');
    expect(legacyVerdict.reason).toContain('25,000/25,000 monthly Google Flow credits open');
    expect(legacyLoader).toHaveBeenCalledTimes(1);

    // Missing telemetry (loader returns null): invokes loader once and fails open cleanly
    const nullLoader = vi.fn(() => null);
    const nullVerdict = evaluateRouteGuard(
      {
        hookEventName: 'PreToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api image "hero" -m gemini-nano-banana-3' } },
      },
      nullLoader,
      { env: {} }
    );
    expect(nullVerdict.decision).toBe('allow');
    expect(nullVerdict.skippedReason).toBe('tier_not_configured');
    expect(nullLoader).toHaveBeenCalledTimes(1);
  });
});

describe('pooldeck-route-guard.mjs subprocess contract (Antigravity + Claude Code)', () => {
  let tmpDir: string;
  let stateFile: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-guard-test-'));
    stateFile = path.join(tmpDir, 'live-state.json');
    await fs.writeFile(stateFile, JSON.stringify(ULTRA_OPEN_FLOW_STATE), 'utf8');
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('emits strict Antigravity PreToolUse deny/allow JSON', async () => {
    const blocked = await runGuardProcess(
      [],
      JSON.stringify({
        hookEventName: 'PreToolUse',
        lastUserInput: 'Generate concept art plates',
        toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api image "shrine" -m gemini-nano-banana-3' } },
      }),
      { POOLDECK_STATE_FILE: stateFile }
    );
    expect(blocked.code).toBe(0);
    const parsedBlocked = JSON.parse(blocked.stdout);
    expect(parsedBlocked.decision).toBe('deny');
    expect(parsedBlocked.reason).toContain('Google Flow');

    const allowed = await runGuardProcess(
      [],
      JSON.stringify({
        hookEventName: 'PreToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: 'npm run test:run' } },
      }),
      { POOLDECK_STATE_FILE: stateFile }
    );
    expect(allowed.code).toBe(0);
    expect(JSON.parse(allowed.stdout)).toEqual({ decision: 'allow' });
  });

  it('emits valid Claude Code hookSpecificOutput PreToolUse deny JSON and silent allow', async () => {
    const blocked = await runGuardProcess(
      ['--client', 'claude'],
      JSON.stringify({
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'gemini-api image "shrine" --image-size 4K' },
      }),
      { POOLDECK_STATE_FILE: stateFile }
    );
    expect(blocked.code).toBe(0);
    const parsed = JSON.parse(blocked.stdout);
    expect(parsed.hookSpecificOutput.hookEventName).toBe('PreToolUse');
    expect(parsed.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain('Google Flow');

    const allowed = await runGuardProcess(
      ['--client', 'claude'],
      JSON.stringify({
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'git status' },
      }),
      { POOLDECK_STATE_FILE: stateFile }
    );
    expect(allowed.code).toBe(0);
    expect(allowed.stdout.trim()).toBe('');
  });

  it('handles UTF-8 BOM prefixed stdin (Windows PowerShell pipes) cleanly', async () => {
    const bomPayload =
      '\uFEFF' +
      JSON.stringify({
        hookEventName: 'PreToolUse',
        lastUserInput: 'Generate concept art',
        toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api image "hero" --image-size 4K' } },
      });
    const res = await runGuardProcess([], bomPayload, { POOLDECK_STATE_FILE: stateFile });
    expect(res.code).toBe(0);
    expect(JSON.parse(res.stdout).decision).toBe('deny');
  });

  it('fails open cleanly on malformed stdin', async () => {
    const agyRes = await runGuardProcess([], '{bad json', { POOLDECK_STATE_FILE: stateFile });
    expect(agyRes.code).toBe(0);
    expect(JSON.parse(agyRes.stdout)).toEqual({ decision: 'allow' });

    const claudeRes = await runGuardProcess(['--client', 'claude'], '{bad json', { POOLDECK_STATE_FILE: stateFile });
    expect(claudeRes.code).toBe(0);
    expect(claudeRes.stdout.trim()).toBe('');
  });

  it('does not read live-state.json on disk for unguarded shell commands and reads once for guarded media', async () => {
    const preloadFile = path.join(tmpDir, 'track-state-reads.mjs');
    await fs.writeFile(
      preloadFile,
      [
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        'const orig = fs.readFileSync;',
        'const targetStatePath = path.resolve(process.env.POOLDECK_STATE_FILE || "");',
        'let reads = 0;',
        'fs.readFileSync = function tracked(target, ...rest) {',
        '  if (typeof target === "string" && path.resolve(target) === targetStatePath) reads += 1;',
        '  return orig.call(this, target, ...rest);',
        '};',
        'process.on("exit", () => process.stderr.write(`STATE_READS=${reads}\\n`));',
      ].join('\n'),
      'utf8'
    );
    const nodeOptions = `--import=${pathToFileURL(preloadFile).href}`;

    const unguarded = await runGuardProcess(
      [],
      JSON.stringify({
        hookEventName: 'PreToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: 'git status' } },
      }),
      { POOLDECK_STATE_FILE: stateFile, NODE_OPTIONS: nodeOptions }
    );
    expect(unguarded.code).toBe(0);
    expect(JSON.parse(unguarded.stdout)).toEqual({ decision: 'allow' });
    expect(unguarded.stderr).toContain('STATE_READS=0');

    const guarded = await runGuardProcess(
      [],
      JSON.stringify({
        hookEventName: 'PreToolUse',
        lastUserInput: 'Generate concept art',
        toolCall: { name: 'run_command', args: { CommandLine: 'gemini-api image "shrine" -m gemini-nano-banana-3' } },
      }),
      { POOLDECK_STATE_FILE: stateFile, NODE_OPTIONS: nodeOptions }
    );
    expect(guarded.code).toBe(0);
    expect(JSON.parse(guarded.stdout).decision).toBe('deny');
    expect(guarded.stderr).toContain('STATE_READS=1');
  });
});
