import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildFreshState } from '../data/plans';
import { broadcastSummaryToExtension, isExtensionHello, validateExtensionTelemetryMessage } from './extensionBridge';

const NOW = new Date('2026-12-22T15:00:00.000Z');
const read = (...observations: unknown[]) =>
  validateExtensionTelemetryMessage({ type: 'POOLDECK_EXT_TELEMETRY_V1', version: '2.2.0', sentAt: NOW.toISOString(), observations: { ...observations } }, NOW)?.observations;
const flow = { poolId: 'google-flow', capturedAt: '2026-12-22T14:00:00.000Z', surfaceHost: 'flow.google.com', confidence: 'high', remaining: 24_472, limit: 25_000, summary: '24,472 left' };

describe('messages from the Chrome extension', () => {
  it('accepts only its own message type', () => {
    for (const raw of [null, 'x', [], {}, { type: 'POOLDECK_WEB_SUMMARY_V1' }, { type: 'POOLDECK_EXT_TELEMETRY_V1', observations: null }]) {
      expect(validateExtensionTelemetryMessage(raw, NOW)).toBeNull();
    }
    expect(isExtensionHello({ type: 'POOLDECK_EXT_HELLO_V1' })).toBe(true);
    expect(isExtensionHello(null)).toBe(false);
  });

  it('keeps known fields with plausible numbers and drops the rest', () => {
    expect(read({ ...flow, used: -5, secondaryUsed: 1e9, exactPrimaryResetAt: 'soon', apiBillingMode: 'free', visible: false, id: 'hijack' })).toEqual([
      expect.objectContaining({ poolId: 'google-flow', remaining: 24_472, limit: 25_000, used: undefined, secondaryUsed: undefined, exactPrimaryResetAt: undefined, apiBillingMode: undefined }),
    ]);
    expect(read({ ...flow, visible: false, id: 'hijack' })?.[0]).not.toHaveProperty('visible');
  });

  it('drops captures of unknown pools, without numbers, without a time, or from the future', () => {
    expect(
      read(null, { ...flow, poolId: 'antigravity' }, { ...flow, remaining: undefined, limit: undefined }, { ...flow, capturedAt: 'yesterday' }, { ...flow, capturedAt: '2026-12-22T16:00:00.000Z' })
    ).toEqual([]);
  });
});

describe('the summary for the extension popup', () => {
  afterEach(() => vi.restoreAllMocks());

  it('fills every number the popup shows and nothing personal', () => {
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    const state = buildFreshState('ai_ultra_20x', 15, true, NOW);
    state.googleLiveSync.connectedEmail = 'someone@example.com';
    broadcastSummaryToExtension(state, NOW);

    const [message, target] = post.mock.calls[0] as unknown as [{ type: string; summary: Record<string, unknown> }, string];
    expect(target).toBe(window.location.origin);
    expect(message.type).toBe('POOLDECK_WEB_SUMMARY_V1');
    expect(message.summary).toMatchObject({ tierName: 'Ultra 20x', flowRemaining: 25_000, balanceScore: expect.any(Number), unverifiedGapCount: expect.any(Number) });
    expect(message.summary).toHaveProperty('coolestPoolName');
    expect(JSON.stringify(message)).not.toContain('someone@example.com');
  });

  it('forwards exact Antigravity reset, observation time, and rolling cadence without letting unrelated edits postpone refills', () => {
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    const state = buildFreshState('ai_ultra_20x', 15, true, NOW);
    const observedAt = new Date(NOW.getTime() - 4 * 3600_000).toISOString();
    const exactPrimary = new Date(NOW.getTime() + 10 * 60_000).toISOString();
    const exactWeekly = new Date(NOW.getTime() + 4 * 24 * 3600_000).toISOString();
    state.pools['antigravity'] = {
      ...state.pools['antigravity'],
      primaryRemainingPct: 5,
      weeklyRemainingPct: 70,
      quotaObservedAt: observedAt,
      exactPrimaryResetAt: exactPrimary,
      exactWeeklyResetAt: exactWeekly,
    };

    broadcastSummaryToExtension(state, NOW);
    const [message] = post.mock.calls[0] as unknown as [{ type: string; summary: Record<string, unknown> }];
    expect(message.summary).toMatchObject({
      updatedAt: NOW.toISOString(),
      agyGemini5h: 5,
      agyGeminiWk: 70,
      agyCadence: 'rolling_5h_weekly',
      agyObservedAt: observedAt,
      agyPrimaryResetAt: exactPrimary,
      agyWeeklyResetAt: exactWeekly,
    });
  });

  it('derives Antigravity primary reset from windowStartedAt when exactPrimaryResetAt is absent and respects weekly_only cadence', () => {
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});

    // Rolling tier with windowStartedAt but no exactPrimaryResetAt.
    const pro = buildFreshState('ai_pro', 15, true, NOW);
    const startedAt = new Date(NOW.getTime() - 2 * 3600_000).toISOString();
    pro.pools['antigravity'] = {
      ...pro.pools['antigravity'],
      primaryRemainingPct: 30,
      weeklyRemainingPct: 80,
      quotaObservedAt: new Date(NOW.getTime() - 30 * 60_000).toISOString(),
      windowStartedAt: startedAt,
      exactPrimaryResetAt: null,
    };
    broadcastSummaryToExtension(pro, NOW);
    const [proMsg] = post.mock.calls[0] as unknown as [{ summary: Record<string, unknown> }];
    expect(proMsg.summary).toMatchObject({
      agyCadence: 'rolling_5h_weekly',
      agyPrimaryResetAt: new Date(Date.parse(startedAt) + 5 * 3600_000).toISOString(),
    });

    // Weekly-only tier (Free / AI Plus) suppresses 5h primary reset and forwards weekly reset.
    const plus = buildFreshState('ai_plus', 15, true, NOW);
    const weeklyReset = new Date(NOW.getTime() + 5 * 24 * 3600_000).toISOString();
    plus.pools['antigravity'] = {
      ...plus.pools['antigravity'],
      primaryRemainingPct: 25,
      weeklyRemainingPct: 25,
      quotaObservedAt: NOW.toISOString(),
      exactPrimaryResetAt: new Date(NOW.getTime() + 60 * 60_000).toISOString(),
      exactWeeklyResetAt: weeklyReset,
    };
    broadcastSummaryToExtension(plus, NOW);
    const [plusMsg] = post.mock.calls[1] as unknown as [{ summary: Record<string, unknown> }];
    expect(plusMsg.summary).toMatchObject({
      agyCadence: 'weekly_only',
      agyPrimaryResetAt: null,
      agyWeeklyResetAt: weeklyReset,
    });
  });
});
