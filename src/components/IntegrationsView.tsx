import { useRef, useState } from 'react';
import { Cloud, Download, RefreshCw, Terminal, Upload } from 'lucide-react';
import type { SessionAwareness } from '../hooks/useSessionAwareness';
import { syncWithBridge } from '../store/bridgeSync';
import { syncGoogleNumbers } from '../store/googleSync';
import { undoPoint, useDashboardStore } from '../store/useDashboardStore';
import { getSessionGeminiApiKey } from '../utils/geminiClient';
import {
  GOOGLE_SCOPES,
  coversScopes,
  getActiveGoogleSession,
  requestGoogleOAuthSession,
  resolveOAuthClientForScopes,
  signOutGoogleSession,
  syncStateWithDriveAppData,
  useGoogleSession,
  type CloudSyncResult,
} from '../utils/googleOAuth';
import { downloadTextFile, exportDashboardJson, parseDashboardBackupJson, parseGcpBillingCsv } from '../utils/importers';
import { parseAgyUsageOutput, resolveLocalBridgeBase } from '../utils/localBridge';
import { McpServerCard } from './McpServerCard';
import type { Notify } from './ui/Toast';

const FIELD = 'rounded-xl border border-hairline surface-elevated px-3 py-1.5 font-mono-tabular text-ink';
const BUTTON = 'inline-flex items-center gap-1.5 rounded-xl surface-elevated border border-hairline px-3 py-1.5 font-semibold text-ink hover:border-strong disabled:opacity-50 cursor-pointer';
const PRIMARY_BUTTON = 'inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3 py-1.5 font-bold text-white hover:bg-blue-500 disabled:opacity-50 cursor-pointer';

const CLOUD_SYNC_NEWS: Record<CloudSyncResult['direction'], string> = {
  pulled: 'Took over the dashboard from your cloud copy.',
  pushed: 'Saved your dashboard to your cloud copy.',
  empty: 'There is nothing to sync yet.',
};

/** Clears itself after each pick, so that choosing the same file again works too. */
function FileButton({ label, accept, disabled = false, onPick }: { label: string; accept: string; disabled?: boolean; onPick: (file: File) => void }) {
  return (
    <label
      aria-disabled={disabled || undefined}
      className={`${BUTTON} focus-within:border-blue-500 ${disabled ? 'opacity-50 pointer-events-none cursor-not-allowed' : ''}`}
    >
      <Upload className="h-3.5 w-3.5" /> {label}
      <input
        type="file"
        accept={accept}
        disabled={disabled}
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!disabled && file) onPick(file);
        }}
      />
    </label>
  );
}

interface IntegrationsViewProps {
  sessions: SessionAwareness;
  onOpenGeminiAudit: () => void;
  onOpenPhoneSync: () => void;
  onNotify: Notify;
}

export function IntegrationsView({ sessions, onOpenGeminiAudit, onOpenPhoneSync, onNotify }: IntegrationsViewProps) {
  const externalSubscriptions = useDashboardStore((s) => s.externalSubscriptions);
  const session = useGoogleSession();
  const actions = useDashboardStore.getState();
  const [bridgeInput, setBridgeInput] = useState(actions.agySyncConfig.bridgeUrl);
  const [agyPaste, setAgyPaste] = useState('');
  const [oauthClient, setOauthClient] = useState(actions.googleLiveSync.oauthClientId);
  const [gcpProject, setGcpProject] = useState(actions.googleLiveSync.gcpProjectId);
  const [busy, setBusy] = useState<'bridge' | 'google' | 'screenshot' | null>(null);
  const screenshotInFlightRef = useRef(false);

  /** Runs something that can fail, and tells the user why when it does. */
  const run = async (task: typeof busy, work: () => Promise<void> | void) => {
    if (task) setBusy(task);
    try {
      await work();
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'That did not work. Please try again.');
    } finally {
      if (task) setBusy((current) => (current === task ? null : current));
    }
  };

  const syncBridge = () =>
    run('bridge', async () => {
      if (!resolveLocalBridgeBase(bridgeInput)) {
        onNotify('The bridge has to run on this PC. Use an address like http://127.0.0.1:47321.');
        return;
      }
      actions.updateAgyBridgeUrl(bridgeInput);
      const synced = await syncWithBridge(bridgeInput, true);
      void sessions.refresh();
      onNotify(synced ? `Synced live bridge: ${synced.projectCount} local repo(s) + multi-provider telemetry.` : 'Local bridge offline. Run `npm run agy-bridge` in your PoolDeck repo.');
    });

  const connectGoogle = (withNumbers: boolean) =>
    run('google', async () => {
      const userClientId = oauthClient.trim();
      actions.updateGoogleLiveSyncConfig({ oauthClientId: userClientId, gcpProjectId: gcpProject.trim() });
      const { clientId } = resolveOAuthClientForScopes({ userClientId, includeDrive: withNumbers, includeCloudMonitoring: withNumbers });
      if (!clientId) {
        onNotify('Enter a Google OAuth Web Client ID for live Drive/Cloud Monitoring scopes.');
        return;
      }
      const scopes = [GOOGLE_SCOPES.driveAppData, GOOGLE_SCOPES.email, ...(withNumbers ? [GOOGLE_SCOPES.driveReadonly, GOOGLE_SCOPES.monitoringReadonly] : [])];
      const active = getActiveGoogleSession();
      const signedIn = coversScopes(active, scopes) && active.clientId === clientId ? active : await requestGoogleOAuthSession(clientId, scopes);
      actions.updateGoogleLiveSyncConfig({ connectedEmail: signedIn.email });

      const { direction, cloudState, syncedAt } = await syncStateWithDriveAppData(signedIn.accessToken, useDashboardStore.getState());
      const undo = undoPoint();
      actions.applyCloudSyncedState(cloudState, syncedAt);
      const numbers = withNumbers ? await syncGoogleNumbers() : { synced: [], problems: [] };
      onNotify(
        [`Connected Google (${signedIn.email ?? 'signed in'}).`, CLOUD_SYNC_NEWS[direction], numbers.synced.join(' · '), ...numbers.problems].filter(Boolean).join(' '),
        direction === 'pulled' ? undo : undefined
      );
    });

  const applyPaste = () =>
    run(null, () => {
      const undo = undoPoint();
      actions.applyAgyUsageSync(parseAgyUsageOutput(agyPaste), 'agy_cli_paste');
      setAgyPaste('');
      onNotify('Applied pasted Antigravity usage!', undo);
    });

  const readScreenshot = (file: File) => {
    if (screenshotInFlightRef.current || busy === 'screenshot') return Promise.resolve();
    screenshotInFlightRef.current = true;
    return run('screenshot', async () => {
      try {
        const { extractUsageFromScreenshot } = await import('../utils/aiAdvisor');
        const result = await extractUsageFromScreenshot({
          apiKey: getSessionGeminiApiKey() || useDashboardStore.getState().advisorConfig.savedApiKey,
          file,
        });
        const undo = undoPoint();
        actions.applyScreenshotSync(result);
        onNotify(`Screenshot synced: ${result.summary}`, undo);
      } finally {
        screenshotInFlightRef.current = false;
      }
    });
  };

  const importCsv = (file: File) =>
    run(null, async () => {
      const { aiApiSpendUsd, rowCount } = parseGcpBillingCsv(await file.text());
      const label = `GCP CSV (${rowCount} rows)`;
      const isKnown = useDashboardStore.getState().usageLogs.some((l) => l.source === 'csv_import' && l.label === label && l.delta === aiApiSpendUsd);
      if (isKnown) {
        onNotify('This bill was imported before, so its spend is already in your credits.');
        return;
      }
      const undo = undoPoint();
      actions.logCloudSpend(aiApiSpendUsd, label, 'csv_import');
      onNotify(`Imported GCP CSV: $${aiApiSpendUsd.toFixed(2)} AI API spend across ${rowCount} rows.`, undo);
    });

  const restoreBackup = (file: File) =>
    run(null, async () => {
      const backup = parseDashboardBackupJson(await file.text());
      const undo = undoPoint();
      actions.importBackupState(backup);
      onNotify('Restored backup.', undo);
    });

  const resetAll = () => {
    const undo = undoPoint();
    actions.resetAllData();
    onNotify('Reset PoolDeck to defaults.', undo);
  };

  return (
    <div className="space-y-4 text-xs">
      <McpServerCard sessions={sessions} onNotify={onNotify} />

      <section className="surface-card rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-violet-500" />
            <h2 className="text-sm font-bold text-ink">Local Multi-Provider Bridge (`npm run agy-bridge`)</h2>
          </div>
          <button type="button" disabled={busy === 'bridge'} onClick={() => void syncBridge()} className={PRIMARY_BUTTON}>
            <RefreshCw className={`h-3.5 w-3.5 ${busy === 'bridge' ? 'animate-spin' : ''}`} /> Sync Bridge Now
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          <input value={bridgeInput} onChange={(e) => setBridgeInput(e.target.value)} aria-label="Bridge address" className={`flex-1 min-w-52 ${FIELD}`} />
          {([['codexEnabled', 'OpenAI Codex Pool'], ['claudeEnabled', 'Claude Code Pool']] as const).map(([key, label]) => (
            <label key={key} className="inline-flex items-center gap-1.5 rounded-xl surface-elevated px-3 py-1.5 cursor-pointer">
              <input type="checkbox" checked={externalSubscriptions[key]} onChange={(e) => actions.setExternalSubscriptions({ [key]: e.target.checked })} />
              <span>{label}</span>
            </label>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <input value={agyPaste} onChange={(e) => setAgyPaste(e.target.value)} placeholder="Or paste `agy usage --json` output here..." className={`flex-1 min-w-52 ${FIELD}`} />
          <button type="button" disabled={!agyPaste.trim()} onClick={() => void applyPaste()} className={BUTTON}>Apply Paste</button>
          <FileButton label={busy === 'screenshot' ? 'Reading...' : 'Screenshot OCR'} accept="image/*" disabled={busy === 'screenshot'} onPick={(file) => void readScreenshot(file)} />
        </div>
      </section>

      <section className="surface-card rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-blue-500" />
            <h3 className="text-sm font-bold text-ink">Google OAuth · Drive Storage &amp; Cloud Sync</h3>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onOpenPhoneSync} className="rounded-lg border border-hairline surface-elevated px-2.5 py-1 font-semibold text-ink hover:border-strong cursor-pointer">Phone Sync QR</button>
            <button type="button" onClick={onOpenGeminiAudit} className="rounded-lg border border-hairline surface-elevated px-2.5 py-1 font-semibold text-blue-500 hover:border-strong cursor-pointer">Ask My Gemini Auto-Fill</button>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          <input value={oauthClient} onChange={(e) => setOauthClient(e.target.value)} placeholder="Optional BYO Google OAuth Client ID..." className={FIELD} />
          <input value={gcpProject} onChange={(e) => setGcpProject(e.target.value)} placeholder="Optional GCP Project ID (Cloud Monitoring)..." className={FIELD} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy === 'google'} onClick={() => void connectGoogle(false)} className={PRIMARY_BUTTON}>
            {session ? `Re-Sync Cloud (${session.email ?? 'Signed in'})` : 'Sign in for Cloud Sync'}
          </button>
          <button type="button" disabled={busy === 'google'} onClick={() => void connectGoogle(true)} className={BUTTON}>Connect Live Drive &amp; Monitoring</button>
          {session && (
            <button type="button" onClick={() => { signOutGoogleSession(); onNotify('Signed out of Google session.'); }} className="rounded-xl surface-elevated px-3 py-1.5 text-ink-muted hover:text-ink cursor-pointer">Sign Out</button>
          )}
        </div>
      </section>

      <section className="surface-card rounded-2xl p-4 space-y-3">
        <h3 className="text-sm font-bold text-ink">Billing CSV &amp; Local Backup</h3>
        <div className="flex flex-wrap items-center gap-2">
          <FileButton label="Import GCP Billing CSV" accept=".csv" onPick={(file) => void importCsv(file)} />
          <button type="button" onClick={() => { downloadTextFile('pooldeck-backup.json', exportDashboardJson(useDashboardStore.getState())); onNotify('Exported backup JSON.'); }} className={BUTTON}>
            <Download className="h-3.5 w-3.5" /> Export Backup
          </button>
          <FileButton label="Restore Backup" accept=".json" onPick={(file) => void restoreBackup(file)} />
          <button type="button" onClick={resetAll} className="ml-auto rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 font-bold text-rose-500 hover:bg-rose-500/20 cursor-pointer">
            Reset All Data
          </button>
        </div>
      </section>
    </div>
  );
}
