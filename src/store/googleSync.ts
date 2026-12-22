import { GOOGLE_SCOPES, coversScopes, getActiveGoogleSession, type GoogleSessionToken } from '../utils/googleSession';
import { formatGb } from '../utils/resetTimers';
import { useDashboardStore } from './useDashboardStore';

// Most visits never sign in, so the code that talks to Google loads when it is needed.
const loadGoogle = () => import('../utils/googleOAuth');

/** Takes in how much Google storage is used, and says it in a few words. */
export async function syncStorage({ accessToken, email }: GoogleSessionToken): Promise<string> {
  const { fetchDriveStorageQuotaWithToken } = await loadGoogle();
  const quota = await fetchDriveStorageQuotaWithToken(accessToken);
  useDashboardStore.getState().applyDriveQuotaSync({ ...quota, email: email ?? quota.email });
  return `Drive ${formatGb(quota.usedGb)}`;
}

/** Takes in how much the Cloud project used the Gemini API, and says it in a few words. */
export async function syncCloudUsage({ accessToken }: GoogleSessionToken, projectId: string): Promise<string> {
  const { fetchLiveCloudMonitoringUsage } = await loadGoogle();
  const usage = await fetchLiveCloudMonitoringUsage(accessToken, projectId);
  useDashboardStore.getState().applyCloudMonitoringSnapshot(usage);
  return `API ${usage.geminiApiRequests24h} reqs (24h)`;
}

/** Takes in every number the user's sign-in covers. */
export async function syncGoogleNumbers(): Promise<{ synced: string[]; problems: string[] }> {
  const session = getActiveGoogleSession();
  const projectId = useDashboardStore.getState().googleLiveSync.gcpProjectId.trim();
  const results = await Promise.allSettled([
    ...(coversScopes(session, [GOOGLE_SCOPES.driveReadonly]) ? [syncStorage(session)] : []),
    ...(projectId && coversScopes(session, [GOOGLE_SCOPES.monitoringReadonly]) ? [syncCloudUsage(session, projectId)] : []),
  ]);
  return {
    synced: results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])),
    problems: results.flatMap((r) => (r.status === 'rejected' ? [r.reason instanceof Error ? r.reason.message : String(r.reason)] : [])),
  };
}
