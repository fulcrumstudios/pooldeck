import { describe, expect, it } from 'vitest';
// @ts-expect-error ESM script module without TS declaration
import { extractLatestCodexRateLimitsFromText, normalizeCodexObservation } from '../../scripts/providers/codex.mjs';
// @ts-expect-error ESM script module without TS declaration
import { aggregateClaudeSessions, extractClaudeCostStatesFromText } from '../../scripts/providers/claude.mjs';

describe('providerTelemetry (Codex & Claude local adapters)', () => {
  it('parses Codex rate_limits by window_minutes, tolerates trailing partial JSONL, and detects reset_expected', () => {
    const sample = [
      JSON.stringify({
        timestamp: '2026-12-11T10:00:00Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          rate_limits: {
            plan_type: 'plus',
            primary: { used_percent: 39, window_minutes: 300, resets_at: 1797060799 },
            secondary: { used_percent: 22, window_minutes: 10080, resets_at: 1797628283 },
          },
        },
      }),
      '{"truncated_trailing_line":',
    ].join('\n');

    const raw = extractLatestCodexRateLimitsFromText(sample);
    expect(raw).not.toBeNull();

    // Live within the 5h-bucket freshness window (sampled 2h ago, before reset)
    const live = normalizeCodexObservation(raw, Date.parse('2026-12-11T12:00:00Z'));
    expect(live.primaryRemainingPct).toBe(61);
    expect(live.weeklyRemainingPct).toBe(78);
    expect(live.planType).toBe('plus');
    expect(live.freshnessState).toBe('live');

    // Sampled 7h ago (> CODEX_LIVE_WINDOW_MS) but before reset -> stale, not live
    const old = normalizeCodexObservation(raw, Date.parse('2026-12-11T17:00:00Z'));
    expect(old.freshnessState).toBe('stale');
    expect(old.primaryRemainingPct).toBe(61);

    // Past 5h reset -> honest reset_expected instead of stale depleted quota
    const afterReset = normalizeCodexObservation(raw, 1797070000 * 1000);
    expect(afterReset.freshnessState).toBe('reset_expected');
    expect(afterReset.primaryRemainingPct).toBe(100);
    expect(afterReset.weeklyRemainingPct).toBe(78);
  });

  it('deduplicates cumulative Claude Code cost-state snapshots per sessionId without double-summing', () => {
    const nowMs = Date.parse('2026-12-11T12:00:00Z');
    const twoHoursAgo = nowMs - 2 * 3600 * 1000;
    const sample = [
      JSON.stringify({
        type: 'cost-state',
        sessionId: 'sess-A',
        totalCostUSD: 1.25,
        startTime: twoHoursAgo,
        modelUsage: { 'claude-opus-5-5': { inputTokens: 100 } },
      }),
      JSON.stringify({
        type: 'cost-state',
        sessionId: 'sess-A',
        totalCostUSD: 3.1, // cumulative update of same session!
        startTime: twoHoursAgo,
        modelUsage: { 'claude-opus-5-5': { inputTokens: 250 } },
      }),
      JSON.stringify({
        type: 'cost-state',
        sessionId: 'sess-B',
        totalCostUSD: 2.0,
        startTime: nowMs - 2 * 24 * 3600 * 1000,
        modelUsage: { 'claude-sonnet-5-5': { inputTokens: 120 } },
      }),
    ].join('\n');

    const extracted = extractClaudeCostStatesFromText(sample, 'fallback', twoHoursAgo);
    expect(extracted.size).toBe(2);

    const agg = aggregateClaudeSessions(Array.from(extracted.values()), nowMs);
    expect(agg.subscriptionQuotaKnown).toBe(false);
    expect(agg.observedApiActivityUsd5h).toBe(3.1);
    expect(agg.observedApiActivityUsd7d).toBe(5.1); // 3.1 + 2.0 (NOT 1.25 + 3.1 + 2.0!)
    expect(agg.recentSessions5h).toBe(1);
    expect(agg.recentSessions7d).toBe(2);
  });

  it('counts a session that started hours ago but is still running as recent activity', () => {
    const nowMs = Date.parse('2026-12-11T12:00:00Z');
    const hour = 3600 * 1000;
    const line = JSON.stringify({ type: 'cost-state', sessionId: 'long', totalCostUSD: 9, startTime: nowMs - 7 * hour, totalDuration: 6.5 * hour });
    const agg = aggregateClaudeSessions([...extractClaudeCostStatesFromText(line).values()], nowMs);
    expect(agg.observedApiActivityUsd5h).toBe(9);
    expect(agg.lastActivityAt).toBe('2026-12-11T11:30:00.000Z');
    expect(agg.estimatedPrimaryResetAt).toBeNull(); // the 5h window it opened has already ended
  });
});
