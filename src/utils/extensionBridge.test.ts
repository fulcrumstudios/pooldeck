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
});
