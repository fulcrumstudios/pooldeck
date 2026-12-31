import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildFreshState } from '../data/plans';
import type { SessionAwareness } from '../hooks/useSessionAwareness';
import { useDashboardStore } from '../store/useDashboardStore';
import { computeCreditSummary } from '../utils/creditLedger';
import { getSessionGeminiApiKey, setSessionGeminiApiKey } from '../utils/geminiClient';
import { signOutGoogleSession } from '../utils/googleOAuth';
import { exportDashboardJson } from '../utils/importers';
import { DEFAULT_AGY_BRIDGE_URL } from '../utils/localBridge';
import { resetScreenshotOcrCoordinatorForTests } from '../utils/screenshotOcrCoordinator';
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
  act(resetScreenshotOcrCoordinatorForTests);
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

it('toggles xAI Grok Pool and lets the user choose a Grok subscription tier', () => {
  show();
  expect(screen.queryByLabelText('xAI Grok tier')).not.toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('xAI Grok Pool'));
  expect(store().externalSubscriptions.grokEnabled).toBe(true);
  expect(store().pools['xai-grok'].visible).toBe(true);

  const tierSelect = screen.getByLabelText('xAI Grok tier');
  fireEvent.change(tierSelect, { target: { value: 'ultra' } });
  expect(store().externalSubscriptions.grokTier).toBe('ultra');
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

  it('discloses Gemini Vision billing, gates Screenshot OCR behind confirmation in CLI mode, and clears session key on reset (W2-PD-02)', async () => {
    setSessionGeminiApiKey('test-cli-session-key');
    store().updateAdvisorConfig({ engine: 'antigravity_cli' });
    const visionFetch = vi.fn(async () =>
      Response.json({
        output_text: JSON.stringify({
          detectedScreen: 'Antigravity Quota',
          summary: 'Antigravity 64% remaining',
          updates: [{ poolId: 'antigravity', primaryRemainingPct: 64 }],
        }),
      }),
    );
    vi.stubGlobal('fetch', visionFetch);

    show();
    const ocrInput = screen.getByLabelText('Screenshot OCR');
    expect(ocrInput).toHaveAccessibleDescription(/Gemini Vision API.*gemini-4-hydrogen/i);

    const shot = new File(['png-cli'], 'cli-usage.png', { type: 'image/png' });
    fireEvent.change(ocrInput, { target: { files: [shot] } });

    // In antigravity_cli mode, zero Vision API requests fire before explicit confirmation.
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Paid Gemini Vision API confirmation/i);
    expect(alert).toHaveTextContent(/cli-usage\.png/);
    expect(visionFetch).not.toHaveBeenCalled();

    // Cancelling clears confirmation with zero API calls.
    fireEvent.click(button('Cancel'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(visionFetch).not.toHaveBeenCalled();

    // Re-selecting and explicitly confirming runs the paid Vision API call once.
    fireEvent.change(screen.getByLabelText('Screenshot OCR'), { target: { files: [shot] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Use Paid Gemini Vision' }));
    await nextMessage(/Screenshot synced: Antigravity 64% remaining/);
    expect(visionFetch).toHaveBeenCalledTimes(1);
    expect(store().pools.antigravity.primaryRemainingPct).toBe(64);

    // Reset All Data wipes the in-memory session Gemini API key; Undo restores data without reviving credentials.
    act(() => {
      store().selectTier('ai_ultra_20x', { completeOnboarding: true });
    });
    fireEvent.click(button('Reset All Data'));
    const undoReset = await nextMessage(/Reset PoolDeck/);
    expect(getSessionGeminiApiKey()).toBe('');
    undoReset();
    expect(store().selectedTier).toBe('ai_ultra_20x');
    expect(getSessionGeminiApiKey()).toBe('');
  });

  it('dedupes in-flight Screenshot OCR across unmount/remount and discards late responses after reset or restore (W2-PD-03)', async () => {
    setSessionGeminiApiKey('test-gemini-key');
    let resolveFirst!: (resp: Response) => void;
    const visionFetch = vi.fn(() => new Promise<Response>((resolve) => { resolveFirst = resolve; }));
    vi.stubGlobal('fetch', visionFetch);

    const firstMount = show();
    const firstFile = new File(['png-a'], 'first.png', { type: 'image/png' });
    const secondFile = new File(['png-b'], 'second.png', { type: 'image/png' });

    fireEvent.change(screen.getByLabelText('Screenshot OCR'), { target: { files: [firstFile] } });
    await waitFor(() => expect(visionFetch).toHaveBeenCalledTimes(1));

    // Unmount and remount while the Vision request is still in flight.
    firstMount.unmount();
    const secondMount = show();
    const remountedInput = screen.getByLabelText('Reading...');
    expect(remountedInput).toBeDisabled();
    fireEvent.change(remountedInput, { target: { files: [secondFile] } });
    await act(async () => {});
    expect(visionFetch).toHaveBeenCalledTimes(1);

    resolveFirst(
      Response.json({
        output_text: JSON.stringify({
          detectedScreen: 'Antigravity Quota',
          summary: 'Antigravity 58% remaining',
          updates: [{ poolId: 'antigravity', primaryRemainingPct: 58 }],
        }),
      }),
    );

    await nextMessage(/Screenshot synced: Antigravity 58% remaining/);
    expect(store().pools.antigravity.primaryRemainingPct).toBe(58);
    expect(screen.getByLabelText('Screenshot OCR')).not.toBeDisabled();

    // Now start a second request, reset dashboard mid-flight, and confirm the late response is discarded.
    let resolveLate!: (resp: Response) => void;
    visionFetch.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveLate = resolve; }));
    fireEvent.change(screen.getByLabelText('Screenshot OCR'), { target: { files: [secondFile] } });
    await waitFor(() => expect(visionFetch).toHaveBeenCalledTimes(2));

    fireEvent.click(button('Reset All Data'));
    await nextMessage(/Reset PoolDeck/);
    const resetPct = store().pools.antigravity.primaryRemainingPct;

    resolveLate(
      Response.json({
        output_text: JSON.stringify({
          detectedScreen: 'Antigravity Quota',
          summary: 'Stale 19% reading',
          updates: [{ poolId: 'antigravity', primaryRemainingPct: 19 }],
        }),
      }),
    );
    await act(async () => {});

    expect(store().pools.antigravity.primaryRemainingPct).toBe(resetPct);
    expect(notify).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Screenshot OCR')).not.toBeDisabled();

    // Restoring a backup mid-flight must also discard a late OCR response instead of overwriting restored state.
    setSessionGeminiApiKey('test-gemini-key');
    let resolveRestoreLate!: (resp: Response) => void;
    visionFetch.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveRestoreLate = resolve; }));
    fireEvent.change(screen.getByLabelText('Screenshot OCR'), { target: { files: [secondFile] } });
    await waitFor(() => expect(visionFetch).toHaveBeenCalledTimes(3));

    const backupState = buildFreshState('ai_ultra_5x', 12, true);
    backupState.pools.antigravity.primaryRemainingPct = 91;
    pick('Restore Backup', exportDashboardJson(backupState));
    await nextMessage(/Restored backup/);

    resolveRestoreLate(
      Response.json({
        output_text: JSON.stringify({
          detectedScreen: 'Antigravity Quota',
          summary: 'Stale 12% reading',
          updates: [{ poolId: 'antigravity', primaryRemainingPct: 12 }],
        }),
      }),
    );
    await act(async () => {});
    expect(store().selectedTier).toBe('ai_ultra_5x');
    expect(store().pools.antigravity.primaryRemainingPct).toBe(91);
    expect(notify).not.toHaveBeenCalled();

    // Errors release the guard and allow a clean retry.
    setSessionGeminiApiKey('test-gemini-key');
    visionFetch.mockRejectedValueOnce(new Error('Vision temporary outage'));
    fireEvent.change(screen.getByLabelText('Screenshot OCR'), { target: { files: [firstFile] } });
    await nextMessage(/Vision temporary outage/);
    expect(screen.getByLabelText('Screenshot OCR')).not.toBeDisabled();

    visionFetch.mockResolvedValueOnce(
      Response.json({
        output_text: JSON.stringify({
          detectedScreen: 'Antigravity Quota',
          summary: 'Recovered 81% remaining',
          updates: [{ poolId: 'antigravity', primaryRemainingPct: 81 }],
        }),
      }),
    );
    fireEvent.change(screen.getByLabelText('Screenshot OCR'), { target: { files: [firstFile] } });
    await nextMessage(/Screenshot synced: Recovered 81% remaining/);
    expect(store().pools.antigravity.primaryRemainingPct).toBe(81);
    secondMount.unmount();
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
