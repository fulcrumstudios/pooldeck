import type { DashboardState, LiveCloudMonitoringSnapshot } from '../types/dashboard';
import { hasOwnData, mergeCloudState } from '../store/normalizeState';
import { parseDriveQuotaJson, withoutApiKey, type ParsedDriveQuota } from './importers';

const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
/** Client ID for one-tap cloud sync, set when the site is built. Builds set up before v4.1 use the second name. */
export const PUBLIC_CLOUD_SYNC_CLIENT_ID = (env?.VITE_GOOGLE_PUBLIC_CLIENT_ID || env?.VITE_PUBLIC_OAUTH_CLIENT_ID || '').trim();

export const GOOGLE_SCOPES = {
  driveAppData: 'https://www.googleapis.com/auth/drive.appdata',
  driveReadonly: 'https://www.googleapis.com/auth/drive.metadata.readonly',
  monitoringReadonly: 'https://www.googleapis.com/auth/monitoring.read',
  cloudProjectsReadonly: 'https://www.googleapis.com/auth/cloudplatformprojects.readonly',
  email: 'https://www.googleapis.com/auth/userinfo.email',
} as const;

export interface GoogleSessionToken {
  accessToken: string;
  scopes: string[];
  expiresAtMs: number;
  email: string | null;
}

export class GoogleSessionExpiredError extends Error {
  constructor(message = 'Your Google session expired — please sign in with Google again.') {
    super(message);
    this.name = 'GoogleSessionExpiredError';
  }
}

type SessionEvent = 'signed_in' | 'signed_out' | 'expired';
let activeSession: GoogleSessionToken | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(ev: SessionEvent) => void>();

const emit = (ev: SessionEvent) => { for (const fn of listeners) fn(ev); };
const clearExpiryTimer = () => { if (expiryTimer !== null) { clearTimeout(expiryTimer); expiryTimer = null; } };

export const isGoogleSessionExpired = (s: GoogleSessionToken, nowMs: number = Date.now()): boolean => s.expiresAtMs <= nowMs;

function setSessionInternal(next: GoogleSessionToken | null, reason: SessionEvent) {
  clearExpiryTimer();
  activeSession = next;
  if (next) {
    const msLeft = next.expiresAtMs - Date.now();
    if (msLeft <= 0) { activeSession = null; emit('expired'); return; }
    expiryTimer = setTimeout(() => { activeSession = null; expiryTimer = null; emit('expired'); }, msLeft);
  }
  emit(reason);
}

export function __setGoogleSessionForTests(session: GoogleSessionToken | null): void {
  setSessionInternal(session, session ? 'signed_in' : 'signed_out');
}

export function onGoogleSessionChange(listener: (ev: SessionEvent) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getActiveGoogleSession(nowMs: number = Date.now()): GoogleSessionToken | null {
  if (!activeSession) return null;
  if (isGoogleSessionExpired(activeSession, nowMs)) {
    setSessionInternal(null, 'expired');
    return null;
  }
  return activeSession;
}

export function signOutGoogleSession(): void {
  setSessionInternal(null, 'signed_out');
}

export const hasPublicCloudSyncOAuth = (override = PUBLIC_CLOUD_SYNC_CLIENT_ID): boolean =>
  Boolean(override && override.endsWith('.apps.googleusercontent.com'));

export function resolveOAuthClientForScopes(options: {
  userClientId?: string;
  includeDrive: boolean;
  includeCloudMonitoring: boolean;
  publicClientIdOverride?: string;
}): { mode: 'public_cloud_sync' | 'custom_byo' | 'missing'; clientId: string; requiresCustomClientId: boolean } {
  const custom = (options.userClientId ?? '').trim();
  const needsSensitive = options.includeDrive || options.includeCloudMonitoring;
  if (custom) return { mode: 'custom_byo', clientId: custom, requiresCustomClientId: false };
  if (needsSensitive) return { mode: 'missing', clientId: '', requiresCustomClientId: true };
  const pub = options.publicClientIdOverride ?? PUBLIC_CLOUD_SYNC_CLIENT_ID;
  return hasPublicCloudSyncOAuth(pub)
    ? { mode: 'public_cloud_sync', clientId: pub, requiresCustomClientId: false }
    : { mode: 'missing', clientId: '', requiresCustomClientId: true };
}

/** What may leave this browser: no keys, and nothing that was read from the user's own projects. */
export function sanitizeStateForCloudSync(state: DashboardState): DashboardState {
  return { ...withoutApiKey(state), localProjectSignals: [], localProjectsLastSyncedAt: null, promptOutcomes: [], playbookSnapshots: [] };
}

const REQUEST_TIMEOUT_MS = 20_000;

export async function googleApiFetch(url: string, accessToken: string, init?: RequestInit): Promise<Response> {
  if (activeSession && activeSession.accessToken === accessToken && isGoogleSessionExpired(activeSession)) {
    setSessionInternal(null, 'expired');
    throw new GoogleSessionExpiredError();
  }
  const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(REQUEST_TIMEOUT_MS) : undefined;
  const resp = await fetch(url, { signal, ...init, headers: { ...(init?.headers || {}), Authorization: `Bearer ${accessToken}` } });
  if (resp.status === 401) {
    setSessionInternal(null, 'expired');
    throw new GoogleSessionExpiredError();
  }
  return resp;
}

/** Runs a Google API request. A refusal becomes an error that says what failed and why, in Google's words. */
async function requestGoogle(what: string, url: string, accessToken: string, init?: RequestInit): Promise<Response> {
  const resp = await googleApiFetch(url, accessToken, init);
  if (resp.ok) return resp;
  const body = (await resp.json().catch(() => null)) as { error?: { message?: string } } | null;
  const reason = body?.error?.message?.slice(0, 180);
  throw new Error(`${what} failed (${resp.status})${reason ? `: ${reason}` : '.'}`);
}

declare global {
  interface Window {
    google?: { accounts?: { oauth2?: { initTokenClient: (cfg: Record<string, unknown>) => { requestAccessToken: (opts?: Record<string, unknown>) => void } } } };
  }
}

async function ensureGisScript(): Promise<void> {
  if (window.google?.accounts?.oauth2) return;
  await new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Failed to load Google Identity Services script.'));
    document.head.appendChild(s);
  });
}

export async function requestGoogleOAuthSession(clientId: string, scopes: string[]): Promise<GoogleSessionToken> {
  await ensureGisScript();
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) throw new Error('Google sign-in did not load. A content blocker may be stopping it.');
  const token = await new Promise<GoogleSessionToken>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: scopes.join(' '),
      callback: (resp: { access_token?: string; expires_in?: number; error?: string; error_description?: string; scope?: string }) => {
        if (resp.error || !resp.access_token) return reject(new Error(resp.error_description || resp.error || 'Google sign-in cancelled.'));
        // Ends a minute early, so no request leaves with a token that runs out on the way.
        const lifetimeSec = Math.max(60, Number(resp.expires_in ?? 3600) - 60);
        resolve({ accessToken: resp.access_token, scopes: (resp.scope ?? scopes.join(' ')).split(' '), expiresAtMs: Date.now() + lifetimeSec * 1000, email: null });
      },
      // Google calls this one instead when its window is blocked or closed.
      error_callback: (err: { type?: string }) =>
        reject(new Error(err.type === 'popup_failed_to_open' ? 'Your browser blocked the Google sign-in window. Allow pop-ups for PoolDeck and try again.' : 'Google sign-in cancelled.')),
    });
    client.requestAccessToken({ prompt: '' });
  });
  try {
    const r = await googleApiFetch('https://www.googleapis.com/oauth2/v3/userinfo', token.accessToken);
    if (r.ok) token.email = ((await r.json()) as { email?: string }).email ?? null;
  } catch { /* optional */ }
  setSessionInternal(token, 'signed_in');
  return token;
}

export async function fetchDriveStorageQuotaWithToken(accessToken: string): Promise<ParsedDriveQuota> {
  const resp = await requestGoogle('Reading your storage quota', 'https://www.googleapis.com/drive/v3/about?fields=storageQuota,user(emailAddress)', accessToken);
  return parseDriveQuotaJson(await resp.text());
}

interface RequestCountSeries {
  resource?: { labels?: { service?: string } };
  points?: Array<{ interval?: { endTime?: string }; value?: { int64Value?: string; doubleValue?: number } }>;
}

export async function fetchLiveCloudMonitoringUsage(accessToken: string, projectId: string): Promise<LiveCloudMonitoringSnapshot> {
  const now = new Date();
  const dayMs = 86400_000;
  const query = new URLSearchParams({
    filter: 'metric.type="serviceruntime.googleapis.com/api/request_count"',
    'interval.startTime': new Date(now.getTime() - 7 * dayMs).toISOString(),
    'interval.endTime': now.toISOString(),
    'aggregation.alignmentPeriod': '3600s',
    'aggregation.perSeriesAligner': 'ALIGN_SUM',
    'aggregation.crossSeriesReducer': 'REDUCE_SUM',
    'aggregation.groupByFields': 'resource.labels.service',
  });
  const url = `https://monitoring.googleapis.com/v3/projects/${encodeURIComponent(projectId)}/timeSeries?${query}`;
  const resp = await requestGoogle('Reading Cloud Monitoring (check the project ID)', url, accessToken);
  const { timeSeries = [] } = (await resp.json()) as { timeSeries?: RequestCountSeries[] };

  const gemini = { day: 0, week: 0 };
  const vertex = { day: 0, week: 0 };
  for (const { resource, points = [] } of timeSeries) {
    const service = resource?.labels?.service ?? '';
    const total = service.includes('generativelanguage') ? gemini : service.includes('aiplatform') ? vertex : null;
    if (!total) continue;
    for (const { interval, value } of points) {
      const requests = Number(value?.int64Value ?? value?.doubleValue ?? 0) || 0;
      total.week += requests;
      // Hours without requests have no point at all, so even the newest point can be days old.
      if (Date.parse(interval?.endTime ?? '') > now.getTime() - dayMs) total.day += requests;
    }
  }
  return {
    projectId,
    fetchedAt: now.toISOString(),
    geminiApiRequests24h: gemini.day,
    geminiApiRequests7d: gemini.week,
    vertexApiRequests24h: vertex.day,
    vertexApiRequests7d: vertex.week,
    quotaMetrics: [],
  };
}

const CLOUD_FILE_NAME = 'pooldeck-state.json';
const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';

async function findCloudFile(accessToken: string): Promise<string | undefined> {
  const query = new URLSearchParams({
    spaces: 'appDataFolder',
    q: `name='${CLOUD_FILE_NAME}' and trashed=false`,
    fields: 'files(id)',
    orderBy: 'modifiedTime desc',
    pageSize: '1',
  });
  const resp = await requestGoogle('Looking for your cloud copy', `${DRIVE_FILES_URL}?${query}`, accessToken);
  return ((await resp.json()) as { files?: Array<{ id: string }> }).files?.[0]?.id;
}

async function uploadCloudState(accessToken: string, fileId: string | undefined, state: DashboardState): Promise<void> {
  const payload = JSON.stringify(sanitizeStateForCloudSync(state));
  const json = 'Content-Type: application/json';
  if (fileId) {
    const url = `${DRIVE_UPLOAD_URL}/${encodeURIComponent(fileId)}?uploadType=media`;
    await requestGoogle('Updating your cloud copy', url, accessToken, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: payload });
    return;
  }
  const boundary = 'pooldeck_sync_boundary';
  const metadata = JSON.stringify({ name: CLOUD_FILE_NAME, parents: ['appDataFolder'] });
  await requestGoogle('Creating your cloud copy', `${DRIVE_UPLOAD_URL}?uploadType=multipart`, accessToken, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: [`--${boundary}`, json, '', metadata, `--${boundary}`, json, '', payload, `--${boundary}--`].join('\r\n'),
  });
}

export interface CloudSyncResult {
  /** `empty` when neither side has anything to sync yet. */
  direction: 'pulled' | 'pushed' | 'empty';
  /** The cloud copy as it was found. The store merges it into whatever this browser's state is by then. */
  cloudState: unknown;
  syncedAt: string;
}

/** Syncs this browser with the user's private copy on Drive. Any failed request stops it before anything is written. */
export async function syncStateWithDriveAppData(accessToken: string, localState: DashboardState): Promise<CloudSyncResult> {
  const fileId = await findCloudFile(accessToken);
  const file = fileId && (await requestGoogle('Reading your cloud copy', `${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}?alt=media`, accessToken));
  const cloudState: unknown = file ? await file.json().catch(() => null) : null;

  const syncedAt = new Date().toISOString();
  const merged = mergeCloudState(localState, cloudState, syncedAt);
  // A browser without data of its own only takes. It has nothing to add to the cloud copy.
  const hasNews = hasOwnData(localState);
  if (hasNews) await uploadCloudState(accessToken, fileId, merged.state);
  return { direction: merged.pulled ? 'pulled' : hasNews ? 'pushed' : 'empty', cloudState, syncedAt };
}
