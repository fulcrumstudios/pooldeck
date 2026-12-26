import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildFreshState } from '../data/plans';
import type { SessionAwareness } from '../hooks/useSessionAwareness';
import { useDashboardStore } from '../store/useDashboardStore';
import { computeCreditSummary } from '../utils/creditLedger';
import { setSessionGeminiApiKey } from '../utils/geminiClient';
import { signOutGoogleSession } from '../utils/googleOAuth';
import { exportDashboardJson } from '../utils/importers';
import { DEFAULT_AGY_BRIDGE_URL } from '../utils/localBridge';
import { IntegrationsView } from './IntegrationsView';

const store = () => useDashboardStore.getState();
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const sessions: SessionAwareness = { status: null, busy: false, isOffered: false, setOffer: vi.fn(), refresh: vi.fn(async () => {}), install: vi.fn(async () => {}), uninstall: vi.fn(async () => {}) };
const notify = vi.fn();

const show = () => render(<IntegrationsView sessions={sessions} onOpenGeminiAudit={vi.fn()} onOpenPhoneSync={vi.fn()} onNotify={notify} />);
/** Waits for the next message to the user, and gives back what its Undo button would do. */
async function nextMessage(text: RegExp): Promise<() => void> {
  await waitFor(() => expect(notify).toHaveBeenCalled());
  // The view still turns its buttons back on after the message.
  await act(async () => {});
  const [message, undo] = notify.mock.lastCall!;
  expect(message).toMatch(text);
  notify.mockClear();
  return () => act(() => undo());
}
const pick = (label: string, text: string) => fireEvent.change(screen.getByLabelText(label), { target: { files: [{ text: async () => text }] } });

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
  store().resetAllData();
  notify.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  setSessionGeminiApiKey('');
  act(signOutGoogleSession);
  delete window.google;
});

it('refuses a bridge on another computer and keeps the address that works', async () => {
  show();
  fireEvent.change(screen.getByLabelText('Bridge address'), { target: { value: 'http://192.168.1.20:47321' } });
  fireEvent.click(button(/Sync Bridge Now/));
  await nextMessage(/has to run on this PC/);
  expect(store().agySyncConfig.bridgeUrl).toBe(DEFAULT_AGY_BRIDGE_URL);
  expect(fetch).not.toHaveBeenCalled();
});

describe('files', () => {
  it('counts an imported bill once, and takes it back on Undo', async () => {
    store().selectTier('ai_ultra_20x', { completeOnboarding: true });
    store().claimMonthlyCloudCredit();
    const left = () => computeCreditSummary(store().creditTranches, new Date()).activeBalanceUsd;
    const logsBefore = store().usageLogs;
    const bill = 'Service description,SKU description,Cost ($)\nVertex AI,Veo,14.25\nGenerative Language API,"Neon,\ninput",5.75';
    show();

    pick('Import GCP Billing CSV', bill);
    const undo = await nextMessage(/\$20\.00 AI API spend across 2 rows/);
    expect(left()).toBe(80);
    pick('Import GCP Billing CSV', bill);
    await nextMessage(/was imported before/);
    expect(left()).toBe(80);

    undo();
    expect(left()).toBe(100);
    expect(store().usageLogs).toEqual(logsBefore);
  });

  it('restores a backup or resets everything, and can take back either', async () => {
    const backup = exportDashboardJson(buildFreshState('ai_ultra_5x', 12, true));
    store().selectTier('ai_plus', { completeOnboarding: true });
    show();

    pick('Restore Backup', backup);
    const undoRestore = await nextMessage(/Restored backup/);
    expect(store().selectedTier).toBe('ai_ultra_5x');
    undoRestore();
    expect(store().selectedTier).toBe('ai_plus');

    fireEvent.click(button('Reset All Data'));
    const undoReset = await nextMessage(/Reset PoolDeck/);
    expect(store().onboarded).toBe(false);
    undoReset();
    expect(store()).toMatchObject({ onboarded: true, selectedTier: 'ai_plus' });
  });

  it('says what is wrong with a file and changes nothing', async () => {
    show();
    const before = store().pools;
    pick('Restore Backup', '{"hello":"world"}');
    await nextMessage(/missing required PoolDeck schema fields/);
    expect(store().pools).toBe(before);
  });

  it('disables Screenshot OCR while in flight and blocks overlapping Vision API calls', async () => {
    setSessionGeminiApiKey('test-gemini-key');
    let resolveVision!: (resp: Response) => void;
    const visionFetch = vi.fn(() => new Promise<Response>((resolve) => { resolveVision = resolve; }));
    vi.stubGlobal('fetch', visionFetch);

    show();
    const firstFile = new File(['png-1'], 'usage-1.png', { type: 'image/png' });
    const secondFile = new File(['png-2'], 'usage-2.png', { type: 'image/png' });

    const initialInput = screen.getByLabelText('Screenshot OCR');
    expect(initialInput).not.toBeDisabled();

    // First upload + immediate same-tick duplicate before React flushes disabled state.
    fireEvent.change(initialInput, { target: { files: [firstFile] } });
    fireEvent.change(initialInput, { target: { files: [secondFile] } });

    const readingInput = await screen.findByLabelText('Reading...');
    expect(readingInput).toBeDisabled();
    await waitFor(() => expect(visionFetch).toHaveBeenCalledTimes(1));

    // Another upload attempt while the button says "Reading..." must also be ignored.
    fireEvent.change(readingInput, { target: { files: [secondFile] } });
    await act(async () => {});
    expect(visionFetch).toHaveBeenCalledTimes(1);

    resolveVision(
      Response.json({
        output_text: JSON.stringify({
          detectedScreen: 'Antigravity Quota',
          summary: 'Antigravity 72% remaining',
          updates: [{ poolId: 'antigravity', primaryRemainingPct: 72 }],
        }),
      }),
    );

    const undo = await nextMessage(/Screenshot synced: Antigravity 72% remaining/);
    expect(screen.getByLabelText('Screenshot OCR')).not.toBeDisabled();
    expect(store().pools.antigravity.primaryRemainingPct).toBe(72);
    expect(visionFetch).toHaveBeenCalledTimes(1);

    undo();
    expect(store().pools.antigravity.primaryRemainingPct).not.toBe(72);
  });

  it('rejects non-image and >20 MiB screenshot uploads locally with zero Vision API calls', async () => {
    setSessionGeminiApiKey('test-gemini-key');
    const visionFetch = vi.fn();
    vi.stubGlobal('fetch', visionFetch);
    show();

    const pdfFile = new File(['%PDF-1.7'], 'invoice.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('Screenshot OCR'), { target: { files: [pdfFile] } });
    await nextMessage(/upload an image screenshot/i);
    expect(visionFetch).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Screenshot OCR')).not.toBeDisabled();

    const hugeFile = new File([new Uint8Array(21 * 1024 * 1024)], 'huge.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('Screenshot OCR'), { target: { files: [hugeFile] } });
    await nextMessage(/too large.*20 MiB/i);
    expect(visionFetch).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Screenshot OCR')).not.toBeDisabled();
  });
});

describe('Google sign-in', () => {
  const CLIENT = '111-a.apps.googleusercontent.com';

  /** Google's sign-in window and the user's private Drive folder. `refuse` makes matching requests fail. */
  function fakeGoogle({ cloudCopy, refuse }: { cloudCopy?: unknown; refuse?: string } = {}) {
    const signIns: Array<{ client: unknown; scopes: string }> = [];
    window.google = {
      accounts: {
        oauth2: {
          initTokenClient: (cfg) => ({
            requestAccessToken: () => {
              signIns.push({ client: cfg.client_id, scopes: String(cfg.scope) });
              (cfg.callback as (resp: unknown) => void)({ access_token: 'token', expires_in: 3600, scope: cfg.scope });
            },
          }),
        },
      },
    };
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (refuse && url.includes(refuse)) return Response.json({ error: { message: 'Permission denied on resource project' } }, { status: 403 });
      if (url.includes('/userinfo')) return Response.json({ email: 'me@example.com' });
      if (url.includes('/about?')) return Response.json({ storageQuota: { usage: String(900 * 1024 ** 3), limit: String(5120 * 1024 ** 3) } });
      if (url.includes('alt=media')) return Response.json(cloudCopy);
      return Response.json({ files: cloudCopy ? [{ id: 'f1' }] : [], id: 'f1' });
    });
    return signIns;
  }
  const useClient = (id: string) => fireEvent.change(screen.getByPlaceholderText(/OAuth Client ID/), { target: { value: id } });

  it('takes over the cloud copy, and gives back what was there before on Undo', async () => {
    fakeGoogle({ cloudCopy: { ...buildFreshState('ai_ultra_20x', 20, true), stateUpdatedAt: new Date().toISOString() } });
    show();
    useClient(CLIENT);
    fireEvent.click(button('Sign in for Cloud Sync'));
    const undo = await nextMessage(/Connected Google \(me@example\.com\)\. Took over the dashboard/);
    expect(store()).toMatchObject({ selectedTier: 'ai_ultra_20x', onboarded: true });
    undo();
    expect(store()).toMatchObject({ selectedTier: 'ai_pro', onboarded: false });
  });

  it('asks again only for another OAuth client or for more than was allowed', async () => {
    const signIns = fakeGoogle();
    show();
    useClient(CLIENT);
    fireEvent.click(button('Sign in for Cloud Sync'));
    await nextMessage(/nothing to sync yet/);
    fireEvent.click(button(/Re-Sync Cloud/));
    await nextMessage(/nothing to sync yet/);
    expect(signIns).toHaveLength(1);

    fireEvent.click(button('Connect Live Drive & Monitoring'));
    await nextMessage(/Drive 900 GB/);
    expect(signIns).toHaveLength(2);
    expect(signIns[1].scopes).toContain('drive.metadata.readonly');
    expect(store().pools['google-one-storage'].used).toBe(900);

    // Another client has a Drive folder of its own, so its files are not the ones the user expects.
    useClient('222-b.apps.googleusercontent.com');
    fireEvent.click(button(/Re-Sync Cloud/));
    await nextMessage(/Saved your dashboard to your cloud copy/);
    expect(signIns[2]?.client).toBe('222-b.apps.googleusercontent.com');
  });

  it('keeps what worked and passes on why the rest did not', async () => {
    fakeGoogle({ refuse: 'monitoring.googleapis.com' });
    show();
    useClient(CLIENT);
    fireEvent.change(screen.getByPlaceholderText(/GCP Project ID/), { target: { value: 'my-project' } });
    fireEvent.click(button('Connect Live Drive & Monitoring'));
    await nextMessage(/Drive 900 GB .*Cloud Monitoring.*Permission denied on resource project/);
    expect(store().pools['google-one-storage'].used).toBe(900);
  });
});
