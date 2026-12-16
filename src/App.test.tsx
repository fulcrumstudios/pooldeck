import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import App from './App';
import { buildDemoUltraState } from './data/plans';
import { useDashboardStore } from './store/useDashboardStore';
import { buildZeroLoginSnapshotUrl } from './utils/syncLink';

describe('PoolDeck App E2E UI', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    useDashboardStore.getState().resetAllData();
  });

  it('renders Pool Deck, switches across all 5 consolidated tabs cleanly, and toggles API Value mode', async () => {
    useDashboardStore.getState().loadDemoProfile();
    render(<App />);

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

  it('supports quick-action logging with 1-click Undo toast and Feature Finder routing', () => {
    useDashboardStore.getState().loadDemoProfile();
    render(<App />);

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
    const { unmount } = render(<App />);
    expect(useDashboardStore.getState().googleLiveSync.oauthClientId).toBe('test.apps.googleusercontent.com');
    expect(useDashboardStore.getState().googleLiveSync.gcpProjectId).toBe('proj-1');
    expect(window.location.hash).toBe('');
    unmount();

    const remote = buildDemoUltraState(new Date('2026-12-10T10:00:00Z'));
    remote.pools['antigravity'].primaryRemainingPct = 12;
    const url = await buildZeroLoginSnapshotUrl('http://localhost/', remote);
    window.history.replaceState(null, '', `#snapshot=${url.split('#snapshot=')[1]}`);
    render(<App />);

    expect(await screen.findByText(/Incoming PoolDeck phone snapshot/i)).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    expect(useDashboardStore.getState().pools['antigravity'].primaryRemainingPct).toBe(35);

    fireEvent.click(screen.getByRole('button', { name: /^Import$/i }));
    expect(useDashboardStore.getState().pools['antigravity'].primaryRemainingPct).toBe(12);
  });
});
