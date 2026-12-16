import { useState } from 'react';
import { Cloud, Download, RefreshCw, Terminal, Upload } from 'lucide-react';
import { useDashboardStore } from '../store/useDashboardStore';
import { McpServerCard } from './McpServerCard';
import { extractUsageFromScreenshot } from '../utils/aiAdvisor';
import { getSessionGeminiApiKey } from '../utils/geminiClient';
import {
  GOOGLE_SCOPES,
  fetchDriveStorageQuotaWithToken,
  fetchLiveCloudMonitoringUsage,
  getActiveGoogleSession,
  requestGoogleOAuthSession,
  resolveOAuthClientForScopes,
  signOutGoogleSession,
  syncStateWithDriveAppData,
} from '../utils/googleOAuth';
import { downloadTextFile, exportDashboardJson, parseDashboardBackupJson, parseGcpBillingCsv } from '../utils/importers';
import { parseAgyUsageOutput, syncAllFromLocalBridge, syncLocalBridgeTelemetry } from '../utils/localBridge';
import type { SessionAwarenessStatus, SessionClientId } from '../utils/sessionAwarenessBridge';

interface IntegrationsViewProps {
  now: Date;
  sessionAwarenessStatus: SessionAwarenessStatus | null;
  installingSessionAwareness: boolean;
  onRefreshSessionAwareness: () => Promise<void>;
  onInstallSessionAwareness: (clients?: SessionClientId[]) => Promise<void>;
  onUninstallSessionAwareness: (clients?: SessionClientId[]) => Promise<void>;
  onOpenGeminiAudit: () => void;
  onOpenPhoneSync: () => void;
  onNotify: (msg: string) => void;
}

export function IntegrationsView({
  now,
  sessionAwarenessStatus,
  installingSessionAwareness,
  onRefreshSessionAwareness,
  onInstallSessionAwareness,
  onUninstallSessionAwareness,
  onOpenGeminiAudit,
  onOpenPhoneSync,
  onNotify,
}: IntegrationsViewProps) {
  const state = useDashboardStore();
  const actions = useDashboardStore.getState();
  const [bridgeInput, setBridgeInput] = useState(state.agySyncConfig.bridgeUrl);
  const [agyPaste, setAgyPaste] = useState('');
  const [oauthClient, setOauthClient] = useState(state.googleLiveSync.oauthClientId);
  const [gcpProject, setGcpProject] = useState(state.googleLiveSync.gcpProjectId);
  const [busy, setBusy] = useState<string | null>(null);
  const session = getActiveGoogleSession();

  const handleBridgeSync = async () => {
    setBusy('bridge');
    try {
      actions.updateAgyBridgeUrl(bridgeInput);
      const res = await syncAllFromLocalBridge(bridgeInput, true);
      if (!res) { onNotify('Local bridge offline. Run `npm run agy-bridge` in your PoolDeck repo.'); return; }
      if (res.agyRawJson) actions.applyAgyUsageSync(parseAgyUsageOutput(res.agyRawJson), 'agy_cli_live');
      actions.applyMultiProviderTelemetry(res.multiProvider);
      actions.applyBridgeTelemetryMerge(res.telemetry);
      actions.setLocalProjectSignals(res.projects);
      onNotify(`Synced live bridge: ${res.projects.length} local repo(s) + multi-provider telemetry.`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'Bridge sync failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleGoogleConnect = async (includeDriveAndMon: boolean) => {
    setBusy('oauth');
    try {
      actions.updateGoogleLiveSyncConfig({ oauthClientId: oauthClient, gcpProjectId: gcpProject });
      const resolved = resolveOAuthClientForScopes({ userClientId: oauthClient, includeDrive: includeDriveAndMon, includeCloudMonitoring: includeDriveAndMon });
      if (!resolved.clientId) { onNotify('Enter a Google OAuth Web Client ID for live Drive/Cloud Monitoring scopes.'); return; }
      const scopes = [
        GOOGLE_SCOPES.driveAppData, GOOGLE_SCOPES.email,
        ...(includeDriveAndMon ? [GOOGLE_SCOPES.driveReadonly, GOOGLE_SCOPES.monitoringReadonly] : []),
      ];
      const tok = await requestGoogleOAuthSession(resolved.clientId, scopes);
      actions.updateGoogleLiveSyncConfig({ connectedEmail: tok.email });
      const synced = await syncStateWithDriveAppData(tok.accessToken, useDashboardStore.getState());
      if (synced.direction === 'pulled') actions.applyCloudSyncedState(synced.mergedState, synced.syncedAt);
      else actions.setCloudSyncTimestamp(synced.syncedAt);
      if (includeDriveAndMon) {
        const quota = await fetchDriveStorageQuotaWithToken(tok.accessToken);
        actions.applyDriveQuotaSync({ ...quota, email: tok.email });
        if (gcpProject.trim()) {
          const snap = await fetchLiveCloudMonitoringUsage(tok.accessToken, gcpProject.trim());
          actions.applyCloudMonitoringSnapshot(snap);
        }
      }
      onNotify(`Connected Google (${tok.email ?? 'signed in'}) and synced.`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'Google sign-in failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleScreenshot = async (file: File | undefined) => {
    if (!file) return;
    setBusy('ocr');
    try {
      const key = getSessionGeminiApiKey() || state.advisorConfig.savedApiKey;
      const res = await extractUsageFromScreenshot({ apiKey: key, file });
      actions.applyScreenshotSync(res);
      onNotify(`Screenshot synced: ${res.summary}`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'Screenshot OCR failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleCsv = async (file: File | undefined) => {
    if (!file) return;
    try {
      const res = parseGcpBillingCsv(await file.text());
      actions.logCloudSpend(res.aiApiSpendUsd, `GCP CSV (${res.rowCount} rows)`, 'csv_import');
      onNotify(`Imported GCP CSV: $${res.aiApiSpendUsd.toFixed(2)} AI API spend across ${res.rowCount} rows.`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'CSV import failed.');
    }
  };

  return (
    <div className="space-y-4 text-xs">
      {/* 1. One-Click Session Awareness (MCP + SessionStart Hook + Skills) */}
      <McpServerCard
        state={state}
        now={now}
        activeFlagCount={Object.values(state.poolFlags ?? {}).filter((f) => f.depleted).length}
        sessionAwarenessStatus={sessionAwarenessStatus}
        installingSessionAwareness={installingSessionAwareness}
        onRefreshSessionAwareness={onRefreshSessionAwareness}
        onInstallSessionAwareness={onInstallSessionAwareness}
        onUninstallSessionAwareness={onUninstallSessionAwareness}
        onSyncNow={async () => {
          const merged = await syncLocalBridgeTelemetry(useDashboardStore.getState(), bridgeInput);
          if (merged) actions.applyBridgeTelemetryMerge(merged);
        }}
        onNotify={onNotify}
      />

      {/* 2. Local Multi-Provider Bridge & Subscriptions */}
      <section className="surface-card rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-violet-500" />
            <h2 className="text-sm font-bold text-ink">Local Multi-Provider Bridge (`npm run agy-bridge`)</h2>
          </div>
          <button type="button" disabled={busy === 'bridge'} onClick={() => void handleBridgeSync()} className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3 py-1.5 font-bold text-white hover:bg-blue-500 cursor-pointer">
            <RefreshCw className={`h-3.5 w-3.5 ${busy === 'bridge' ? 'animate-spin' : ''}`} /> Sync Bridge Now
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          <input value={bridgeInput} onChange={(e) => setBridgeInput(e.target.value)} className="flex-1 min-w-52 rounded-xl border border-hairline surface-elevated px-3 py-1.5 font-mono-tabular text-ink" />
          <label className="inline-flex items-center gap-1.5 rounded-xl surface-elevated px-3 py-1.5 cursor-pointer">
            <input type="checkbox" checked={state.externalSubscriptions.codexEnabled} onChange={(e) => actions.setExternalSubscriptions({ codexEnabled: e.target.checked })} />
            <span>OpenAI Codex Pool</span>
          </label>
          <label className="inline-flex items-center gap-1.5 rounded-xl surface-elevated px-3 py-1.5 cursor-pointer">
            <input type="checkbox" checked={state.externalSubscriptions.claudeEnabled} onChange={(e) => actions.setExternalSubscriptions({ claudeEnabled: e.target.checked })} />
            <span>Claude Code Pool</span>
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <input value={agyPaste} onChange={(e) => setAgyPaste(e.target.value)} placeholder="Or paste `agy usage --json` output here..." className="flex-1 min-w-52 rounded-xl border border-hairline surface-elevated px-3 py-1.5 font-mono-tabular text-ink" />
          <button type="button" onClick={() => { try { actions.applyAgyUsageSync(parseAgyUsageOutput(agyPaste), 'agy_cli_paste'); setAgyPaste(''); onNotify('Applied pasted Antigravity usage!'); } catch (e) { onNotify(e instanceof Error ? e.message : 'Invalid JSON.'); } }} className="rounded-xl surface-elevated border border-hairline px-3 py-1.5 font-semibold text-ink hover:border-strong cursor-pointer">
            Apply Paste
          </button>
          <label className="inline-flex items-center gap-1 rounded-xl surface-elevated border border-hairline px-3 py-1.5 font-semibold text-ink hover:border-strong cursor-pointer">
            <Upload className="h-3.5 w-3.5" /> {busy === 'ocr' ? 'Reading...' : 'Screenshot OCR'}
            <input type="file" accept="image/*" className="hidden" onChange={(e) => void handleScreenshot(e.target.files?.[0])} />
          </label>
        </div>
      </section>

      {/* 2. Live Google OAuth & Cloud Sync */}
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
          <input value={oauthClient} onChange={(e) => setOauthClient(e.target.value)} placeholder="Optional BYO Google OAuth Client ID..." className="rounded-xl border border-hairline surface-elevated px-3 py-1.5 font-mono-tabular text-ink" />
          <input value={gcpProject} onChange={(e) => setGcpProject(e.target.value)} placeholder="Optional GCP Project ID (Cloud Monitoring)..." className="rounded-xl border border-hairline surface-elevated px-3 py-1.5 font-mono-tabular text-ink" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy === 'oauth'} onClick={() => void handleGoogleConnect(false)} className="rounded-xl bg-blue-600 px-3 py-1.5 font-bold text-white hover:bg-blue-500 cursor-pointer">
            {session ? `Re-Sync Cloud (${session.email ?? 'Signed in'})` : 'Sign in for Cloud Sync'}
          </button>
          <button type="button" disabled={busy === 'oauth'} onClick={() => void handleGoogleConnect(true)} className="rounded-xl surface-elevated border border-hairline px-3 py-1.5 font-semibold text-ink hover:border-strong cursor-pointer">
            Connect Live Drive &amp; Monitoring
          </button>
          {session && (
            <button type="button" onClick={() => { signOutGoogleSession(); onNotify('Signed out of Google session.'); }} className="rounded-xl surface-elevated px-3 py-1.5 text-ink-muted hover:text-ink cursor-pointer">Sign Out</button>
          )}
        </div>
      </section>

      {/* 4. Billing CSV & Local Backup */}
      <section className="surface-card rounded-2xl p-4 space-y-3">
        <h3 className="text-sm font-bold text-ink">Billing CSV &amp; Local Backup</h3>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 rounded-xl surface-elevated border border-hairline px-3 py-1.5 font-semibold text-ink hover:border-strong cursor-pointer">
            <Upload className="h-3.5 w-3.5" /> Import GCP Billing CSV
            <input type="file" accept=".csv" className="hidden" onChange={(e) => void handleCsv(e.target.files?.[0])} />
          </label>
          <button type="button" onClick={() => { downloadTextFile('pooldeck-backup.json', exportDashboardJson(state)); onNotify('Exported backup JSON.'); }} className="inline-flex items-center gap-1.5 rounded-xl surface-elevated border border-hairline px-3 py-1.5 font-semibold text-ink hover:border-strong cursor-pointer">
            <Download className="h-3.5 w-3.5" /> Export Backup
          </button>
          <label className="inline-flex items-center gap-1.5 rounded-xl surface-elevated border border-hairline px-3 py-1.5 font-semibold text-ink hover:border-strong cursor-pointer">
            <Upload className="h-3.5 w-3.5" /> Restore Backup
            <input type="file" accept=".json" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; try { actions.importBackupState(parseDashboardBackupJson(await f.text())); onNotify('Restored backup.'); } catch (err) { onNotify(err instanceof Error ? err.message : 'Invalid backup.'); } }} />
          </label>
          <button type="button" onClick={() => { actions.resetAllData(); onNotify('Reset PoolDeck to defaults.'); }} className="ml-auto rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 font-bold text-rose-500 hover:bg-rose-500/20 cursor-pointer">
            Reset All Data
          </button>
        </div>
      </section>
    </div>
  );
}
