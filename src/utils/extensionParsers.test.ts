import { describe, expect, it } from 'vitest';
import {
  parseAiStudioBillingPageText,
  parseChatGptUsagePageText,
  parseClaudeUsagePageText,
  parseFlowPageText,
  parseGeminiAppPageText,
  parseJulesPageText,
  parseNotebookLmPageText,
  parseSurfaceText,
} from '../../extension/src/parsers';
import { validateExtensionTelemetryMessage } from './extensionBridge';

describe('Chrome Extension read-only parsers & bridge validator', () => {
  const fixedNow = new Date('2026-12-10T18:00:00.000Z');

  it('extracts Google Flow remaining credits from both flow.google.com and labs.google', () => {
    const flowReal = parseSurfaceText(
      'flow.google.com',
      'ULTRA · 25,040 Google Flow credits · resets Jan 7 at 2:44 PM',
      fixedNow
    );
    expect(flowReal).not.toBeNull();
    expect(flowReal?.poolId).toBe('google-flow');
    expect(flowReal?.surfaceHost).toBe('flow.google.com');
    expect(flowReal?.remaining).toBe(25040);
    expect(flowReal?.resetHintText).toContain('Jan 7');

    const ratio = parseFlowPageText(
      'Flow Studio · 25,040 / 25,050 AI credits · Renews Jan 15 · Veo 3.1',
      fixedNow
    );
    expect(ratio?.remaining).toBe(25040);
    expect(ratio?.limit).toBe(25050);
    expect(ratio?.used).toBe(10);

    // Out-of-bounds nonsense is ignored
    const bogus = parseFlowPageText('9,999,999 credits remaining', fixedNow);
    expect(bogus).toBeNull();
  });

  it.each([
    ['Veo 3.1 Quality · 100 credits · Generate', undefined],
    ['Upgrade to Ultra for 25,000 AI credits a month', undefined],
    ['Top up: 2,500 AI credits for $25', undefined],
    ['Generating will use 20 AI credits · 950 AI credits', 950],
    ['Get 25,000 AI credits · Credits: 120', 120],
    ['Veo 3.1 Fast · 20 credits · You have 340 credits', 340],
    ['0 Google Flow credits', 0],
  ])('tells the Flow balance from prices and offers: %s', (text, remaining) => {
    expect(parseFlowPageText(text, fixedNow)?.remaining).toBe(remaining);
  });

  it('reads "used" Flow credits as used', () => {
    expect(parseFlowPageText('10 / 25,050 AI credits used', fixedNow)).toMatchObject({ remaining: 25040, used: 10, limit: 25050 });
  });

  it('extracts AI Studio Billing eligible monthly GCP promo credits & Prepay balance', () => {
    const unlocked = parseSurfaceText(
      'aistudio.google.com',
      'Prepay - AI Studio · Credit balance: $4.83 · Buy credits · Auto-reload: Off · Google Developer Program premium benefit - CREDIT_TYPE_MONTHLY · $99.45 of $100.00 available · $99.46 eligible GCP credits',
      fixedNow
    );
    expect(unlocked).not.toBeNull();
    expect(unlocked?.poolId).toBe('cloud-credits');
    expect(unlocked?.activePromoUsd).toBe(99.45);
    expect(unlocked?.limit).toBe(100);
    expect(unlocked?.prepayBalanceUsd).toBe(4.83);
    expect(unlocked?.apiBillingMode).toBe('prepay_ai_studio');

    const blocked = parseAiStudioBillingPageText(
      'Credit balance: -$0.17 · Buy credits · $99.46 eligible GCP credits',
      fixedNow
    );
    expect(blocked?.prepayBalanceUsd).toBe(-0.17);
    expect(blocked?.activePromoUsd).toBe(99.46);
  });

  it('extracts Gemini App rate-limit cooldown banners and explicit remaining %', () => {
    const wall = parseGeminiAppPageText(
      "You've reached your usage limit for Gemini 4 Neon. Limit resets in 2 hours 15 minutes.",
      fixedNow
    );
    expect(wall).not.toBeNull();
    expect(wall?.primaryRemainingPct).toBe(0);
    expect(wall?.exactPrimaryResetAt).toBe('2026-12-10T20:15:00.000Z');

    const pct = parseGeminiAppPageText(
      'Google AI Ultra · Five Hour Limit Remaining: 64%',
      fixedNow
    );
    expect(pct?.primaryRemainingPct).toBe(64);
    expect(pct?.tierHint).toBe('Google AI Ultra');
  });

  it('turns the clock time of a Gemini cooldown into a reset time, unless the notice is old', () => {
    const notice = 'Limit reached until 3:45 PM. Switch to another model until then.';
    const resetAt = (now: Date) => parseGeminiAppPageText(notice, now)?.exactPrimaryResetAt;
    expect(resetAt(new Date(2026, 11, 10, 13, 0))).toBe(new Date(2026, 11, 10, 15, 45).toISOString());
    expect(resetAt(new Date(2026, 11, 10, 16, 0))).toBeNull();
  });

  it('extracts Jules Daily session limit (0/300) and active concurrent slots', () => {
    const realJules = parseSurfaceText(
      'jules.google.com',
      'ULTRA · Daily session limit (0/300) · Jules will wind down on December 31, 2026.',
      fixedNow
    );
    expect(realJules).not.toBeNull();
    expect(realJules?.used).toBe(0);
    expect(realJules?.limit).toBe(300);
    expect(realJules?.remaining).toBe(300);

    const jules = parseJulesPageText(
      'Jules Dashboard · 14 / 300 daily tasks · 3 running tasks',
      fixedNow
    );
    expect(jules?.used).toBe(14);
    expect(jules?.limit).toBe(300);
    expect(jules?.remaining).toBe(286);
    expect(jules?.secondaryUsed).toBe(3);
  });

  it('extracts NotebookLM Audio/Video Overview usage and routes via parseSurfaceText', () => {
    const nlm = parseSurfaceText(
      'notebooklm.google.com',
      'NotebookLM Ultra · 4 / 20 Audio Overviews used today',
      fixedNow
    );
    expect(nlm?.used).toBe(4);
    expect(nlm?.limit).toBe(20);
    expect(nlm?.tierHint).toBe('NotebookLM Ultra');

    const directNlm = parseNotebookLmPageText('12 audio overviews remaining today', fixedNow);
    expect(directNlm?.remaining).toBe(12);
  });

  it('extracts optional Claude.ai and ChatGPT/Codex 5h & weekly usage percentages', () => {
    const claude = parseSurfaceText(
      'claude.ai',
      'Claude Pro · Plan usage limits · Current session 38% used · Resets in 3 hr 15 min · All models 22% used · Resets Thu 10:00 AM',
      fixedNow
    );
    expect(claude).not.toBeNull();
    expect(claude?.poolId).toBe('claude-code');
    expect(claude?.primaryRemainingPct).toBe(62);
    expect(claude?.weeklyRemainingPct).toBe(78);
    expect(claude?.tierHint).toBe('Claude Pro');
    expect(claude?.exactPrimaryResetAt).toBe('2026-12-10T21:15:00.000Z');

    const claudeWall = parseClaudeUsagePageText(
      "You've reached your usage limit. Resets in 1 hour 30 minutes.",
      fixedNow
    );
    expect(claudeWall?.primaryRemainingPct).toBe(0);

    const codex = parseSurfaceText(
      'chatgpt.com',
      'ChatGPT Plus · Codex Usage limits · 5-hour usage limit: 61% remaining · Resets in 2 hours 40 minutes · Weekly usage limit: 78% remaining',
      fixedNow
    );
    expect(codex).not.toBeNull();
    expect(codex?.poolId).toBe('openai-codex');
    expect(codex?.primaryRemainingPct).toBe(61);
    expect(codex?.weeklyRemainingPct).toBe(78);
    expect(codex?.tierHint).toBe('ChatGPT Plus');

    const codexUsed = parseChatGptUsagePageText(
      'Codex Usage limits · 5-hour limit 45% used · Weekly limit 25% used',
      fixedNow
    );
    expect(codexUsed?.primaryRemainingPct).toBe(55);
    expect(codexUsed?.weeklyRemainingPct).toBe(75);

    const grokUsed = parseSurfaceText(
      'grok.com',
      'Grok Ultra · Shared weekly pool · 28% used · Resets Mon 12:00 AM',
      fixedNow
    );
    expect(grokUsed).not.toBeNull();
    expect(grokUsed?.poolId).toBe('xai-grok');
    expect(grokUsed?.primaryRemainingPct).toBe(72);
    expect(grokUsed?.weeklyRemainingPct).toBe(72);
    expect(grokUsed?.tierHint).toBe('Grok Ultra');

    const grokWall = parseSurfaceText(
      'grok.com',
      "Grok Super · Weekly usage limit · You've reached your weekly limit. Resets in 2 days.",
      fixedNow
    );
    expect(grokWall?.weeklyRemainingPct).toBe(0);
    expect(grokWall?.tierHint).toBe('Grok Super');

    const grokChatNoise = parseSurfaceText('grok.com', 'Here is a summary: 40% used by module A.', fixedNow);
    expect(grokChatNoise).toBeNull();
  });

  it('never takes a weekly number or reset for the 5-hour one', () => {
    const idleSession = parseClaudeUsagePageText('Current session · Starts when a message is sent · Weekly limits · All models 22% used · Resets in 9 hr', fixedNow);
    expect(idleSession).toMatchObject({ weeklyRemainingPct: 78 });
    expect(idleSession?.primaryRemainingPct).toBeUndefined();
    expect(idleSession?.exactPrimaryResetAt).toBeUndefined();

    const mixedWording = parseChatGptUsagePageText('Codex Usage limits · 5-hour limit 45% used · Weekly limit 75% remaining · Resets in 20 hours', fixedNow);
    expect(mixedWording).toMatchObject({ primaryRemainingPct: 55, weeklyRemainingPct: 75, exactPrimaryResetAt: null });

    const claudePostReset = parseClaudeUsagePageText(
      'Claude Max 20x · Plan usage limits · Current session: Starts when you send a message · All models 0% used',
      fixedNow
    );
    expect(claudePostReset).toMatchObject({ primaryRemainingPct: 100, weeklyRemainingPct: 100, exactPrimaryResetAt: null });

    const codexPostReset = parseChatGptUsagePageText(
      'ChatGPT Pro · Codex Usage limits · 5-hour usage limit: Starts when you send a message · Weekly usage limit 0% used',
      fixedNow
    );
    expect(codexPostReset).toMatchObject({ primaryRemainingPct: 100, weeklyRemainingPct: 100, exactPrimaryResetAt: null });

    const geminiUsage = parseGeminiAppPageText(
      'Google AI Ultra · Usage limits · 5-hour limit 100% remaining · Weekly limit 0% used',
      fixedNow
    );
    expect(geminiUsage).toMatchObject({ primaryRemainingPct: 100, weeklyRemainingPct: 100 });
  });

  it('validates and rejects malformed POOLDECK_EXT_TELEMETRY_V1 bridge payloads including cloud-credits and optional Claude/Codex', () => {
    const valid = validateExtensionTelemetryMessage({
      type: 'POOLDECK_EXT_TELEMETRY_V1',
      version: '2.2.0',
      sentAt: fixedNow.toISOString(),
      observations: {
        'google-flow': {
          poolId: 'google-flow',
          capturedAt: fixedNow.toISOString(),
          surfaceHost: 'flow.google.com',
          confidence: 'high',
          remaining: 25040,
          limit: 25050,
          used: 10,
          summary: '25,040 / 25,050 Flow credits left',
        },
        'cloud-credits': {
          poolId: 'cloud-credits',
          capturedAt: fixedNow.toISOString(),
          surfaceHost: 'aistudio.google.com',
          confidence: 'high',
          activePromoUsd: 99.46,
          prepayBalanceUsd: 4.83,
          apiBillingMode: 'prepay_ai_studio',
          summary: 'AI Studio Billing: $99.46 promo credits · Prepay $4.83',
        },
        'claude-code': {
          poolId: 'claude-code',
          capturedAt: fixedNow.toISOString(),
          surfaceHost: 'claude.ai',
          confidence: 'high',
          primaryRemainingPct: 62,
          weeklyRemainingPct: 78,
          summary: 'Claude.ai: 62% 5h left · 78% wk left',
        },
        'unknown-pool': {
          poolId: 'unknown-pool',
          capturedAt: fixedNow.toISOString(),
        },
      },
    });
    expect(valid).not.toBeNull();
    expect(valid?.observations).toHaveLength(3);
    expect(valid?.observations.map((o) => o.poolId)).toEqual([
      'google-flow',
      'cloud-credits',
      'claude-code',
    ]);
    expect(valid?.observations[2].weeklyRemainingPct).toBe(78);

    expect(validateExtensionTelemetryMessage({ type: 'WRONG_TYPE' })).toBeNull();
  });
});
