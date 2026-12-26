import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useDashboardStore } from '../store/useDashboardStore';
import { NextMovesView } from './NextMovesView';

const store = () => useDashboardStore.getState();
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const notify = vi.fn();
const refresh = { target: null, refreshAll: vi.fn(async () => {}), refreshPool: vi.fn(async () => {}) };
const show = () => render(<NextMovesView refresh={refresh} onNotify={notify} />);
/** What the bridge was sent to this path, in order. */
const sentTo = (path: string) => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith(path)).map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true })));
  store().loadDemoProfile();
  notify.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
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
  await act(async () => fireEvent.click(button(/Polish Top 3/)));
  expect(urls.filter((u) => u.includes('generativelanguage.googleapis.com'))).toHaveLength(0);
  expect(screen.queryByRole('button', { name: 'Use Paid Gemini API' })).not.toBeInTheDocument();
  expect(notify).toHaveBeenLastCalledWith('Antigravity CLI failed: exit 1');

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

  await act(async () => fireEvent.click(button(/Polish Top 3/)));
  expect(urls.filter((u) => u.includes('generativelanguage.googleapis.com'))).toHaveLength(0);
  expect(screen.getByRole('alert')).toHaveTextContent(/Paid Gemini API confirmation/);

  await act(async () => fireEvent.click(button('Use Paid Gemini API')));
  expect(urls.filter((u) => u.includes('generativelanguage.googleapis.com'))).toHaveLength(1);
  expect(screen.getByRole('heading', { name: 'Explicit Paid Polish' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Use Paid Gemini API' })).not.toBeInTheDocument();
});
