import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SessionAwareness } from '../hooks/useSessionAwareness';
import { useDashboardStore } from '../store/useDashboardStore';
import type { SessionAwarenessStatus, SessionClientId } from '../utils/sessionAwarenessBridge';
import { McpServerCard } from './McpServerCard';

const notify = vi.fn();
const install = vi.fn(async () => {});
const refresh = vi.fn(async () => {});

function statusWith(detected: SessionClientId[], changes: Partial<SessionAwarenessStatus> = {}): SessionAwarenessStatus {
  const all: SessionClientId[] = ['antigravity', 'claude', 'cursor'];
  return {
    ok: true, allDetectedAware: false, detectedCount: detected.length, awareCount: 0, tierConfigured: false, selectedTier: null,
    briefPreview: 'brief from the bridge', briefTokensEstimate: 95, detectedTools: { hasColabMcp: false, hasGeminiApiPlugin: false }, runtimeReady: true,
    clients: all.map((id) => ({ id, name: id, mechanisms: ['MCP Server'], detail: '', detected: detected.includes(id), mcpConfigured: false, hookConfigured: false, skillsInstalled: false, aware: false })),
    ...changes,
  };
}
const cardFor = (status: SessionAwarenessStatus | null) => {
  const sessions: SessionAwareness = { status, busy: false, isOffered: false, setOffer: vi.fn(), refresh, install, uninstall: vi.fn(async () => {}) };
  return <McpServerCard sessions={sessions} onNotify={notify} />;
};
const isTicked = (id: SessionClientId) => (screen.getByLabelText(`Include ${id}`) as HTMLInputElement).checked;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
  useDashboardStore.getState().resetAllData();
  vi.clearAllMocks();
});
afterEach(() => void vi.unstubAllGlobals());

it('starts with the tools found on this PC, and keeps your own choice when the status is checked again', () => {
  const { rerender } = render(cardFor(statusWith(['claude', 'cursor'])));
  expect([isTicked('antigravity'), isTicked('claude'), isTicked('cursor')]).toEqual([false, true, true]);

  fireEvent.click(screen.getByLabelText('Include cursor'));
  rerender(cardFor(statusWith(['antigravity', 'claude', 'cursor'])));
  expect([isTicked('antigravity'), isTicked('claude'), isTicked('cursor')]).toEqual([true, true, false]);

  fireEvent.click(screen.getByRole('button', { name: /Make Sessions Aware/ }));
  expect(install).toHaveBeenCalledWith(['antigravity', 'claude']);
});

it('says where the brief it shows comes from', () => {
  const { rerender } = render(cardFor(statusWith(['claude'])));
  expect(screen.getByText(/preview from this dashboard/)).toBeInTheDocument();
  expect(screen.queryByText('brief from the bridge')).not.toBeInTheDocument();

  rerender(cardFor(statusWith(['claude'], { tierConfigured: true, selectedTier: 'ai_pro' })));
  expect(screen.getByText(/~95 tokens · live from ~\/\.pooldeck\/live-state\.json/)).toBeInTheDocument();
  expect(screen.getByText('brief from the bridge')).toBeInTheDocument();
});

it('offers the setup command while the bridge is offline, and says when it still is', async () => {
  render(cardFor(null));
  expect(screen.getByText(/setup-session-awareness\.mjs.* --tier ai_pro --billing-day 15/)).toBeInTheDocument();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Detect Local Bridge' })));
  expect(refresh).toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.stringMatching(/bridge offline/));
});
