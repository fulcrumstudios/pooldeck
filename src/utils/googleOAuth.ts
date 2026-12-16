import type { DashboardState, LiveCloudMonitoringSnapshot } from '../types/dashboard';
import type { ParsedDriveQuota } from './importers';

export const PUBLIC_CLOUD_SYNC_CLIENT_ID = ((import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_GOOGLE_PUBLIC_CLIENT_ID ?? '').trim();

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

export function sanitizeStateForCloudSync(state: DashboardState): DashboardState {
  return { ...state, advisorConfig: { ...state.advisorConfig, rememberApiKeyLocally: false, savedApiKey: '' } };
}

export async function googleApiFetch(url: string, accessToken: string, init?: RequestInit): Promise<Response> {
  if (activeSession && activeSession.accessToken === accessToken && isGoogleSessionExpired(activeSession)) {
    setSessionInternal(null, 'expired');
    throw new GoogleSessionExpiredError();
  }
  const resp = await fetch(url, { ...init, headers: { ...(init?.headers || {}), Authorization: `Bearer ${accessToken}` } });
  if (resp.status === 401) {
    setSessionInternal(null, 'expired');
    throw new GoogleSessionExpiredError();
  }
  return resp;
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
  const token = await new Promise<GoogleSessionToken>((resolve, reject) => {
    const client = window.google!.accounts!.oauth2!.initTokenClient({
      client_id: clientId,
      scope: scopes.join(' '),
      callback: (resp: { access_token?: string; expires_in?: number; error?: string; scope?: string }) => {
        if (resp.error || !resp.access_token) return reject(new Error(resp.error || 'Google sign-in cancelled.'));
        resolve({ accessToken: resp.access_token, scopes: (resp.scope ?? scopes.join(' ')).split(' '), expiresAtMs: Date.now() + Math.max(60, Number(resp.expires_in ?? 3500)) * 1000, email: null });
      },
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
  const r = await googleApiFetch('https://www.googleapis.com/drive/v3/about?fields=storageQuota', accessToken);
  if (!r.ok) throw new Error(`Google Drive API error (${r.status}).`);
  const sq = ((await r.json()) as { storageQuota?: Record<string, string> }).storageQuota ?? {};
  const toGb = (v?: string) => Math.round((Number(v || 0) / (1024 ** 3)) * 100) / 100;
  const usedGb = toGb(sq.usage), driveGb = toGb(sq.usageInDrive);
  return { usedGb, limitGb: toGb(sq.limit), driveGb, trashGb: toGb(sq.usageInDriveTrash), otherGb: Math.max(0, Math.round((usedGb - driveGb) * 100) / 100), email: null };
}

export async function fetchLiveCloudMonitoringUsage(accessToken: string, projectId: string): Promise<LiveCloudMonitoringSnapshot> {
  const now = new Date();
  const start = new Date(now.getTime() - 7 * 86400_000).toISOString();
  const filter = encodeURIComponent('metric.type="serviceruntime.googleapis.com/api/request_count"');
  const url = `https://monitoring.googleapis.com/v3/projects/${encodeURIComponent(projectId)}/timeSeries?filter=${filter}&interval.startTime=${encodeURIComponent(start)}&interval.endTime=${encodeURIComponent(now.toISOString())}&aggregation.alignmentPeriod=86400s&aggregation.perSeriesAligner=ALIGN_SUM`;
  const r = await googleApiFetch(url, accessToken);
  if (!r.ok) throw new Error(`Cloud Monitoring error (${r.status}). Verify project ID and scope.`);
  const data = (await r.json()) as { timeSeries?: Array<{ resource?: { labels?: { service?: string } }; points?: Array<{ value?: { int64Value?: string; doubleValue?: number } }> }> };
  let gem24 = 0, gem7d = 0, v24 = 0, v7d = 0;
  for (const ts of data.timeSeries ?? []) {
    const svc = ts.resource?.labels?.service ?? '';
    const pts = ts.points ?? [];
    const sum = pts.reduce((a, p) => a + Number(p.value?.int64Value ?? p.value?.doubleValue ?? 0), 0);
    const last = Number(pts[0]?.value?.int64Value ?? pts[0]?.value?.doubleValue ?? 0);
    if (svc.includes('generativelanguage')) { gem7d += sum; gem24 += last; }
    else if (svc.includes('aiplatform')) { v7d += sum; v24 += last; }
  }
  return { projectId, fetchedAt: now.toISOString(), geminiApiRequests24h: gem24, geminiApiRequests7d: gem7d, vertexApiRequests24h: v24, vertexApiRequests7d: v7d, quotaMetrics: [] };
}

export async function syncStateWithDriveAppData(accessToken: string, localState: DashboardState): Promise<{ mergedState: DashboardState; direction: 'pushed' | 'pulled'; syncedAt: string }> {
  const listResp = await googleApiFetch('https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=name=%27pooldeck-state.json%27&fields=files(id,modifiedTime)', accessToken);
  const existingId = (((await listResp.json()) as { files?: Array<{ id: string }> }).files ?? [])[0]?.id ?? null;
  const syncedAt = new Date().toISOString();

  if (existingId) {
    const getResp = await googleApiFetch(`https://www.googleapis.com/drive/v3/files/${existingId}?alt=media`, accessToken);
    if (getResp.ok) {
      const remote = (await getResp.json()) as Partial<DashboardState>;
      if (Date.parse(remote.stateUpdatedAt || '') > Date.parse(localState.stateUpdatedAt || '')) {
        return { mergedState: { ...localState, ...remote } as DashboardState, direction: 'pulled', syncedAt };
      }
    }
  }

  const payload = JSON.stringify(sanitizeStateForCloudSync(localState));
  if (existingId) {
    await googleApiFetch(`https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=media`, accessToken, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: payload });
  } else {
    const boundary = 'pooldeck_sync_boundary';
    const multipart = `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify({ name: 'pooldeck-state.json', parents: ['appDataFolder'] })}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${payload}\r\n--${boundary}--`;
    await googleApiFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', accessToken, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body: multipart });
  }
  return { mergedState: localState, direction: 'pushed', syncedAt };
}
