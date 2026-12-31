/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "https://flow.google.com/" }
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NOW = new Date('2026-12-10T18:00:00.000Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3600_000).toISOString();

type AlarmListener = (alarm: { name: string }) => void;
type StorageListener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;
type MessageListener = (message: unknown, sender: { id?: string }, sendResponse: (response?: unknown) => void) => boolean | void;

/** Stands in for Chrome: `saved` is what the extension has in its storage. */
function installChrome(saved: Record<string, unknown> = {}) {
  const event = <L = () => void>() => ({ addListener: vi.fn<(listener: L) => void>() });
  const onMessage = event<MessageListener>();
  const runtime = {
    id: 'pooldeck' as string | undefined,
    lastError: undefined as { message: string } | undefined,
    onInstalled: event(),
    onStartup: event(),
    onMessage,
    sendMessage: vi.fn((message: unknown, done?: (response?: unknown) => void) => {
      let responded = false;
      const sendResponse = (response?: unknown) => {
        if (responded) return;
        responded = true;
        done?.(response);
      };
      for (const [listener] of onMessage.addListener.mock.calls) {
        if (listener(message, { id: runtime.id }, sendResponse) === true) return;
      }
      done?.(undefined);
    }),
    getManifest: () => ({ version: '9.9.9' }),
  };
  const chrome = {
    runtime,
    storage: {
      local: {
        get: vi.fn((_keys: string[], done: (items: Record<string, unknown>) => void) => done(structuredClone(saved))),
        set: vi.fn((items: Record<string, unknown>, done?: () => void) => { Object.assign(saved, items); done?.(); }),
      },
      onChanged: event<StorageListener>(),
    },
    alarms: { onAlarm: event<AlarmListener>(), create: vi.fn(), clear: vi.fn() },
    action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn(), setTitle: vi.fn() },
    permissions: { onAdded: event(), onRemoved: event(), contains: vi.fn(async () => false), request: vi.fn(async () => true), remove: vi.fn(async () => true) },
    scripting: { getRegisteredContentScripts: vi.fn(async () => []), registerContentScripts: vi.fn(async () => {}), unregisterContentScripts: vi.fn(async () => {}) },
  };
  vi.stubGlobal('chrome', chrome);
  return { chrome, saved };
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.title = '';
  // Observers of a test watch its body, so the next test needs its own.
  document.body = document.createElement('body');
});

describe('toolbar badge', () => {
  const summary = (hours: number) => ({ pooldeck_web_summary: { updatedAt: hoursAgo(hours), agyGemini5h: 10, agyGeminiWk: 80, flowRemaining: 900 } });
  const loadBackground = async (saved: Record<string, unknown> = {}) => {
    const env = installChrome(saved);
    await import('../../extension/src/background');
    return {
      ...env,
      fireInstalled: () => env.chrome.runtime.onInstalled.addListener.mock.calls[0][0](),
      fireStartup: () => env.chrome.runtime.onStartup.addListener.mock.calls[0][0](),
      fireAlarm: (name = 'pooldeck-badge-refresh') => env.chrome.alarms.onAlarm.addListener.mock.calls[0][0]({ name }),
      fireStorageChanged: (changes: Record<string, { newValue?: unknown }>, area = 'local') =>
        env.chrome.storage.onChanged.addListener.mock.calls[0][0](changes, area),
    };
  };

  it.each([
    ['the number of a window that is still running', summary(1), '10%'],
    ['the refilled quota once the window has ended, up to what is left of the week', summary(6), '80%'],
    ['Flow credits when no percentage is known', { pooldeck_web_summary: { updatedAt: hoursAgo(1), flowRemaining: 900 } }, '900'],
    ['nothing when nothing is known', {}, ''],
  ])('shows %s', async (_what, saved, text) => {
    const { chrome, fireInstalled } = await loadBackground(saved);
    fireInstalled();
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text });
  });

  it('schedules a one-shot alarm for the earliest future 5h refill and clears it once refilled', async () => {
    const geminiReset = new Date(NOW.getTime() + 90 * 60_000).toISOString();
    const { chrome, fireInstalled, fireAlarm } = await loadBackground({
      pooldeck_web_summary: { updatedAt: hoursAgo(1), agyGemini5h: 20, agyGeminiWk: 80 },
      pooldeck_ext_observations: {
        'gemini-app': { poolId: 'gemini-app', capturedAt: hoursAgo(1), surfaceHost: 'gemini.google.com', confidence: 'high', primaryRemainingPct: 0, exactPrimaryResetAt: geminiReset, summary: 'Gemini App 5h limit reached' },
      },
    });

    fireInstalled();
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '0%' });
    expect(chrome.alarms.create).toHaveBeenCalledTimes(1);
    expect(chrome.alarms.create).toHaveBeenLastCalledWith('pooldeck-badge-refresh', { when: Date.parse(geminiReset) });
    expect(chrome.alarms.clear).not.toHaveBeenCalled();

    vi.setSystemTime(Date.parse(geminiReset));
    fireAlarm();
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '20%' });
    expect(chrome.alarms.create).toHaveBeenCalledTimes(2);
    expect(chrome.alarms.create).toHaveBeenLastCalledWith('pooldeck-badge-refresh', { when: NOW.getTime() + 4 * 3600_000 });

    vi.setSystemTime(NOW.getTime() + 4 * 3600_000);
    fireAlarm();
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '80%' });
    expect(chrome.alarms.create).toHaveBeenCalledTimes(2);
    expect(chrome.alarms.clear).toHaveBeenCalledWith('pooldeck-badge-refresh');
  });

  it.each([
    ['empty storage', {}],
    ['Flow credits only', { pooldeck_web_summary: { updatedAt: hoursAgo(1), flowRemaining: 900 } }],
    ['an already refilled 5h window', summary(6)],
    ['a 5h pool already at 100%', { pooldeck_web_summary: { updatedAt: hoursAgo(1), agyGemini5h: 100, agyGeminiWk: 100 } }],
    ['a 5h pool already at or above weekly headroom', { pooldeck_web_summary: { updatedAt: hoursAgo(1), agyGemini5h: 60, agyGeminiWk: 50 } }],
  ])('clears the alarm without scheduling one for %s', async (_what, saved) => {
    const { chrome, fireStartup } = await loadBackground(saved);
    fireStartup();
    expect(chrome.alarms.create).not.toHaveBeenCalled();
    expect(chrome.alarms.clear).toHaveBeenCalledWith('pooldeck-badge-refresh');
  });

  it('reschedules or clears on storage changes and avoids duplicate work on cold MV3 wakes', async () => {
    const { chrome, saved, fireAlarm, fireStorageChanged } = await loadBackground(summary(1));

    // Importing the service worker should only register listeners, not eagerly run refresh().
    expect(chrome.storage.local.get).not.toHaveBeenCalled();
    expect(chrome.action.setBadgeText).not.toHaveBeenCalled();
    expect(chrome.scripting.getRegisteredContentScripts).not.toHaveBeenCalled();
    expect(chrome.permissions.contains).not.toHaveBeenCalled();
    expect(chrome.alarms.create).not.toHaveBeenCalled();
    expect(chrome.alarms.clear).not.toHaveBeenCalled();

    // Unrelated alarm / storage events do no work.
    fireAlarm('other-alarm');
    fireStorageChanged({ unrelated: { newValue: 1 } }, 'local');
    fireStorageChanged({ pooldeck_web_summary: { newValue: {} } }, 'sync');
    expect(chrome.storage.local.get).not.toHaveBeenCalled();

    // Cold storage wake updates badge + schedules one-shot alarm once, without syncing optional scripts.
    fireStorageChanged({ pooldeck_web_summary: { newValue: saved.pooldeck_web_summary } }, 'local');
    expect(chrome.storage.local.get).toHaveBeenCalledTimes(1);
    expect(chrome.action.setBadgeText).toHaveBeenCalledTimes(1);
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '10%' });
    expect(chrome.alarms.create).toHaveBeenCalledTimes(1);
    expect(chrome.alarms.create).toHaveBeenLastCalledWith('pooldeck-badge-refresh', { when: NOW.getTime() + 4 * 3600_000 });
    expect(chrome.scripting.getRegisteredContentScripts).not.toHaveBeenCalled();
    expect(chrome.permissions.contains).not.toHaveBeenCalled();

    // Cold alarm wake at reset runs updateBadge once and clears the alarm without syncing optional scripts.
    vi.setSystemTime(NOW.getTime() + 4 * 3600_000);
    fireAlarm();
    expect(chrome.storage.local.get).toHaveBeenCalledTimes(2);
    expect(chrome.action.setBadgeText).toHaveBeenCalledTimes(2);
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '80%' });
    expect(chrome.alarms.clear).toHaveBeenCalledTimes(1);
    expect(chrome.scripting.getRegisteredContentScripts).not.toHaveBeenCalled();
    expect(chrome.permissions.contains).not.toHaveBeenCalled();

    // Clearing/refilling storage clears any pending alarm.
    saved.pooldeck_web_summary = { updatedAt: new Date(NOW.getTime() + 4 * 3600_000).toISOString(), agyGemini5h: 100, agyGeminiWk: 100 };
    fireStorageChanged({ pooldeck_web_summary: { newValue: saved.pooldeck_web_summary } }, 'local');
    expect(chrome.alarms.clear).toHaveBeenCalledTimes(2);
    expect(chrome.alarms.create).toHaveBeenCalledTimes(1);
  });

  it('schedules Antigravity refill at exact agyPrimaryResetAt and keeps it pinned across unrelated summary updates', async () => {
    const exactReset = new Date(NOW.getTime() + 10 * 60_000).toISOString();
    const observedAt = hoursAgo(4);
    const { chrome, saved, fireInstalled, fireAlarm, fireStorageChanged } = await loadBackground({
      pooldeck_web_summary: {
        updatedAt: NOW.toISOString(),
        agyGemini5h: 5,
        agyGeminiWk: 70,
        agyCadence: 'rolling_5h_weekly',
        agyObservedAt: observedAt,
        agyPrimaryResetAt: exactReset,
      },
    });

    fireInstalled();
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '5%' });
    expect(chrome.alarms.create).toHaveBeenLastCalledWith('pooldeck-badge-refresh', { when: Date.parse(exactReset) });

    // Unrelated dashboard update 5 minutes later must NOT postpone the Antigravity refill.
    vi.setSystemTime(NOW.getTime() + 5 * 60_000);
    saved.pooldeck_web_summary = {
      ...(saved.pooldeck_web_summary as Record<string, unknown>),
      updatedAt: new Date(NOW.getTime() + 5 * 60_000).toISOString(),
      flowRemaining: 800,
    };
    fireStorageChanged({ pooldeck_web_summary: { newValue: saved.pooldeck_web_summary } }, 'local');
    expect(chrome.alarms.create).toHaveBeenLastCalledWith('pooldeck-badge-refresh', { when: Date.parse(exactReset) });

    // At the exact refill deadline (dashboard closed), badge jumps to weekly headroom (70%) and alarm clears.
    vi.setSystemTime(Date.parse(exactReset));
    fireAlarm();
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '70%' });
    expect(chrome.alarms.clear).toHaveBeenCalledWith('pooldeck-badge-refresh');
  });

  it('uses agyObservedAt + 5h when agyPrimaryResetAt is absent instead of postponing to updatedAt + 5h', async () => {
    const observedAt = hoursAgo(3);
    const { chrome, fireInstalled } = await loadBackground({
      pooldeck_web_summary: {
        updatedAt: NOW.toISOString(),
        agyGemini5h: 15,
        agyGeminiWk: 80,
        agyCadence: 'rolling_5h_weekly',
        agyObservedAt: observedAt,
        agyPrimaryResetAt: null,
      },
    });

    fireInstalled();
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '15%' });
    expect(chrome.alarms.create).toHaveBeenLastCalledWith('pooldeck-badge-refresh', { when: NOW.getTime() + 2 * 3600_000 });
  });

  it('honors weekly_only Antigravity cadence without refilling after 5 hours', async () => {
    const weeklyReset = new Date(NOW.getTime() + 4 * 24 * 3600_000).toISOString();
    const { chrome, fireInstalled, fireAlarm } = await loadBackground({
      pooldeck_web_summary: {
        updatedAt: NOW.toISOString(),
        agyGemini5h: 20,
        agyGeminiWk: 80,
        agyCadence: 'weekly_only',
        agyObservedAt: NOW.toISOString(),
        agyPrimaryResetAt: null,
        agyWeeklyResetAt: weeklyReset,
      },
    });

    fireInstalled();
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '20%' });
    expect(chrome.alarms.create).toHaveBeenLastCalledWith('pooldeck-badge-refresh', { when: Date.parse(weeklyReset) });

    // 6 hours later (past 5h, before weekly reset): still 20%, still scheduled for weekly reset.
    vi.setSystemTime(NOW.getTime() + 6 * 3600_000);
    fireAlarm();
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '20%' });
    expect(chrome.alarms.create).toHaveBeenLastCalledWith('pooldeck-badge-refresh', { when: Date.parse(weeklyReset) });

    // At weekly reset: refills to 100% and clears alarm.
    vi.setSystemTime(Date.parse(weeklyReset));
    fireAlarm();
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '100' });
    expect(chrome.alarms.clear).toHaveBeenCalledWith('pooldeck-badge-refresh');
  });
});

describe('page observer', () => {
  const showOnPage = (text: string) => {
    const line = document.createElement('p');
    line.textContent = text;
    document.body.replaceChildren(line);
  };

  beforeEach(() => {
    // jsdom has no layout, so it knows no `innerText`.
    Object.defineProperty(document.body, 'innerText', { configurable: true, get: () => document.body.textContent });
  });

  it('saves what the page shows, and tries again when Chrome could not store it', async () => {
    const { chrome, saved } = installChrome();
    await import('../../extension/src/background');
    showOnPage('ULTRA · 950 Google Flow credits');
    await import('../../extension/src/content-observer');

    chrome.runtime.lastError = { message: 'QUOTA_BYTES quota exceeded' };
    await vi.advanceTimersByTimeAsync(2000);
    chrome.runtime.lastError = undefined;
    showOnPage('ULTRA · 950 Google Flow credits ');
    await vi.advanceTimersByTimeAsync(3000);
    expect(chrome.storage.local.set).toHaveBeenCalledTimes(2);

    showOnPage('ULTRA · 950 Google Flow credits');
    await vi.advanceTimersByTimeAsync(3000);
    expect(chrome.storage.local.set).toHaveBeenCalledTimes(2);
    expect(saved.pooldeck_ext_observations).toMatchObject({ 'google-flow': { remaining: 950 } });
  });

  it('notes from time to time that an unchanged number still holds', async () => {
    const { saved } = installChrome();
    await import('../../extension/src/background');
    showOnPage('ULTRA · 950 Google Flow credits');
    await import('../../extension/src/content-observer');
    await vi.advanceTimersByTimeAsync(2000);
    const capturedAt = () => (saved.pooldeck_ext_observations as Record<string, { capturedAt: string }>)['google-flow'].capturedAt;
    const first = capturedAt();

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    showOnPage('ULTRA · 950 Google Flow credits ');
    await vi.advanceTimersByTimeAsync(3000);
    expect(Date.parse(capturedAt())).toBeGreaterThan(Date.parse(first));
  });

  it('goes quiet on pages that outlive an update of the extension', async () => {
    const { chrome } = installChrome();
    await import('../../extension/src/background');
    showOnPage('ULTRA · 950 Google Flow credits');
    await import('../../extension/src/content-observer');
    chrome.runtime.id = undefined;
    await vi.advanceTimersByTimeAsync(2000);

    chrome.runtime.id = 'pooldeck';
    showOnPage('ULTRA · 700 Google Flow credits');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(chrome.storage.local.get).not.toHaveBeenCalled();
    expect(chrome.storage.local.set).not.toHaveBeenCalled();
  });

  it('serializes concurrent observations from two tabs through background so neither clobbers the other', async () => {
    const { chrome, saved } = installChrome();
    const { parseFlowPageText, parseGeminiAppPageText } = await import('../../extension/src/parsers');
    await import('../../extension/src/background');

    const pendingGets: Array<() => void> = [];
    const pendingSets: Array<() => void> = [];
    chrome.storage.local.get.mockImplementation((_keys: string[], done: (items: Record<string, unknown>) => void) => {
      pendingGets.push(() => done(structuredClone(saved)));
    });
    chrome.storage.local.set.mockImplementation((items: Record<string, unknown>, done?: () => void) => {
      pendingSets.push(() => {
        Object.assign(saved, items);
        done?.();
      });
    });

    try {
      // Tab 1: Google Flow observer.
      showOnPage('ULTRA · 950 Google Flow credits');
      vi.doMock('../../extension/src/parsers', () => ({
        parseSurfaceText: (_host: string, text: string, now: Date) => parseFlowPageText(text, now),
      }));
      vi.resetModules();
      await import('../../extension/src/content-observer');

      // Tab 2: Gemini App observer running concurrently in another tab.
      vi.doMock('../../extension/src/parsers', () => ({
        parseSurfaceText: (_host: string, _text: string, now: Date) =>
          parseGeminiAppPageText("You've reached your usage limit until 7:30 PM", now),
      }));
      vi.resetModules();
      await import('../../extension/src/content-observer');

      // Both tabs fire their initial scans simultaneously while storage callbacks are deferred.
      const flushMicrotasks = async () => {
        for (let i = 0; i < 6; i++) await Promise.resolve();
      };
      vi.advanceTimersByTime(2000);
      await flushMicrotasks();
      expect(chrome.runtime.sendMessage).toHaveBeenCalledTimes(2);
      // Only the first queued write reads storage; the second waits until the first write finishes.
      expect(pendingGets).toHaveLength(1);
      expect(pendingSets).toHaveLength(0);

      pendingGets.shift()!();
      expect(pendingSets).toHaveLength(1);
      pendingSets.shift()!();
      await flushMicrotasks();

      // Now the second queued write reads storage (seeing Tab 1's persisted Flow entry) and merges Gemini App.
      expect(pendingGets).toHaveLength(1);
      pendingGets.shift()!();
      expect(pendingSets).toHaveLength(1);
      pendingSets.shift()!();
      await flushMicrotasks();

      expect(saved.pooldeck_ext_observations).toMatchObject({
        'google-flow': { poolId: 'google-flow', remaining: 950 },
        'gemini-app': { poolId: 'gemini-app', primaryRemainingPct: 0 },
      });

      // Badge reflects the merged result after storage change fires.
      chrome.storage.local.get.mockImplementation((_keys: string[], done: (items: Record<string, unknown>) => void) => done(structuredClone(saved)));
      chrome.storage.onChanged.addListener.mock.calls[0][0]({ pooldeck_ext_observations: { newValue: saved.pooldeck_ext_observations } }, 'local');
      expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '0%' });
    } finally {
      vi.doUnmock('../../extension/src/parsers');
    }
  });

  it('prevents an older observation from overwriting a newer observation for the same pool', async () => {
    const newer = { poolId: 'google-flow', capturedAt: NOW.toISOString(), surfaceHost: 'flow.google.com', confidence: 'high', remaining: 900, summary: '900 left' };
    const { chrome, saved } = installChrome({ pooldeck_ext_observations: { 'google-flow': newer } });
    const { SAVE_OBS_MSG } = await import('../../extension/src/saved');
    await import('../../extension/src/background');

    const send = (observation: Record<string, unknown>) =>
      new Promise<unknown>((resolve) => chrome.runtime.sendMessage({ type: SAVE_OBS_MSG, observation }, resolve));

    await expect(send({ ...newer, capturedAt: hoursAgo(1), remaining: 950 })).resolves.toEqual({ ok: true });
    expect(chrome.storage.local.set).not.toHaveBeenCalled();
    expect(saved.pooldeck_ext_observations).toMatchObject({ 'google-flow': { remaining: 900 } });

    const later = new Date(NOW.getTime() + 60_000).toISOString();
    await expect(send({ ...newer, capturedAt: later, remaining: 850 })).resolves.toEqual({ ok: true });
    expect(chrome.storage.local.set).toHaveBeenCalledTimes(1);
    expect(saved.pooldeck_ext_observations).toMatchObject({ 'google-flow': { remaining: 850, capturedAt: later } });
  });
});

describe('bridge to the PoolDeck tab', () => {
  const flow = { 'google-flow': { poolId: 'google-flow', capturedAt: hoursAgo(1), remaining: 950 } };
  const telemetry = { type: 'POOLDECK_EXT_TELEMETRY_V1', version: '9.9.9', sentAt: NOW.toISOString(), observations: flow };
  const say = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, origin: window.location.origin, source: window }));

  it('hands the numbers to PoolDeck on load, on request and when they change', async () => {
    const { chrome, saved } = installChrome({ pooldeck_ext_observations: flow });
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    document.title = 'PoolDeck — Personal AI Command Center';
    await import('../../extension/src/pooldeck-bridge');
    expect(post.mock.calls.map(([message]) => message)).toEqual([{ type: 'POOLDECK_EXT_HELLO_V1', version: '9.9.9' }, telemetry]);
    expect(new Set(post.mock.calls.map(([, target]) => target))).toEqual(new Set([window.location.origin]));

    say({ type: 'POOLDECK_REQUEST_EXT_SYNC' });
    expect(post).toHaveBeenCalledTimes(3);
    expect(typeof saved.pooldeck_ext_rescan_nonce).toBe('number');
    const [onChange] = chrome.storage.onChanged.addListener.mock.calls[0];
    onChange({ pooldeck_ext_observations: { newValue: {} } }, 'local');
    expect(post).toHaveBeenLastCalledWith({ ...telemetry, observations: {} }, window.location.origin);

    const exactReset = new Date(NOW.getTime() + 10 * 60_000).toISOString();
    say({
      type: 'POOLDECK_WEB_SUMMARY_V1',
      summary: {
        updatedAt: NOW.toISOString(),
        agyGemini5h: 41.6,
        agyCadence: 'rolling_5h_weekly',
        agyObservedAt: hoursAgo(1),
        agyPrimaryResetAt: exactReset,
        agyWeeklyResetAt: 'not-a-date',
        tierName: 7,
        apiKey: 'secret',
      },
    });
    expect(saved.pooldeck_web_summary).toMatchObject({
      updatedAt: NOW.toISOString(),
      agyGemini5h: 42,
      agyCadence: 'rolling_5h_weekly',
      agyObservedAt: hoursAgo(1),
      agyPrimaryResetAt: exactReset,
      agyWeeklyResetAt: null,
      tierName: 'Google AI',
      flowRemaining: null,
    });
    expect(saved.pooldeck_web_summary).not.toHaveProperty('apiKey');

    chrome.runtime.id = undefined;
    say({ type: 'POOLDECK_REQUEST_EXT_SYNC' });
    expect(post).toHaveBeenCalledTimes(4);
  });

  it('tells other projects on localhost nothing', async () => {
    const { chrome } = installChrome({ pooldeck_ext_observations: flow });
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    document.title = 'My side project';
    await import('../../extension/src/pooldeck-bridge');
    say({ type: 'POOLDECK_REQUEST_EXT_SYNC' });
    say({ type: 'POOLDECK_WEB_SUMMARY_V1', summary: { agyGemini5h: 1 } });
    expect(post).not.toHaveBeenCalled();
    expect(chrome.storage.local.set).not.toHaveBeenCalled();
  });
});

describe('popup', () => {
  const open = async (saved: Record<string, unknown> = {}) => {
    const page = new DOMParser().parseFromString(readFileSync('extension/popup.html', 'utf8'), 'text/html');
    page.querySelectorAll('script').forEach((script) => script.remove());
    document.body.innerHTML = page.body.innerHTML;
    const { chrome } = installChrome(saved);
    await import('../../extension/src/popup');
    return chrome;
  };
  const textOf = (id: string) => document.getElementById(id)?.textContent;

  it('shows the later of what the page and the app reported', async () => {
    await open({
      pooldeck_ext_observations: {
        'google-flow': { poolId: 'google-flow', capturedAt: hoursAgo(72), remaining: 950, summary: '950 Flow credits remaining' },
        'cloud-credits': { poolId: 'cloud-credits', capturedAt: hoursAgo(1), activePromoUsd: 99.45, summary: 'AI Studio Billing: $99.45 promo credits' },
      },
      pooldeck_web_summary: { updatedAt: hoursAgo(6), tierName: 'Google AI Pro', agyGemini5h: 10, agyGeminiWk: 80, flowRemaining: 400, cloudBalanceUsd: 10 },
    });
    expect(textOf('tier-pill')).toBe('Google AI Pro');
    expect(textOf('kpi-agy')).toBe('80%');
    expect(textOf('kpi-flow')).toBe('400');
    expect(textOf('kpi-cloud')).toBe('$99');
    expect(textOf('surface-list')).toContain('950 Flow credits remaining · Captured 3d ago');
  });

  it('asks for a site right in the click, and says so when it is allowed', async () => {
    const chrome = await open();
    await vi.advanceTimersByTimeAsync(0);
    const enable = document.querySelector<HTMLButtonElement>('#optional-surface-list .opt-btn')!;
    enable.click();
    expect(chrome.permissions.request).toHaveBeenCalledWith({ origins: ['https://claude.ai/*'] });
    await vi.advanceTimersByTimeAsync(0);
    expect(enable.textContent).toBe('Enabled ✓');
  });

  it('stops offering Jules once it has shut down', async () => {
    await open();
    expect(textOf('surface-list')).toContain('Jules Agent');
    expect(textOf('router-grid')).toContain('Jules Agent');

    vi.resetModules();
    vi.setSystemTime(new Date('2027-01-02T00:00:00Z'));
    await open();
    expect(textOf('surface-list')).not.toContain('Jules');
    expect(textOf('router-grid')).toContain('Gemini CLI');
    expect(textOf('router-grid')).not.toContain('Jules');
  });
});
