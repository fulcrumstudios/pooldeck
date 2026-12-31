import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { buildDemoUltraState, buildFreshState } from './data/plans';
import { useDashboardStore } from './store/useDashboardStore';
import { buildBridgePatch } from './utils/localBridge';
import { buildZeroLoginSnapshotUrl } from './utils/syncLink';

const store = () => useDashboardStore.getState();
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const card = (poolId: string) => document.getElementById(`pool-card-${poolId}`);

/** Renders the app and lets the requests it starts with finish. */
async function renderApp() {
  const view = render(<App />);
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  return view;
}

beforeEach(() => {
  // Without this, the tests would reach a bridge that happens to run on the same computer.
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
  window.history.replaceState(null, '', '/');
  store().resetAllData();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PoolDeck App E2E UI', () => {
  it('renders Pool Deck, switches across all 5 consolidated tabs cleanly, and toggles API Value mode', async () => {
    useDashboardStore.getState().loadDemoProfile();
    await renderApp();

    expect(screen.getByText('Cycle Radar')).toBeInTheDocument();
    expect(screen.getByText('Antigravity (Gemini Models)')).toBeInTheDocument();
    expect(screen.getByText('Google Flow Credits')).toBeInTheDocument();
    expect(screen.getByText('Google Colab Compute Units')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /API \$/i }));
    expect(useDashboardStore.getState().valueDisplayMode).toBe('api_value');

    fireEvent.click(screen.getByRole('button', { name: /Next Moves/i }));
    expect(await screen.findByText(/Living Workflows/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /AI Optimizer/i }));
    expect(await screen.findByText(/Subscription Load Balance/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Credits & ROI/i }));
    expect(await screen.findByText(/Cloud \/ AI Studio FIFO Credit Ledger/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Sync & Setup/i }));
    expect(await screen.findByText(/Local Multi-Provider Bridge/i)).toBeInTheDocument();
  });

  it('supports quick-action logging with 1-click Undo toast and Feature Finder routing', async () => {
    useDashboardStore.getState().loadDemoProfile();
    await renderApp();

    const beforeFlow = useDashboardStore.getState().pools['google-flow'].used;
    fireEvent.click(screen.getByRole('button', { name: /\+100 Veo Quality/i }));
    expect(useDashboardStore.getState().pools['google-flow'].used).toBe(beforeFlow + 100);

    fireEvent.click(screen.getByRole('button', { name: /Undo/i }));
    expect(useDashboardStore.getState().pools['google-flow'].used).toBe(beforeFlow);

    const search = screen.getByPlaceholderText(/What are you doing/i);
    fireEvent.change(search, { target: { value: 'Veo' } });
    expect(screen.getByText(/Best open pool for Veo/i)).toBeInTheDocument();
  });

  it('populates OAuth params from URL hash, cleans hash, and confirms before importing #snapshot=', async () => {
    useDashboardStore.getState().loadDemoProfile();
    window.history.replaceState(null, '', '#oauth_client_id=test.apps.googleusercontent.com&gcp_project_id=proj-1');
    const { unmount } = await renderApp();
    expect(useDashboardStore.getState().googleLiveSync.oauthClientId).toBe('test.apps.googleusercontent.com');
    expect(useDashboardStore.getState().googleLiveSync.gcpProjectId).toBe('proj-1');
    expect(window.location.hash).toBe('');
    unmount();

    const remoteNow = new Date('2026-12-10T10:00:00Z');
    const remote = buildFreshState('ai_ultra_20x', 15, true, remoteNow);
    remote.pools['antigravity'] = {
      ...remote.pools['antigravity'],
      primaryRemainingPct: 12,
      quotaObservedAt: remoteNow.toISOString(),
      lastUpdatedAt: remoteNow.toISOString(),
    };
    const url = await buildZeroLoginSnapshotUrl('http://localhost/', remote);
    window.history.replaceState(null, '', `#snapshot=${url.split('#snapshot=')[1]}`);
    await renderApp();

    expect(await screen.findByText(/Incoming PoolDeck phone snapshot/i)).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    expect(useDashboardStore.getState().pools['antigravity'].primaryRemainingPct).toBe(35);

    fireEvent.click(screen.getByRole('button', { name: /^Import$/i }));
    expect(useDashboardStore.getState().pools['antigravity'].primaryRemainingPct).toBe(12);
    expect(useDashboardStore.getState().isDemoData).toBe(false);

    fireEvent.click(button('Undo'));
    expect(store().pools['antigravity'].primaryRemainingPct).toBe(35);
    expect(store().isDemoData).toBe(true);
  });

  it('supports One-Click Session Awareness banner on Pool Deck and live Turn-0 preview in Sync & Setup', async () => {
    const unwiredStatus = {
      ok: true,
      allDetectedAware: false,
      detectedCount: 2,
      awareCount: 0,
      tierConfigured: true,
      selectedTier: 'ai_ultra_20x',
      briefPreview: '[PoolDeck Session Brief · Google AI Ultra (20x)]\nAction: call `pooldeck_route_task`.',
      briefTokensEstimate: 95,
      detectedTools: { hasColabMcp: true, hasGeminiApiPlugin: true },
      runtimeReady: true,
      clients: [
        {
          id: 'antigravity',
          name: 'Antigravity',
          mechanisms: ['MCP Server', 'SessionStart Hook', '3 Skills'],
          detail: 'Injects brief at Turn 0',
          detected: true,
          mcpConfigured: false,
          hookConfigured: false,
          skillsInstalled: false,
          aware: false,
        },
        {
          id: 'claude',
          name: 'Claude Code',
          mechanisms: ['MCP Server', 'SessionStart Hook', '3 Skills'],
          detail: 'Injects brief on startup',
          detected: true,
          mcpConfigured: false,
          hookConfigured: false,
          skillsInstalled: false,
          aware: false,
        },
      ],
    };

    const wiredStatus = {
      ...unwiredStatus,
      allDetectedAware: true,
      awareCount: 2,
      clients: unwiredStatus.clients.map((c) => ({
        ...c,
        mcpConfigured: true,
        hookConfigured: true,
        skillsInstalled: true,
        aware: true,
      })),
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/session-awareness/status')) {
          return new Response(JSON.stringify(unwiredStatus), { status: 200 });
        }
        if (url.endsWith('/pool-telemetry')) {
          return new Response(JSON.stringify({ ok: true, state: { schemaVersion: 2, pools: {}, poolFlags: {} } }), {
            status: 200,
          });
        }
        if (url.endsWith('/session-awareness/install')) {
          return new Response(
            JSON.stringify({ ok: true, installedClients: ['antigravity', 'claude'], results: [], status: wiredStatus }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ ok: false }), { status: 404 });
      })
    );

    try {
      useDashboardStore.getState().loadDemoProfile();
      render(<App />);

      const oneClickBtn = await screen.findByRole('button', { name: /Make Sessions Aware \(1 Click\)/i });
      fireEvent.click(oneClickBtn);
      expect(await screen.findByText(/Sessions are now aware of your Ultra 20x tools/i)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /Sync & Setup/i }));
      expect(await screen.findByLabelText(/One-Click Session Awareness/i)).toBeInTheDocument();
      expect(screen.getByText(/What Every New Session Sees at Turn 0/i)).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('links into the app', () => {
  it('shows the demo, but never over numbers of your own', async () => {
    window.history.replaceState(null, '', '/?demo=1&utm_source=readme');
    const { unmount } = await renderApp();
    expect(screen.getByText('Demo Data Active')).toBeInTheDocument();
    expect(store().valueDisplayMode).toBe('usage');
    expect(window.location.search).toBe('?utm_source=readme');
    unmount();

    store().resetAllData();
    store().selectTier('ai_plus', { completeOnboarding: true });
    window.history.replaceState(null, '', '/?demo=1');
    await renderApp();
    expect(store()).toMatchObject({ isDemoData: false, selectedTier: 'ai_plus' });
  });

  it('opens the self-audit that the extension popup links to, and Esc closes it', async () => {
    window.history.replaceState(null, '', '/#open_gemini_audit=1');
    await renderApp();
    fireEvent.keyDown(await screen.findByRole('dialog', { name: /Ask My Gemini/ }), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('says so when a phone link is damaged', async () => {
    window.history.replaceState(null, '', '/#snapshot=gz.broken');
    await renderApp();
    expect(await screen.findByRole('status')).toHaveTextContent(/phone link is damaged/);
    expect(screen.queryByText(/Incoming PoolDeck phone snapshot/)).not.toBeInTheDocument();
  });

  it('refuses a demo #snapshot= link when this browser already has real user data (W2-PD-06)', async () => {
    store().selectTier('ai_pro', { completeOnboarding: true });
    store().updatePoolNumeric('google-flow', 777);
    const observedBefore = store().pools['google-flow'].quotaObservedAt;

    const demoUrl = await buildZeroLoginSnapshotUrl('http://localhost/', buildDemoUltraState(new Date('2026-12-10T10:00:00Z')));
    window.history.replaceState(null, '', `#snapshot=${demoUrl.split('#snapshot=')[1]}`);
    await renderApp();

    expect(await screen.findByRole('status')).toHaveTextContent(/Blocked demo phone snapshot/);
    expect(screen.queryByRole('button', { name: /^Import/i })).not.toBeInTheDocument();
    expect(store()).toMatchObject({ isDemoData: false, selectedTier: 'ai_pro' });
    expect(store().pools['google-flow']).toMatchObject({ used: 777, quotaObservedAt: observedBefore });
  });

  it('imports a demo #snapshot= link on a fresh browser as demo data without fabricating readings or leaking to bridge (W2-PD-06)', async () => {
    const demoUrl = await buildZeroLoginSnapshotUrl('http://localhost/', buildDemoUltraState(new Date('2026-12-10T10:00:00Z')));
    window.history.replaceState(null, '', `#snapshot=${demoUrl.split('#snapshot=')[1]}`);
    await renderApp();

    expect(await screen.findByText(/Incoming PoolDeck demo snapshot/i)).toBeInTheDocument();
    fireEvent.click(button('Import Demo'));

    expect(store().isDemoData).toBe(true);
    expect(store().selectedTier).toBe('ai_ultra_20x');
    expect(store().pools['google-flow'].used).toBe(2400);
    expect(store().pools['google-flow'].quotaObservedAt).toBeUndefined();
    expect(screen.getByText('Demo Data Active')).toBeInTheDocument();
    expect(buildBridgePatch(store())).toEqual({ pools: {}, poolFlags: {} });
  });

  it('blocks a pending demo #snapshot= banner if the user creates real data before clicking Import Demo (W2-PD-06)', async () => {
    const demoUrl = await buildZeroLoginSnapshotUrl('http://localhost/', buildDemoUltraState(new Date('2026-12-10T10:00:00Z')));
    window.history.replaceState(null, '', `#snapshot=${demoUrl.split('#snapshot=')[1]}`);
    await renderApp();

    expect(await screen.findByText(/Incoming PoolDeck demo snapshot/i)).toBeInTheDocument();
    act(() => {
      store().selectTier('ai_pro', { completeOnboarding: true });
      store().updatePoolNumeric('google-flow', 444);
    });

    fireEvent.click(button('Import Demo'));
    expect(await screen.findByRole('status')).toHaveTextContent(/Blocked demo phone snapshot/);
    expect(store()).toMatchObject({ isDemoData: false, selectedTier: 'ai_pro' });
    expect(store().pools['google-flow'].used).toBe(444);
  });
});

describe('plan modal demo safety (W2-PD-01)', () => {
  it('keeps 1-click Explore Ultra 20x Demo for fresh installations', async () => {
    await renderApp();
    fireEvent.click(button('Choose My Plan'));
    const dialog = await screen.findByRole('dialog', { name: 'Choose Your Google AI Plan' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Explore Ultra 20x Demo/i }));
    expect(store()).toMatchObject({ isDemoData: true, selectedTier: 'ai_ultra_20x' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('guards returning users against 1-click demo overwrite in OnboardingModal and preserves data until explicitly confirmed', async () => {
    store().selectTier('ai_pro', { completeOnboarding: true });
    store().updatePoolNumeric('google-flow', 777);
    store().logQuickAction('google-flow', 23, '+23 real test');
    await renderApp();

    // Open plan switcher via header plan badge
    fireEvent.click(screen.getByTitle('Change your plan'));
    const dialog = await screen.findByRole('dialog', { name: 'Choose Your Google AI Plan' });
    expect(within(dialog).queryByRole('button', { name: /^Explore Ultra 20x Demo$/i })).not.toBeInTheDocument();

    // First click opens explicit confirmation warning without mutating persisted data
    fireEvent.click(within(dialog).getByRole('button', { name: /Load Ultra 20x Demo/i }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/Preview the Ultra 20x Demo/i);
    expect(store()).toMatchObject({ isDemoData: false, selectedTier: 'ai_pro' });
    expect(store().pools['google-flow'].used).toBe(800);
    expect(store().usageLogs.length).toBe(1);

    // Cancel keeps all existing data untouched
    fireEvent.click(within(dialog).getByRole('button', { name: /Keep My Data/i }));
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(store()).toMatchObject({ isDemoData: false, selectedTier: 'ai_pro' });
    expect(store().pools['google-flow'].used).toBe(800);

    const saved = localStorage.getItem('pooldeck-google-ai-v1');
    // Explicit second-step confirmation loads demo and provides Undo recovery
    fireEvent.click(within(dialog).getByRole('button', { name: /Load Ultra 20x Demo/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Start Temporary Preview/i }));
    expect(store()).toMatchObject({ isDemoData: true, selectedTier: 'ai_ultra_20x' });
    expect(store().pools['google-flow'].used).toBe(2400);

    expect(localStorage.getItem('pooldeck-google-ai-v1')).toBe(saved);
    fireEvent.click(button('Undo'));
    expect(store()).toMatchObject({ isDemoData: false, selectedTier: 'ai_pro' });
    expect(store().pools['google-flow'].used).toBe(800);
    expect(store().usageLogs.length).toBe(1);
  });
});

describe('the page around the tabs', () => {
  it('opens and closes the quick log with Q, except while you type', async () => {
    await renderApp();
    fireEvent.keyDown(screen.getByPlaceholderText(/What are you doing/i), { key: 'q' });
    fireEvent.keyDown(document.body, { key: 'q', ctrlKey: true });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: 'q' });
    const dialog = await screen.findByRole('dialog', { name: 'Quick Log Usage' });
    fireEvent.keyDown(within(dialog).getByLabelText('Note'), { key: 'q' });
    expect(dialog).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'q' });
    expect(dialog).not.toBeInTheDocument();
  });

  it('asks new users for their plan until they have chosen one', async () => {
    await renderApp();
    fireEvent.click(button('Choose My Plan'));
    fireEvent.click(await screen.findByRole('button', { name: /Google AI Ultra \(20x\)/ }));
    await act(async () => fireEvent.click(button('Save Plan')));
    expect(store()).toMatchObject({ onboarded: true, selectedTier: 'ai_ultra_20x' });
    expect(screen.queryByRole('button', { name: 'Choose My Plan' })).not.toBeInTheDocument();
  });

  it('tells you when the browser cannot save', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await renderApp();
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    fireEvent.click(button('Toggle theme'));
    expect(screen.getByRole('status')).toHaveTextContent(/could not save your latest changes/);
  });

  it('takes in what the extension reads and answers its hello', async () => {
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    await renderApp();
    const receive = (data: unknown, origin = window.location.origin) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, origin })));
    const capturedAt = new Date().toISOString();
    const telemetry = {
      type: 'POOLDECK_EXT_TELEMETRY_V1',
      version: '2.2.0',
      sentAt: capturedAt,
      observations: { 'google-flow': { poolId: 'google-flow', capturedAt, surfaceHost: 'flow.google.com', confidence: 'high', remaining: 700, limit: 1000, summary: '700 left' } },
    };

    receive(telemetry, 'https://example.com');
    expect(store().pools['google-flow'].used).toBe(0);
    receive(telemetry);
    expect(store().pools['google-flow'].used).toBe(300);
    expect(screen.getByRole('status')).toHaveTextContent('Extension synced 1 live pool(s).');

    post.mockClear();
    receive({ type: 'POOLDECK_EXT_HELLO_V1' });
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'POOLDECK_WEB_SUMMARY_V1', summary: expect.objectContaining({ flowRemaining: 700 }) }), window.location.origin);
  });
});

describe('pools on the overview', () => {
  it('brings a hidden pool back', async () => {
    await renderApp();
    fireEvent.click(button('Adjust Google Flow'));
    fireEvent.click(button('Hide Pool'));
    expect(card('google-flow')).toBeNull();
    fireEvent.click(button('Show Google Flow'));
    expect(card('google-flow')).toBeInTheDocument();
  });

  it('shows why a pool gets no work, and lets you clear the report', async () => {
    store().setPoolDepletionFlag('google-flow', { depleted: true, note: '402 from Flow', flaggedAt: new Date().toISOString(), source: 'mcp_agent' });
    await renderApp();
    expect(within(card('google-flow')!).getByText(/402 from Flow/)).toBeInTheDocument();
    fireEvent.click(button('Clear'));
    expect(store().poolFlags).toEqual({});
    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/pool-telemetry\/clear-flags$/), expect.objectContaining({ body: '{"poolIds":["google-flow"]}' }));
  });

  it('finds pools by what they can do, and forgets the search only when you clear it', async () => {
    await renderApp();
    const search = screen.getByPlaceholderText(/What are you doing/i);
    fireEvent.change(search, { target: { value: 'podcast' } });
    expect(card('notebooklm')).toBeInTheDocument();
    expect(card('google-one-storage')).toBeNull();

    fireEvent.click(button(/Credits & ROI/));
    await screen.findByText(/FIFO Credit Ledger/);
    fireEvent.click(button(/Pool Deck/));
    expect(screen.getByPlaceholderText(/What are you doing/i)).toHaveValue('podcast');
    fireEvent.change(screen.getByPlaceholderText(/What are you doing/i), { target: { value: '' } });
    expect(card('google-one-storage')).toBeInTheDocument();
  });

  it('asks the bridge for Codex numbers when you refresh its card', async () => {
    store().setExternalSubscriptions({ codexEnabled: true });
    await renderApp();
    const observedAt = new Date().toISOString();
    vi.mocked(fetch).mockImplementation(async () =>
      Response.json({ collectedAt: observedAt, agyStatus: 'ok', claude: null, codex: { available: true, primaryRemainingPct: 42, weeklyRemainingPct: 61, observedAt, freshnessState: 'live' } })
    );
    fireEvent.click(button('Refresh Codex Astra'));
    await waitFor(() => expect(store().pools['openai-codex']).toMatchObject({ primaryRemainingPct: 42, weeklyRemainingPct: 61 }));
    expect(fetch).toHaveBeenLastCalledWith(expect.stringContaining('/multi-provider-usage?refreshAgy=0'), expect.anything());
    expect(await screen.findByText(/Synced Codex Astra/)).toBeInTheDocument();
  });

  it('evaluates expired resets immediately when returning to the visible tab', async () => {
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    await renderApp();
    act(() => {
      store().applyAgyUsageSync(
        {
          syncedAt: new Date(Date.now() - 120_000).toISOString(),
          rawSummary: 'Gemini 0% 5h · 75% wk',
          groups: [
            {
              poolId: 'antigravity',
              groupName: 'Gemini Models',
              fiveHourRemainingPct: 0,
              weeklyRemainingPct: 75,
              fiveHourResetAt: new Date(Date.now() + 60_000).toISOString(),
              weeklyResetAt: null,
            },
          ],
        },
        'agy_cli_live'
      );
      useDashboardStore.setState((s) => ({
        pools: {
          ...s.pools,
          antigravity: { ...s.pools.antigravity, exactPrimaryResetAt: pastIso },
        },
      }));
    });

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => {
      expect(store().pools['antigravity'].primaryRemainingPct).toBe(75);
      expect(store().pools['antigravity'].exactPrimaryResetAt).toBeNull();
    });
  });
});

describe('release examples', () => {
  it.each([['generate game icons', 'google-flow'], ['make a trailer', 'google-flow'], ['write unit tests', 'antigravity']])('shows the recommended card for %s', async (query, pool) => {
    await renderApp();
    fireEvent.change(screen.getByLabelText('Find a tool for your task'), { target: { value: query } });
    expect(screen.getByText(/Best open pool/)).toBeInTheDocument();
    expect(card(pool)).toBeInTheDocument();
  });

  it('keeps video mastering separate when generation credits run out', async () => {
    store().updatePoolNumeric('google-flow', 1000);
    await renderApp();
    fireEvent.change(screen.getByLabelText('Find a tool for your task'), { target: { value: 'veo' } });
    expect(screen.queryByText(/Best open pool/)).toBeNull();
    expect(button(/Master existing footage/)).toBeInTheDocument();
  });
});
