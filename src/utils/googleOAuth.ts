import type { DashboardState, LiveCloudMonitoringSnapshot } from '../types/dashboard';
import { parseCloudMonitoringSeries } from './cloudMonitoringParser';
import { parseDriveQuotaJson, type ParsedDriveQuota } from './importers';

export const GOOGLE_SCOPES = {
  driveReadOnly: 'https://www.googleapis.com/auth/drive.metadata.readonly',
  driveAppData: 'https://www.googleapis.com/auth/drive.appdata',
  monitoringRead: 'https://www.googleapis.com/auth/monitoring.read',
  projectsReadOnly: 'https://www.googleapis.com/auth/cloudplatformprojects.readonly',
  userEmail: 'https://www.googleapis.com/auth/userinfo.email',
} as const;

/**
 * Optional public PoolDeck OAuth 2.0 Web Client ID injected at build time via
 * GitHub Actions Repository Variable (`VITE_PUBLIC_OAUTH_CLIENT_ID`).
 * Restricted exclusively to non-sensitive scopes (`drive.appdata` + `userinfo.email`).
 */
export const PUBLIC_OAUTH_CLIENT_ID: string = (
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_PUBLIC_OAUTH_CLIENT_ID ?? ''
).trim();

export function hasPublicCloudSyncOAuth(publicIdOverride?: string): boolean {
  const id = (publicIdOverride ?? PUBLIC_OAUTH_CLIENT_ID).trim();
  return id.length > 0;
}

export interface ResolvedOAuthClient {
  clientId: string;
  mode: 'public_cloud_sync' | 'custom_byo' | 'missing';
  requiresCustomClientId: boolean;
}

/**
 * Two-tier OAuth client resolution:
 * - Tier 1 (1-Tap Cloud Sync): `drive.appdata` + `userinfo.email` only -> uses user's Client ID
 *   if set, otherwise seamlessly uses PoolDeck's built-in public Client ID (zero GCP setup!).
 * - Tier 2 (Advanced Developer Telemetry): `drive.metadata.readonly` or `monitoring.read` ->
 *   strictly requires the user's own personal GCP OAuth Client ID.
 */
export function resolveOAuthClientForScopes(options: {
  userClientId: string;
  includeDrive: boolean;
  includeCloudMonitoring: boolean;
  publicClientIdOverride?: string;
}): ResolvedOAuthClient {
  const custom = options.userClientId.trim();
  const needsDeveloperScopes = options.includeDrive || options.includeCloudMonitoring;
  if (custom) {
    return { clientId: custom, mode: 'custom_byo', requiresCustomClientId: false };
  }
  const builtIn = (options.publicClientIdOverride ?? PUBLIC_OAUTH_CLIENT_ID).trim();
  if (!needsDeveloperScopes && builtIn) {
    return { clientId: builtIn, mode: 'public_cloud_sync', requiresCustomClientId: false };
  }
  return {
    clientId: '',
    mode: 'missing',
    requiresCustomClientId: needsDeveloperScopes || !builtIn,
  };
}

const CLOUD_SYNC_FILENAME = 'pooldeck-state.json';

export interface AccessibleGcpProject {
  projectId: string;
  name: string;
}

export interface GoogleSessionToken {
  accessToken: string;
  scopes: string[];
  expiresAtMs: number;
  email: string | null;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

interface GisWindow extends Window {
  google?: {
    accounts?: {
      oauth2?: {
        initTokenClient: (config: {
          client_id: string;
          scope: string;
          callback: (resp: {
            access_token?: string;
            expires_in?: number;
            scope?: string;
            error?: string;
            error_description?: string;
          }) => void;
        }) => GisTokenClient;
        revoke?: (token: string, done?: () => void) => void;
      };
    };
  };
}

// Held in memory ONLY (never persisted to localStorage)
let activeSession: GoogleSessionToken | null = null;
let gisScriptPromise: Promise<void> | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;

export type GoogleSessionChange = 'signed_in' | 'signed_out' | 'expired';
const sessionListeners = new Set<(change: GoogleSessionChange) => void>();

/** Thrown when a Google API call is attempted with an expired / revoked access token. */
export class GoogleSessionExpiredError extends Error {
  constructor() {
    super('Your Google sign-in expired — sign in with Google again to resume live sync.');
    this.name = 'GoogleSessionExpiredError';
  }
}

/** Subscribe to sign-in / sign-out / expiry transitions (e.g. to prompt re-auth). Returns an unsubscribe fn. */
export function onGoogleSessionChange(listener: (change: GoogleSessionChange) => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

function setSession(next: GoogleSessionToken | null, change: GoogleSessionChange): void {
  if (expiryTimer !== null) {
    clearTimeout(expiryTimer);
    expiryTimer = null;
  }
  const hadSession = activeSession !== null;
  activeSession = next;
  if (next) {
    // Proactively expire so the UI flips to "Sign in" instead of holding a dead Bearer token
    const msLeft = Math.min(next.expiresAtMs - Date.now(), 2_147_000_000);
    expiryTimer = setTimeout(() => {
      if (activeSession === next) setSession(null, 'expired');
    }, Math.max(0, msLeft));
  }
  if (next || hadSession) {
    for (const listener of sessionListeners) listener(change);
  }
}

export function isGoogleSessionExpired(session: GoogleSessionToken, nowMs: number = Date.now()): boolean {
  return !Number.isFinite(session.expiresAtMs) || nowMs >= session.expiresAtMs;
}

/** Test-only hook to install an in-memory session without the Google Identity Services popup. */
export function __setGoogleSessionForTests(session: GoogleSessionToken | null): void {
  setSession(session, session ? 'signed_in' : 'signed_out');
}

/**
 * Authenticated Google API fetch. Refuses to send a token known to be expired, and treats a
 * 401 response as expiry: the in-memory session is cleared and `GoogleSessionExpiredError` thrown,
 * so callers surface "sign in again" instead of failing silently with a stale Bearer token.
 */
export async function googleApiFetch(
  url: string,
  accessToken: string,
  init: RequestInit = {}
): Promise<Response> {
  const ownsActiveSession = activeSession?.accessToken === accessToken;
  if (ownsActiveSession && activeSession && isGoogleSessionExpired(activeSession)) {
    setSession(null, 'expired');
    throw new GoogleSessionExpiredError();
  }
  const resp = await fetch(url, {
    ...init,
    headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${accessToken}` },
  });
  if (resp.status === 401) {
    if (activeSession?.accessToken === accessToken) setSession(null, 'expired');
    throw new GoogleSessionExpiredError();
  }
  return resp;
}

function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Google Identity Services requires a browser environment.'));
  }
  const w = window as GisWindow;
  if (w.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (gisScriptPromise) return gisScriptPromise;

  gisScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisScriptPromise = null;
      reject(new Error('Failed to load Google Identity Services script.'));
    };
    document.head.appendChild(script);
  });

  return gisScriptPromise;
}

export function getActiveGoogleSession(nowMs: number = Date.now()): GoogleSessionToken | null {
  if (!activeSession) return null;
  if (isGoogleSessionExpired(activeSession, nowMs)) {
    setSession(null, 'expired');
    return null;
  }
  return activeSession;
}

export function disconnectGoogleSession(): void {
  const token = activeSession?.accessToken;
  setSession(null, 'signed_out');
  if (token && typeof window !== 'undefined') {
    const w = window as GisWindow;
    w.google?.accounts?.oauth2?.revoke?.(token);
  }
}

export async function signInWithGoogleOAuth(options: {
  oauthClientId: string;
  includeDrive: boolean;
  includeCloudMonitoring: boolean;
  includeCloudSync?: boolean;
}): Promise<GoogleSessionToken> {
  const resolved = resolveOAuthClientForScopes({
    userClientId: options.oauthClientId,
    includeDrive: options.includeDrive,
    includeCloudMonitoring: options.includeCloudMonitoring,
  });
  const trimmed = resolved.clientId;
  if (!trimmed) {
    if (options.includeDrive || options.includeCloudMonitoring) {
      throw new Error(
        'Live Drive Storage GB and Cloud Monitoring require your own Google Cloud OAuth 2.0 Web Client ID (or uncheck them for 1-Tap Cloud Sync).'
      );
    }
    throw new Error('Enter your Google Cloud OAuth 2.0 Web Client ID first.');
  }

  const includeCloudSync = options.includeCloudSync ?? true;
  const scopes: string[] = [GOOGLE_SCOPES.userEmail];
  if (includeCloudSync) scopes.push(GOOGLE_SCOPES.driveAppData);
  if (options.includeDrive) scopes.push(GOOGLE_SCOPES.driveReadOnly);
  if (options.includeCloudMonitoring) {
    scopes.push(GOOGLE_SCOPES.monitoringRead, GOOGLE_SCOPES.projectsReadOnly);
  }

  if (scopes.length === 1) {
    throw new Error('Select at least one Google API scope (Cloud Sync, Drive Storage, or Cloud Monitoring).');
  }

  await loadGoogleIdentityScript();
  const w = window as GisWindow;
  const oauth2 = w.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google Identity Services did not initialize properly.');
  }

  const tokenResp = await new Promise<{
    accessToken: string;
    expiresIn: number;
    grantedScopes: string[];
  }>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: trimmed,
      scope: scopes.join(' '),
      callback: (resp) => {
        if (resp.error) {
          reject(new Error(resp.error_description || resp.error));
        } else if (resp.access_token) {
          resolve({
            accessToken: resp.access_token,
            expiresIn: resp.expires_in ?? 3500,
            grantedScopes: (resp.scope ?? scopes.join(' ')).split(/\s+/).filter(Boolean),
          });
        } else {
          reject(new Error('No access token returned by Google.'));
        }
      },
    });
    client.requestAccessToken({ prompt: 'consent' });
  });

  // Fetch basic email for confirmation display
  let email: string | null = null;
  try {
    const uResp = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenResp.accessToken}` },
    });
    if (uResp.ok) {
      const uData = (await uResp.json()) as { email?: string };
      email = uData.email ?? null;
    }
  } catch {
    // Non-fatal
  }

  const session: GoogleSessionToken = {
    accessToken: tokenResp.accessToken,
    scopes: tokenResp.grantedScopes,
    // Expire early (60s, or 20% for very short-lived tokens) so requests never race the real expiry
    expiresAtMs:
      Date.now() +
      (tokenResp.expiresIn > 300 ? tokenResp.expiresIn - 60 : tokenResp.expiresIn * 0.8) * 1000,
    email,
  };
  setSession(session, 'signed_in');
  return session;
}

export async function fetchDriveStorageQuotaWithToken(
  accessToken: string
): Promise<ParsedDriveQuota> {
  const response = await googleApiFetch(
    'https://www.googleapis.com/drive/v3/about?fields=storageQuota,user(emailAddress,displayName)',
    accessToken
  );
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Google Drive API error (${response.status}): ${body.slice(0, 180)}`);
  }
  return parseDriveQuotaJson(await response.text());
}

export async function fetchAccessibleGcpProjects(
  accessToken: string
): Promise<AccessibleGcpProject[]> {
  const url =
    'https://cloudresourcemanager.googleapis.com/v1/projects?filter=lifecycleState:ACTIVE&pageSize=50';
  const response = await googleApiFetch(url, accessToken);
  if (!response.ok) {
    // Cloud Resource Manager API might not be enabled — user can still enter Project ID manually
    return [];
  }
  const data = (await response.json()) as {
    projects?: Array<{ projectId?: string; name?: string }>;
  };
  return (data.projects ?? [])
    .filter((p): p is { projectId: string; name?: string } => Boolean(p.projectId))
    .map((p) => ({ projectId: p.projectId, name: p.name || p.projectId }));
}

async function queryMonitoringTimeSeries(
  accessToken: string,
  projectId: string,
  filter: string,
  startIso: string,
  endIso: string
) {
  const params = new URLSearchParams({
    filter,
    'interval.startTime': startIso,
    'interval.endTime': endIso,
    'aggregation.alignmentPeriod': '3600s',
    'aggregation.perSeriesAligner': 'ALIGN_SUM',
    pageSize: '200',
  });
  const url = `https://monitoring.googleapis.com/v3/projects/${encodeURIComponent(
    projectId
  )}/timeSeries?${params.toString()}`;
  const resp = await googleApiFetch(url, accessToken);
  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Cloud Monitoring API error (${resp.status}): ${body.slice(0, 220)}`);
  }
  const data = (await resp.json()) as { timeSeries?: unknown[] };
  return data.timeSeries ?? [];
}

/**
 * Fetches live 7-day & 24-hour Gemini API (`generativelanguage.googleapis.com`)
 * and Vertex AI (`aiplatform.googleapis.com`) usage & quota metrics via official Cloud Monitoring v3 API.
 */
export async function fetchLiveCloudMonitoringUsage(
  accessToken: string,
  projectId: string
): Promise<LiveCloudMonitoringSnapshot> {
  const cleanProject = projectId.trim();
  if (!cleanProject) {
    throw new Error('Enter or select a Google Cloud Project ID first.');
  }

  const now = new Date();
  const endIso = now.toISOString();
  const startIso = new Date(now.getTime() - 7 * 24 * 3600 * 1000).toISOString();

  const [geminiReqs, vertexReqs, geminiQuotas] = await Promise.all([
    queryMonitoringTimeSeries(
      accessToken,
      cleanProject,
      'metric.type="serviceruntime.googleapis.com/api/request_count" AND resource.labels.service="generativelanguage.googleapis.com"',
      startIso,
      endIso
    ),
    queryMonitoringTimeSeries(
      accessToken,
      cleanProject,
      'metric.type="serviceruntime.googleapis.com/api/request_count" AND resource.labels.service="aiplatform.googleapis.com"',
      startIso,
      endIso
    ).catch(() => []),
    queryMonitoringTimeSeries(
      accessToken,
      cleanProject,
      'metric.type="serviceruntime.googleapis.com/quota/rate/net_usage" AND resource.type="consumer_quota" AND resource.labels.service="generativelanguage.googleapis.com"',
      startIso,
      endIso
    ).catch(() => []),
  ]);

  return parseCloudMonitoringSeries({
    projectId: cleanProject,
    requestSeries: [...(geminiReqs as never[]), ...(vertexReqs as never[])],
    quotaSeries: geminiQuotas as never[],
    now,
    source: 'oauth_live',
  });
}

/**
 * Strips any browser-saved API keys or sensitive fields before syncing dashboard state
 * to the user's private Google Drive `appDataFolder`.
 */
export function sanitizeStateForCloudSync(state: DashboardState): DashboardState {
  return {
    ...state,
    onboarded: true,
    advisorConfig: {
      ...state.advisorConfig,
      rememberApiKeyLocally: false,
      savedApiKey: '',
    },
    usageLogs: (state.usageLogs ?? []).slice(0, 30),
    savedOptimizationReports: (state.savedOptimizationReports ?? []).slice(0, 4),
    usageHistory: (state.usageHistory ?? []).slice(-120),
    // Explicitly strip local-machine project signals & private outcome ledgers from Drive sync
    localProjectSignals: [],
    promptOutcomes: [],
    playbookSnapshots: [],
    stateUpdatedAt: state.stateUpdatedAt || new Date().toISOString(),
  };
}

async function findCloudSyncFile(
  accessToken: string
): Promise<{ id: string; modifiedTime?: string } | null> {
  const params = new URLSearchParams({
    spaces: 'appDataFolder',
    q: `name='${CLOUD_SYNC_FILENAME}' and trashed=false`,
    fields: 'files(id,modifiedTime)',
    pageSize: '1',
  });
  const resp = await googleApiFetch(
    `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
    accessToken
  );
  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Drive AppData lookup failed (${resp.status}): ${body.slice(0, 180)}`);
  }
  const data = (await resp.json()) as { files?: Array<{ id?: string; modifiedTime?: string }> };
  const first = data.files?.[0];
  if (!first?.id) return null;
  return { id: first.id, modifiedTime: first.modifiedTime };
}

export async function loadCloudStateFromDriveAppData(
  accessToken: string
): Promise<{ state: Partial<DashboardState>; modifiedTime: string } | null> {
  const file = await findCloudSyncFile(accessToken);
  if (!file) return null;

  const resp = await googleApiFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`,
    accessToken
  );
  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Failed to download cloud state (${resp.status}): ${body.slice(0, 180)}`);
  }
  const state = (await resp.json()) as Partial<DashboardState>;
  return {
    state,
    modifiedTime: file.modifiedTime || state.stateUpdatedAt || new Date().toISOString(),
  };
}

export async function saveCloudStateToDriveAppData(
  accessToken: string,
  state: DashboardState
): Promise<{ fileId: string; syncedAt: string }> {
  const nowIso = new Date().toISOString();
  const payload = JSON.stringify({
    ...sanitizeStateForCloudSync(state),
    stateUpdatedAt: nowIso,
  });

  const existing = await findCloudSyncFile(accessToken);
  if (existing) {
    const resp = await googleApiFetch(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existing.id)}?uploadType=media`,
      accessToken,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: payload,
      }
    );
    if (!resp.ok) {
      const body = await resp.text();
      throw new Error(`Failed to update Drive cloud sync (${resp.status}): ${body.slice(0, 180)}`);
    }
    return { fileId: existing.id, syncedAt: nowIso };
  }

  const boundary = `pooldeck_sync_${Date.now()}`;
  const metadata = JSON.stringify({
    name: CLOUD_SYNC_FILENAME,
    parents: ['appDataFolder'],
    mimeType: 'application/json',
  });
  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${payload}\r\n` +
    `--${boundary}--`;

  const resp = await googleApiFetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime',
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body: multipartBody,
    }
  );
  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Failed to create Drive cloud sync file (${resp.status}): ${body.slice(0, 180)}`);
  }
  const created = (await resp.json()) as { id?: string };
  return { fileId: created.id || 'created', syncedAt: nowIso };
}

/**
 * Smart two-way sync between local PoolDeck state and private Google Drive `appDataFolder`.
 * Pulls if cloud is newer (or local is still demo/unmodified); otherwise pushes local up to cloud.
 */
export async function syncStateWithDriveAppData(
  accessToken: string,
  localState: DashboardState,
  mode: 'smart' | 'push' | 'pull' = 'smart'
): Promise<{
  direction: 'pulled' | 'pushed' | 'empty';
  cloudState?: Partial<DashboardState>;
  syncedAt: string;
}> {
  if (mode === 'push') {
    const saved = await saveCloudStateToDriveAppData(accessToken, localState);
    return { direction: 'pushed', syncedAt: saved.syncedAt };
  }

  const remote = await loadCloudStateFromDriveAppData(accessToken);
  if (mode === 'pull') {
    if (!remote) {
      return { direction: 'empty', syncedAt: new Date().toISOString() };
    }
    return { direction: 'pulled', cloudState: remote.state, syncedAt: remote.modifiedTime };
  }

  // Smart merge decision
  if (!remote) {
    const saved = await saveCloudStateToDriveAppData(accessToken, localState);
    return { direction: 'pushed', syncedAt: saved.syncedAt };
  }

  const remoteMs = Date.parse(remote.state.stateUpdatedAt || remote.modifiedTime) || 0;
  const localMs = Date.parse(localState.stateUpdatedAt || '') || 0;
  const localIsDemoOrEmpty = Boolean(localState.isDemoData) || !localState.onboarded;
  const remoteIsReal = !remote.state.isDemoData;

  if ((localIsDemoOrEmpty && remoteIsReal) || remoteMs > localMs + 2000) {
    return {
      direction: 'pulled',
      cloudState: remote.state,
      syncedAt: remote.modifiedTime,
    };
  }

  const saved = await saveCloudStateToDriveAppData(accessToken, localState);
  return { direction: 'pushed', syncedAt: saved.syncedAt };
}
