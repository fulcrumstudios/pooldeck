import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDashboardStore } from '../store/useDashboardStore';
import { buildDemoUltraState } from '../data/plans';
import {
  DEFAULT_AGY_BRIDGE_URL,
  clearBridgePoolFlags,
  fetchMultiProviderUsageFromBridge,
  isAllowedLocalBridgeUrl,
  parseAgyUsageOutput,
  postOutcomeEventToBridge,
  requestHighEffortCouncilViaBridge,
  resolveLocalBridgeBase,
  runHighEffortCouncilViaBridge,
  syncLocalBridgeTelemetry,
} from './localBridge';
import {
  fetchSessionAwarenessStatusFromBridge,
  installSessionAwarenessViaBridge,
  uninstallSessionAwarenessViaBridge,
} from './sessionAwarenessBridge';
import { polishTopNextMoveCards } from './aiAdvisor';
// @ts-expect-error ESM script module without TS declaration
import { parseAgyUsageJson } from '../../scripts/providers/normalize.mjs';
import type { NextMoveCard, PromptOutcomeEvent } from '../types/dashboard';

const UNSAFE_URLS = [
  'https://evil.example.com',
  'http://192.168.1.50:47321',
  'http://127.0.0.1.evil.com:47321',
  'http://user:pass@127.0.0.1:47321',
  'file:///C:/Windows/system32',
  'javascript:alert(1)',
  'ftp://localhost:47321',
  'not a url',
];

describe('isAllowedLocalBridgeUrl / resolveLocalBridgeBase', () => {
  it('accepts only plain loopback http(s) URLs', () => {
    expect(isAllowedLocalBridgeUrl('http://127.0.0.1:47321')).toBe(true);
    expect(isAllowedLocalBridgeUrl('http://localhost:9999/')).toBe(true);
    expect(isAllowedLocalBridgeUrl('https://localhost')).toBe(true);
    for (const url of UNSAFE_URLS) expect(isAllowedLocalBridgeUrl(url), url).toBe(false);
  });

  it('normalizes the base URL, defaults empty input, and rejects unsafe values', () => {
    expect(resolveLocalBridgeBase('  http://127.0.0.1:47321///  ')).toBe('http://127.0.0.1:47321');
    expect(resolveLocalBridgeBase('')).toBe(DEFAULT_AGY_BRIDGE_URL);
    expect(resolveLocalBridgeBase(undefined)).toBe(DEFAULT_AGY_BRIDGE_URL);
    for (const url of UNSAFE_URLS) expect(resolveLocalBridgeBase(url), url).toBeNull();
  });
});

describe('bridge fetch helpers never contact non-loopback URLs', () => {
  const fetchSpy = vi.fn();

  beforeEach(() => {
    fetchSpy.mockReset();
    vi.stubGlobal('fetch', fetchSpy);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('short-circuits every helper for a stored remote bridge URL', async () => {
    const evil = 'https://evil.example.com';
    const state = buildDemoUltraState(new Date('2026-12-10T10:00:00Z'));

    expect(await fetchMultiProviderUsageFromBridge(evil)).toBeNull();
    expect(await postOutcomeEventToBridge({} as PromptOutcomeEvent, evil)).toBe(false);
    expect(
      await runHighEffortCouncilViaBridge(
        { focusTopic: '', includeWebResearch: false, seats: [], contextSummary: '' },
        evil
      )
    ).toBeNull();
    expect(await syncLocalBridgeTelemetry(state, evil)).toBeNull();
    expect(await clearBridgePoolFlags(['cloud-credits'], evil)).toBe(false);
    expect(await fetchSessionAwarenessStatusFromBridge(evil)).toBeNull();
    expect(await installSessionAwarenessViaBridge(state, { bridgeUrl: evil })).toBeNull();
    expect(await uninstallSessionAwarenessViaBridge({ bridgeUrl: evil })).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('prompt polish skips the bridge engine (no fetch) when the stored bridge URL is remote', async () => {
    const state = buildDemoUltraState(new Date('2026-12-10T10:00:00Z'));
    state.agySyncConfig = { ...state.agySyncConfig, bridgeUrl: 'https://evil.example.com' };
    state.advisorConfig = { ...state.advisorConfig, savedApiKey: '' };
    const card = {
      id: 'c1',
      projectId: 'p1',
      title: 'T',
      promptText: 'P',
      deliverable: 'D',
      handoffBrief: { openDecisions: [], whereLeftOff: '' },
    } as unknown as NextMoveCard;
    // Bridge refused + no API key -> the "no engine configured" error, with zero network calls
    await expect(polishTopNextMoveCards([card], state)).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('calls a loopback bridge normally', async () => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    expect(await postOutcomeEventToBridge({} as PromptOutcomeEvent, 'http://localhost:47321/')).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith('http://localhost:47321/prompt-outcomes', expect.any(Object));
  });

  it('distinguishes invalid_origin, http 409/500, timeout, invalid_json, offline, and ok in requestHighEffortCouncilViaBridge', async () => {
    const payload = { focusTopic: 'Test', includeWebResearch: false, seats: [] as [], contextSummary: '' };

    const badOrigin = await requestHighEffortCouncilViaBridge(payload, 'https://evil.example.com');
    expect(badOrigin).toMatchObject({ ok: false, kind: 'invalid_origin' });
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'A council deliberation is already running.', runningSince: '2026-12-26T23:00:00Z' }), { status: 409 })
    );
    expect(await requestHighEffortCouncilViaBridge(payload)).toMatchObject({
      ok: false,
      kind: 'http',
      status: 409,
      message: 'A council deliberation is already running.',
      runningSince: '2026-12-26T23:00:00Z',
    });

    fetchSpy.mockResolvedValueOnce(new Response('Internal error', { status: 500 }));
    expect(await requestHighEffortCouncilViaBridge(payload)).toMatchObject({
      ok: false,
      kind: 'http',
      status: 500,
    });

    fetchSpy.mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'));
    expect(await requestHighEffortCouncilViaBridge(payload)).toMatchObject({ ok: false, kind: 'timeout' });

    // Real abort via timer
    fetchSpy.mockImplementationOnce((_url: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
    expect(await requestHighEffortCouncilViaBridge(payload, undefined, 10)).toMatchObject({ ok: false, kind: 'timeout' });

    fetchSpy.mockResolvedValueOnce(new Response('{bad json', { status: 200 }));
    expect(await requestHighEffortCouncilViaBridge(payload)).toMatchObject({ ok: false, kind: 'invalid_json' });

    fetchSpy.mockResolvedValueOnce(Response.json({ ok: true }));
    expect(await requestHighEffortCouncilViaBridge(payload)).toMatchObject({ ok: false, kind: 'invalid_json' });

    fetchSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await requestHighEffortCouncilViaBridge(payload)).toMatchObject({ ok: false, kind: 'offline' });

    const validSession = {
      id: 'council-1',
      ranAt: '2026-12-26T23:00:00.000Z',
      focusTopic: 'Test',
      mode: 'live_bridge' as const,
      includedWebResearch: false,
      seats: [],
      consensusSummary: 'Done',
      proposals: [],
    };
    fetchSpy.mockResolvedValueOnce(Response.json(validSession));
    expect(await requestHighEffortCouncilViaBridge(payload)).toEqual({ ok: true, data: validSession });
  });
});

describe('store bridge URL validation', () => {
  beforeEach(() => useDashboardStore.getState().resetAllData());

  it('refuses to store a non-loopback bridge URL and accepts loopback ones', () => {
    const store = useDashboardStore.getState();
    store.updateAgyBridgeUrl('http://localhost:5555');
    expect(useDashboardStore.getState().agySyncConfig.bridgeUrl).toBe('http://localhost:5555');

    store.updateAgyBridgeUrl('https://evil.example.com');
    expect(useDashboardStore.getState().agySyncConfig.bridgeUrl).toBe('http://localhost:5555');

    store.updateAgyBridgeUrl('   ');
    expect(useDashboardStore.getState().agySyncConfig.bridgeUrl).toBe(DEFAULT_AGY_BRIDGE_URL);
  });

  it('resets an unsafe persisted/imported bridge URL to the loopback default', () => {
    const imported = buildDemoUltraState(new Date('2026-12-10T10:00:00Z'));
    imported.agySyncConfig = { ...imported.agySyncConfig, bridgeUrl: 'http://10.0.0.5:47321' };
    useDashboardStore.getState().importBackupState(imported);
    expect(useDashboardStore.getState().agySyncConfig.bridgeUrl).toBe(DEFAULT_AGY_BRIDGE_URL);
  });
});

describe('canonical agy usage parsing (web parser == Node normalize.mjs)', () => {
  const EDGE_JSON = JSON.stringify({
    command: {
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              // NaN fraction must not poison the result (treated as full)
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: Number.NaN, reset_time: 'garbage' },
              // empty `window` falls back to name; >1 fraction is an already-scaled percentage
              { id: 'gemini-5h', window: '', name: 'Five Hour Limit Remaining', remaining_fraction: 42.4 },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-weekly', window: 'weekly', remaining_fraction: -0.2, reset_time: '2026-12-15T00:46:50Z' },
              { id: '3p-5h', window: '5h', remaining_fraction: 0.004 },
            ],
          },
          { name: 'Unknown Group', buckets: [{ id: 'x', window: '5h', remaining_fraction: 0.1 }] },
        ],
      },
    },
  });

  it('produces identical numbers and reset times from both parsers, including edge cases', () => {
    const now = new Date('2026-12-10T00:00:00Z');
    const web = parseAgyUsageOutput(EDGE_JSON, now);
    const node = parseAgyUsageJson(EDGE_JSON, now) as Record<string, Record<string, unknown>>;

    expect(web.groups.map((g) => g.poolId).sort()).toEqual(Object.keys(node).sort());
    for (const g of web.groups) {
      const patch = node[g.poolId];
      expect(patch.primaryRemainingPct).toBe(g.fiveHourRemainingPct);
      expect(patch.weeklyRemainingPct).toBe(g.weeklyRemainingPct);
      expect(patch.exactPrimaryResetAt).toBe(g.fiveHourResetAt);
      expect(patch.exactWeeklyResetAt).toBe(g.weeklyResetAt);
      expect(patch.verifiedSource).toBe('agy_cli_live');
      expect(patch.lastVerifiedAt).toBe(now.toISOString());
    }

    const gemini = web.groups.find((g) => g.poolId === 'antigravity')!;
    expect(gemini.weeklyRemainingPct).toBe(100);
    expect(gemini.weeklyResetAt).toBeNull();
    expect(gemini.fiveHourRemainingPct).toBe(42);

    const partner = web.groups.find((g) => g.poolId === 'antigravity-partner')!;
    expect(partner.weeklyRemainingPct).toBe(0);
    expect(partner.weeklyResetAt).toBe('2026-12-15T00:46:50.000Z');
    expect(partner.fiveHourRemainingPct).toBe(0);
  });

  it('returns an empty patch / throws consistently for payloads without recognizable groups', () => {
    const empty = JSON.stringify({ command: { data: { groups: [{ name: 'Mystery', buckets: [] }] } } });
    expect(parseAgyUsageJson(empty)).toEqual({});
    expect(() => parseAgyUsageOutput(empty)).toThrow(/No recognized Antigravity model groups/);
    expect(() => parseAgyUsageOutput(JSON.stringify({ foo: 1 }))).toThrow(/command\.data\.groups/);
  });
});
