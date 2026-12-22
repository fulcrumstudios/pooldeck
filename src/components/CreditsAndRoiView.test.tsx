import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useDashboardStore } from '../store/useDashboardStore';
import { computeCreditSummary } from '../utils/creditLedger';
import { CreditsAndRoiView } from './CreditsAndRoiView';

const NOW = new Date('2026-12-22T15:00:00.000Z');
const store = () => useDashboardStore.getState();
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const activeUsd = () => computeCreditSummary(store().creditTranches, NOW).activeBalanceUsd;
const notify = vi.fn();
const lastMessage = () => notify.mock.lastCall?.[0];
const undoLast = () => act(() => notify.mock.lastCall?.[1]());

beforeEach(() => {
  vi.setSystemTime(NOW);
  notify.mockClear();
  store().resetAllData();
  store().selectTier('ai_ultra_20x', { completeOnboarding: true });
});
afterEach(() => void vi.useRealTimers());

it('takes back a claim, a logged spend and a deleted grant', () => {
  render(<CreditsAndRoiView onNotify={notify} />);
  fireEvent.click(button('Mark $100 Claimed'));
  expect(activeUsd()).toBe(100);
  expect(screen.getByText('Current month claimed')).toBeInTheDocument();
  undoLast();
  expect(activeUsd()).toBe(0);
  expect(store().perks.find((p) => p.id === 'perk-claim-cloud')?.completed).toBe(false);

  fireEvent.click(button('Claim'));
  type('Spend in USD', '12.5');
  fireEvent.click(button('Log Spend'));
  expect(lastMessage()).toBe('Logged $12.50 spend ($12.50 from credits).');
  expect(activeUsd()).toBe(87.5);
  undoLast();
  expect(activeUsd()).toBe(100);
  expect(store().usageLogs.map((l) => l.label)).not.toContain('Gemini API run');

  fireEvent.click(button('Delete the 2026-12 grant'));
  expect(store().creditTranches).toEqual([]);
  undoLast();
  expect(activeUsd()).toBe(100);
});

it('does not log or grant amounts that make no sense', () => {
  render(<CreditsAndRoiView onNotify={notify} />);
  for (const amount of ['0', '-5', '']) {
    type('Spend in USD', amount);
    expect(button('Log Spend')).toBeDisabled();
  }
  const before = store().creditTranches;
  type('Grant month', 'December');
  fireEvent.click(button('Add Grant'));
  expect(notify).toHaveBeenLastCalledWith('Enter a month like 2026-12 and an amount above $0.');
  expect(store().creditTranches).toBe(before);
});

it('does not call a month claimed that has no grant', () => {
  store().selectTier('ai_plus', { completeOnboarding: true });
  render(<CreditsAndRoiView onNotify={notify} />);
  expect(screen.queryByText('Current month claimed')).not.toBeInTheDocument();
});

it('shows an agent report of a prepay problem until it is cleared', () => {
  store().setPoolDepletionFlag('cloud-credits', { depleted: true, note: 'HTTP 402', flaggedAt: NOW.toISOString(), source: 'mcp_agent' });
  render(<CreditsAndRoiView onNotify={notify} />);
  fireEvent.click(button('Clear'));
  expect(store().poolFlags).toEqual({});
});
