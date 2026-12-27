import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePoolRefresh, type PoolRefresh } from '../hooks/usePoolRefresh';
import { useDashboardStore } from '../store/useDashboardStore';
import type { ProjectSignalBundle } from '../types/dashboard';
import { GOOGLE_SCOPES, __setGoogleSessionForTests } from '../utils/googleSession';
import { NextMovesView } from './NextMovesView';

const store = () => useDashboardStore.getState();
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const notify = vi.fn();
const refresh: PoolRefresh = {
  target: null,
  refreshAll: vi.fn(async () => {}),
  refreshPool: vi.fn(async () => {}),
  refreshProjects: vi.fn(async () => {}),
};
const show = (overrideRefresh: PoolRefresh = refresh) => render(<NextMovesView refresh={overrideRefresh} onNotify={notify} />);
/** What the bridge was sent to this path, in order. */
const sentTo = (path: string) => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith(path)).map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);

function LiveRefreshNextMoves({ onNotify }: { onNotify: (msg: string) => void }) {
  const liveRefresh = usePoolRefresh(onNotify, vi.fn());
  return <NextMovesView refresh={liveRefresh} onNotify={onNotify} />;
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true })));
  store().loadDemoProfile();
  notify.mockClear();
  vi.mocked(refresh.refreshAll).mockClear();
  vi.mocked(refresh.refreshPool).mockClear();
  vi.mocked(refresh.refreshProjects).mockClear();
});
afterEach(() => {
  __setGoogleSessionForTests(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
});

it('counts a prompt as copied only when it reached the clipboard', async () => {
  show();
  const copyFirst = () => act(async () => fireEvent.click(screen.getAllByRole('button', { name: 'Copy Prompt' })[0]));
  await copyFirst();
  expect(notify).toHaveBeenLastCalledWith(expect.stringMatching(/blocked copying/));
  expect(store().promptOutcomes).toEqual([]);

  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  await copyFirst();
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(store().promptOutcomes).toEqual([expect.objectContaining({ event: 'copied', rank: 1 })]);
  expect(sentTo('/prompt-outcomes')).toEqual([expect.objectContaining({ event: 'copied' })]);
});

it('takes a dismissed move off the list and tells agents why', () => {
  show();
  const [first] = screen.getAllByRole('article');
  const title = within(first).getByRole('heading').textContent!;
  fireEvent.click(within(first).getByRole('button', { name: 'Dismiss this move' }));
  fireEvent.click(within(first).getByRole('button', { name: 'Too generic' }));
  expect(screen.queryByRole('heading', { name: title })).not.toBeInTheDocument();
  expect(sentTo('/prompt-outcomes')).toEqual([expect.objectContaining({ event: 'dismissed', reason: 'too_generic' })]);
});

it('says why the list is empty once every move is done', () => {
  show();
  for (let i = 0; i < 20 && screen.queryAllByRole('button', { name: 'Done' }).length > 0; i++) fireEvent.click(screen.getAllByRole('button', { name: 'Done' })[0]);
  expect(screen.getByText(/No moves right now/)).toBeInTheDocument();
  expect(button(/Polish Top 3/)).toBeDisabled();
});

it('shares the tool radar without the workflows, which agents may have changed since', () => {
  show();
  fireEvent.click(button(/Living Workflows/));
  const tool = store().toolRadar[0];
  fireEvent.change(screen.getByLabelText(`Status of ${tool.name}`), { target: { value: 'adopted' } });
  fireEvent.change(screen.getByPlaceholderText(/tool\/model name/), { target: { value: 'Shiny 2' } });
  fireEvent.click(button('Track Tool'));

  const shared = sentTo('/workflows/sync');
  expect(shared).toHaveLength(2);
  expect(shared[0]).not.toHaveProperty('workflows');
  expect(shared[0].toolRadar).toContainEqual(expect.objectContaining({ id: tool.id, status: 'adopted' }));
  expect(shared[1].toolRadar).toContainEqual(expect.objectContaining({ name: 'Shiny 2', status: 'watching' }));
});

it('applies a council proposal and rolls it back, here and on the bridge', async () => {
  vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'));
  show();
  fireEvent.click(button(/Meta Coach & Council/));
  await act(async () => fireEvent.click(button(/Convene Council/)));
  const version = () => store().livingWorkflows.find((w) => w.id === 'wf-cross-lab-ship')?.version;
  const before = version()!;

  fireEvent.click(button('Apply'));
  expect(version()).toBe(before + 1);
  expect(button('Applied')).toBeDisabled();
  fireEvent.click(button(/Living Workflows/));
  fireEvent.click(button('Rollback Workflows'));
  expect(version()).toBe(before);
  expect(sentTo('/workflows/sync').map((body) => (body.workflows as Array<{ id: string; version: number }>).find((w) => w.id === 'wf-cross-lab-ship')?.version)).toEqual([before + 1, before]);
});

it('wires Sync Local Repos to refreshProjects and disables while projects or all are syncing', () => {
  const { rerender } = show();
  fireEvent.click(button(/Sync Local Repos/));
  expect(refresh.refreshProjects).toHaveBeenCalledTimes(1);
  expect(refresh.refreshAll).not.toHaveBeenCalled();

  rerender(<NextMovesView refresh={{ ...refresh, target: 'projects' }} onNotify={notify} />);
  expect(button(/Sync Local Repos/)).toBeDisabled();

  rerender(<NextMovesView refresh={{ ...refresh, target: 'all' }} onNotify={notify} />);
  expect(button(/Sync Local Repos/)).toBeDisabled();
});

it('syncs local repos using only GET /project-signals?force=1 without touching /sync, telemetry, Google APIs, or the extension', async () => {
  store().resetAllData();
  store().selectTier('ai_ultra_20x', { completeOnboarding: true });
  store().updateGoogleLiveSyncConfig({ gcpProjectId: 'demo-gcp-proj' });
  __setGoogleSessionForTests({
    accessToken: 'tok-test',
    scopes: [GOOGLE_SCOPES.driveReadonly, GOOGLE_SCOPES.monitoringReadonly],
    expiresAtMs: Date.now() + 3600_000,
    email: 'user@example.com',
  });

  const scannedRepo: ProjectSignalBundle = {
    projectId: 'prj_abc12345',
    name: 'pooldeck',
    source: 'local_git',
    language: 'TypeScript',
    isPublicFacing: true,
    lastCommitAt: '2026-12-26T06:00:00.000Z',
    recentCommitCount7d: 5,
    signals: [{ kind: 'code_without_tests', summary: '2 source files changed without tests', confidence: 'high' }],
    scannedAt: '2026-12-26T06:30:00.000Z',
  };

  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/project-signals?force=1')) {
      return Response.json({ configuredCount: 1, projects: [scannedRepo] });
    }
    return Response.json({ error: `unexpected request: ${url}` }, { status: 500 });
  });
  vi.stubGlobal('fetch', fetchMock);
  const postMessageSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});

  render(<LiveRefreshNextMoves onNotify={notify} />);
  fireEvent.click(button(/Sync Local Repos/));

  await waitFor(() => expect(notify).toHaveBeenCalledWith('Synced 1 local repo(s).'));

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:47321/project-signals?force=1', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  const urls = fetchMock.mock.calls.map(([u]) => String(u));
  expect(urls.filter((u) => u.includes('/sync'))).toHaveLength(0);
  expect(urls.filter((u) => u.includes('/health'))).toHaveLength(0);
  expect(urls.filter((u) => u.includes('/pool-telemetry'))).toHaveLength(0);
  expect(urls.filter((u) => u.includes('googleapis.com'))).toHaveLength(0);
  expect(postMessageSpy).not.toHaveBeenCalled();

  expect(store().localProjectSignals).toEqual([scannedRepo]);
  expect(store().localProjectsLastSyncedAt).not.toBeNull();
});

it('keeps existing local repos when the bridge is offline and reports when no allowlisted repos are configured', async () => {
  const existing: ProjectSignalBundle = {
    projectId: 'prj_existing',
    name: 'existing-repo',
    source: 'local_git',
    language: 'TypeScript',
    isPublicFacing: false,
    lastCommitAt: '2026-12-25T12:00:00.000Z',
    recentCommitCount7d: 1,
    signals: [],
    scannedAt: '2026-12-25T12:00:00.000Z',
  };
  store().setLocalProjectSignals([existing]);

  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
  render(<LiveRefreshNextMoves onNotify={notify} />);
  fireEvent.click(button(/Sync Local Repos/));

  await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.stringMatching(/Start `npm run agy-bridge`/)));
  expect(store().localProjectSignals).toEqual([existing]);

  notify.mockClear();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ configuredCount: 0, projects: [] })));
  fireEvent.click(button(/Sync Local Repos/));

  await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.stringMatching(/projects-config\.json/)));
  expect(store().localProjectSignals).toEqual([]);
});

it('requires explicit confirmation before calling paid Gemini API when the bridge is offline, and never prompts on bridge HTTP errors', async () => {
  store().updateAdvisorConfig({ engine: 'gemini_api', savedApiKey: 'AIza-test-key', rememberApiKeyLocally: true });
  const urls: string[] = [];
  vi.mocked(fetch).mockImplementation(async (input) => {
    const url = String(input);
    urls.push(url);
    if (url.includes('generativelanguage.googleapis.com')) {
      const cardId = screen.getAllByRole('article').length > 0 ? 'fallback' : '';
      return Response.json({ output_text: JSON.stringify({ cards: [{ id: cardId, title: 'Paid' }] }) });
    }
    return new Response(JSON.stringify({ error: 'Antigravity CLI failed: exit 1' }), { status: 502 });
  });

  show();
  fireEvent.click(button(/Polish Top 3/));
  await waitFor(() => expect(notify).toHaveBeenLastCalledWith('Antigravity CLI failed: exit 1'));
  expect(urls.filter((u) => u.includes('generativelanguage.googleapis.com'))).toHaveLength(0);
  expect(screen.queryByRole('button', { name: 'Use Paid Gemini API' })).not.toBeInTheDocument();

  // Now simulate bridge offline: should ask before billing, then call Gemini API only after explicit click
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    urls.push(url);
    if (url.includes('generativelanguage.googleapis.com')) {
      const body = JSON.parse(String(init?.body)) as { input: string };
      const match = /"id":"([^"]+)"/.exec(body.input);
      return Response.json({ output_text: JSON.stringify({ cards: [{ id: match?.[1] ?? '', title: 'Explicit Paid Polish' }] }) });
    }
    throw new TypeError('Failed to fetch');
  });

  fireEvent.click(button(/Polish Top 3/));
  expect(await screen.findByRole('alert')).toHaveTextContent(/Paid Gemini API confirmation/);
  expect(urls.filter((u) => u.includes('generativelanguage.googleapis.com'))).toHaveLength(0);

  fireEvent.click(button('Use Paid Gemini API'));
  expect(await screen.findByRole('heading', { name: 'Explicit Paid Polish' })).toBeInTheDocument();
  expect(urls.filter((u) => u.includes('generativelanguage.googleapis.com'))).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Use Paid Gemini API' })).not.toBeInTheDocument();
});

it('selects only eligible defaultSelected council seats when Codex or Claude is disabled or depleted', async () => {
  vi.stubGlobal('fetch', vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as { seats?: string[]; focusTopic?: string }) : {};
    return Response.json({
      id: `council-test-${Date.now()}`,
      ranAt: new Date().toISOString(),
      focusTopic: body.focusTopic || 'Cross-lab review',
      mode: 'live_bridge',
      includedWebResearch: false,
      seats: (body.seats ?? []).map((seatId) => ({
        seatId,
        provider: seatId === 'codex_astra' ? 'openai' : seatId === 'claude_opus' ? 'anthropic' : 'google',
        modelName: seatId,
        roleLabel: 'Advisor',
        status: 'ok',
        headlineTake: `${seatId} ok`,
      })),
      consensusSummary: 'Council complete.',
      proposals: [],
    });
  }));
  show();
  fireEvent.click(button(/Meta Coach & Council/));

  // Demo Ultra state has Codex disabled (2 / 3 eligible seats: gemini_neon + claude_opus via AGY 3P)
  const geminiBtn = button(/Gemini 4 Neon High/);
  const codexBtn = button(/GPT-6\.3-Astra/);
  const claudeBtn = button(/Claude Opus 5\.5/);

  expect(geminiBtn).not.toBeDisabled();
  expect(geminiBtn).toHaveAttribute('aria-pressed', 'true');
  expect(codexBtn).toBeDisabled();
  expect(codexBtn).toHaveAttribute('aria-pressed', 'false');
  expect(claudeBtn).not.toBeDisabled();
  expect(claudeBtn).toHaveAttribute('aria-pressed', 'true');

  await act(async () => fireEvent.click(button(/Convene Council/)));
  expect(sentTo('/meta-council/run')).toEqual([
    expect.objectContaining({ seats: ['gemini_neon', 'claude_opus'] }),
  ]);

  // Flagging AGY 3P depleted while Claude direct is off excludes claude_opus too -> only 1 / 3 seat
  act(() => {
    store().setPoolDepletionFlag('antigravity-partner', {
      depleted: true,
      note: '429 rate limit',
      flaggedAt: new Date().toISOString(),
      source: 'manual',
    });
  });

  expect(claudeBtn).toBeDisabled();
  expect(claudeBtn).toHaveAttribute('aria-pressed', 'false');

  await act(async () => fireEvent.click(button(/Convene Council/)));
  expect(sentTo('/meta-council/run')[1]).toEqual(
    expect.objectContaining({ seats: ['gemini_neon'] }),
  );

  // Flagging AGY Gemini depleted too leaves 0 eligible seats -> Convene Council is disabled
  act(() => {
    store().setPoolDepletionFlag('antigravity', {
      depleted: true,
      note: '5h cap hit',
      flaggedAt: new Date().toISOString(),
      source: 'manual',
    });
  });

  expect(geminiBtn).toBeDisabled();
  expect(button(/Convene Council/)).toBeDisabled();
});

it('allows toggling eligible seats and automatically drops a seat if its pool becomes depleted', async () => {
  vi.stubGlobal('fetch', vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as { seats?: string[] }) : {};
    return Response.json({
      id: `council-toggle-${Date.now()}`,
      ranAt: new Date().toISOString(),
      focusTopic: 'Toggle check',
      mode: 'live_bridge',
      includedWebResearch: false,
      seats: (body.seats ?? []).map((seatId) => ({
        seatId,
        provider: seatId === 'codex_astra' ? 'openai' : seatId === 'claude_opus' ? 'anthropic' : 'google',
        modelName: seatId,
        roleLabel: 'Advisor',
        status: 'ok',
        headlineTake: `${seatId} ok`,
      })),
      consensusSummary: 'Council complete.',
      proposals: [],
    });
  }));
  store().setExternalSubscriptions({ codexEnabled: true, claudeEnabled: true });
  show();
  fireEvent.click(button(/Meta Coach & Council/));

  const codexBtn = button(/GPT-6\.3-Astra/);
  expect(codexBtn).not.toBeDisabled();
  expect(codexBtn).toHaveAttribute('aria-pressed', 'true');

  // User manually deselects an eligible seat -> excluded from request
  fireEvent.click(codexBtn);
  expect(codexBtn).toHaveAttribute('aria-pressed', 'false');
  await act(async () => fireEvent.click(button(/Convene Council/)));
  expect(sentTo('/meta-council/run')[0]).toEqual(
    expect.objectContaining({ seats: ['gemini_neon', 'claude_opus'] }),
  );

  // Re-select Codex, then mark openai-codex depleted -> automatically excluded & disabled
  fireEvent.click(codexBtn);
  expect(codexBtn).toHaveAttribute('aria-pressed', 'true');
  act(() => {
    store().setPoolDepletionFlag('openai-codex', {
      depleted: true,
      note: 'Codex weekly cap',
      flaggedAt: new Date().toISOString(),
      source: 'manual',
    });
  });
  expect(codexBtn).toBeDisabled();
  expect(codexBtn).toHaveAttribute('aria-pressed', 'false');

  await act(async () => fireEvent.click(button(/Convene Council/)));
  expect(sentTo('/meta-council/run')[1]).toEqual(
    expect.objectContaining({ seats: ['gemini_neon', 'claude_opus'] }),
  );
});

it('shows unavailable badges instead of hidden pools on Living Workflows when every pool is hidden', () => {
  for (const poolId of Object.keys(store().pools)) {
    store().updatePoolOverrides(poolId, { visible: false });
  }
  show();
  fireEvent.click(button(/Living Workflows/));
  expect(screen.getAllByText(/No eligible pool/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/\d+ unavailable/).length).toBeGreaterThan(0);
});

it('surfaces council HTTP 409, HTTP 500, timeout, and malformed responses without persisting fake local_synthesis sessions', async () => {
  show();
  fireEvent.click(button(/Meta Coach & Council/));
  expect(store().councilSessions).toHaveLength(0);

  // HTTP 409 (already running)
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(
      JSON.stringify({ error: 'A council deliberation is already running.', runningSince: '2026-12-26T23:00:00.000Z' }),
      { status: 409, headers: { 'Content-Type': 'application/json' } }
    )
  );
  await act(async () => fireEvent.click(button(/Convene Council/)));
  expect(screen.getByRole('alert')).toHaveTextContent(/already running/i);
  expect(notify).toHaveBeenLastCalledWith(expect.stringMatching(/already running/i));
  expect(store().councilSessions).toHaveLength(0);

  // Dismiss error banner
  fireEvent.click(button('Dismiss council error'));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();

  // HTTP 500
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(JSON.stringify({ error: 'Council runner crashed.' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  );
  await act(async () => fireEvent.click(button(/Convene Council/)));
  expect(screen.getByRole('alert')).toHaveTextContent(/Council runner crashed/);
  expect(store().councilSessions).toHaveLength(0);

  // Timeout (AbortError)
  vi.mocked(fetch).mockRejectedValueOnce(new DOMException('The operation was aborted.', 'AbortError'));
  await act(async () => fireEvent.click(button(/Convene Council/)));
  expect(screen.getByRole('alert')).toHaveTextContent(/timed out/i);
  expect(store().councilSessions).toHaveLength(0);

  // Malformed 200 payload
  vi.mocked(fetch).mockResolvedValueOnce(new Response('not-json', { status: 200 }));
  await act(async () => fireEvent.click(button(/Convene Council/)));
  expect(screen.getByRole('alert')).toHaveTextContent(/unreadable council response/i);
  expect(store().councilSessions).toHaveLength(0);

  // Genuine network offline still produces instant local_synthesis and clears the error banner
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await act(async () => fireEvent.click(button(/Convene Council/)));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(store().councilSessions).toHaveLength(1);
  expect(store().councilSessions[0].mode).toBe('local_synthesis');
});

it('lazy-loads aiAdvisor on demand when Polish Top 3 runs and succeeds via local Antigravity bridge', async () => {
  vi.mocked(fetch).mockImplementation(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { prompt: string };
    const match = /"id":"([^"]+)"/.exec(body.prompt);
    return Response.json({
      conversationId: 'conv-polish-1',
      response: JSON.stringify({ cards: [{ id: match?.[1] ?? '', title: 'Lazy Polished Title' }] }),
      model: 'gemini-4-hydrogen-medium',
    });
  });

  show();
  fireEvent.click(button(/Polish Top 3/));
  expect(await screen.findByRole('heading', { name: 'Lazy Polished Title' })).toBeInTheDocument();
  expect(notify).toHaveBeenLastCalledWith('Polished top cards via Antigravity.');
});

it('clears paid polish confirmation whenever top cards, repos, model, or engine change (W2-PD-07)', async () => {
  store().updateAdvisorConfig({ engine: 'gemini_api', model: 'gemini-4-hydrogen', savedApiKey: 'AIza-test-key', rememberApiKeyLocally: true });
  const paidCalls: string[] = [];
  vi.mocked(fetch).mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes('generativelanguage.googleapis.com')) {
      paidCalls.push(url);
      return Response.json({ output_text: JSON.stringify({ cards: [] }) });
    }
    throw new TypeError('Failed to fetch');
  });

  show();
  const triggerOfflineConfirm = async () => {
    fireEvent.click(button(/Polish Top 3/));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Paid Gemini API confirmation/);
  };

  // 1. Snoozing a card invalidates the pending paid confirmation immediately.
  await triggerOfflineConfirm();
  fireEvent.click(screen.getAllByRole('button', { name: 'Snooze' })[0]);
  expect(screen.queryByRole('button', { name: 'Use Paid Gemini API' })).not.toBeInTheDocument();

  // 2. Changing advisor model invalidates the pending paid confirmation.
  await triggerOfflineConfirm();
  act(() => {
    store().updateAdvisorConfig({ model: 'gemini-4-carbon' });
  });
  expect(screen.queryByRole('button', { name: 'Use Paid Gemini API' })).not.toBeInTheDocument();

  // 3. Re-syncing local project signals invalidates the pending paid confirmation.
  await triggerOfflineConfirm();
  act(() => {
    store().setLocalProjectSignals([
      {
        projectId: 'prj_synced_new',
        name: 'fresh-repo',
        source: 'local_git',
        language: 'TypeScript',
        isPublicFacing: true,
        lastCommitAt: new Date().toISOString(),
        recentCommitCount7d: 6,
        signals: [{ kind: 'code_without_tests', summary: 'Fresh untracked signal', confidence: 'high' }],
        scannedAt: new Date().toISOString(),
      },
    ]);
  });
  expect(screen.queryByRole('button', { name: 'Use Paid Gemini API' })).not.toBeInTheDocument();

  // 4. Switching advisor engine to antigravity_cli invalidates the pending paid confirmation.
  await triggerOfflineConfirm();
  act(() => {
    store().updateAdvisorConfig({ engine: 'antigravity_cli' });
  });
  expect(screen.queryByRole('button', { name: 'Use Paid Gemini API' })).not.toBeInTheDocument();
  expect(paidCalls).toHaveLength(0);
});

it('gates /meta-council/status to the council sub-tab, previews Claude Pro fallback when agy CLI is missing, and renders quotaSourceNote on completed seats (W2-PD-08)', async () => {
  store().setExternalSubscriptions({ codexEnabled: true, claudeEnabled: true });
  const requestedPaths: string[] = [];
  vi.mocked(fetch).mockImplementation(async (input) => {
    const url = String(input);
    requestedPaths.push(new URL(url).pathname);
    if (url.endsWith('/meta-council/status')) {
      return Response.json({
        checkedAt: '2026-12-26T12:00:00.000Z',
        clis: {
          agy: { installed: false, version: null },
          codex: { installed: true, version: 'codex 1.2.0' },
          claude: { installed: true, version: 'claude 2.0.0' },
        },
      });
    }
    if (url.endsWith('/meta-council/run')) {
      return Response.json({
        id: 'council-live-fallback',
        ranAt: '2026-12-26T12:01:00.000Z',
        focusTopic: 'Fallback audit',
        mode: 'live_bridge',
        includedWebResearch: false,
        seats: [
          {
            seatId: 'codex_astra',
            provider: 'openai',
            modelName: 'GPT-6.3-Astra (High)',
            roleLabel: 'Systems',
            status: 'ok',
            quotaSourceNote: 'OpenAI Codex CLI (gpt-6.3-astra)',
            headlineTake: 'Codex verified.',
          },
          {
            seatId: 'claude_opus',
            provider: 'anthropic',
            modelName: 'Claude (claude-opus-5-5)',
            roleLabel: 'Architecture',
            status: 'ok',
            quotaSourceNote: 'Claude Pro/Max CLI fallback (claude -p --model claude-opus-5-5)',
            headlineTake: 'Claude direct fallback verified.',
          },
        ],
        consensusSummary: '2 seats completed.',
        proposals: [],
      });
    }
    return Response.json({ ok: true });
  });

  show();
  // On the moves sub-tab, /meta-council/status must never be queried.
  expect(requestedPaths.filter((p) => p === '/meta-council/status')).toHaveLength(0);

  fireEvent.click(button(/Meta Coach & Council/));
  await waitFor(() => expect(requestedPaths.filter((p) => p === '/meta-council/status')).toHaveLength(1));

  // Missing agy disables Gemini 4 Neon High and truthfully previews Claude Pro/Max fallback.
  const geminiBtn = button(/Gemini 4 Neon High/);
  expect(geminiBtn).toBeDisabled();
  expect(geminiBtn).toHaveTextContent(/Antigravity CLI.*not detected on PATH/);

  const claudeBtn = button(/Claude Opus \(opus\)/);
  expect(claudeBtn).not.toBeDisabled();
  expect(claudeBtn).toHaveAttribute('aria-pressed', 'true');
  expect(claudeBtn).toHaveTextContent(/Claude Pro\/Max direct fallback \(Antigravity CLI missing\)/);

  await act(async () => fireEvent.click(button(/Convene Council/)));
  expect(sentTo('/meta-council/run')).toEqual([
    expect.objectContaining({ seats: ['codex_astra', 'claude_opus'] }),
  ]);

  // Completed council session cards display each seat's actual quotaSourceNote.
  expect(screen.getByText(/Quota source: OpenAI Codex CLI \(gpt-6\.3-astra\)/)).toBeInTheDocument();
  expect(screen.getByText(/Quota source: Claude Pro\/Max CLI fallback \(claude -p --model claude-opus-5-5\)/)).toBeInTheDocument();
});
