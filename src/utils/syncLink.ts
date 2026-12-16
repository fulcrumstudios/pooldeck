import type { DashboardState } from '../types/dashboard';
import { sanitizeStateForCloudSync } from './googleOAuth';

const toBase64Url = (bytes: Uint8Array): string => {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const fromBase64Url = (str: string): Uint8Array => {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export function buildOAuthPhoneSetupUrl(baseUrl: string, oauthClientId: string, gcpProjectId = ''): string {
  const cleanBase = baseUrl.split('#')[0];
  const params = new URLSearchParams();
  if (oauthClientId.trim()) params.set('oauth_client_id', oauthClientId.trim());
  if (gcpProjectId.trim()) params.set('gcp_project_id', gcpProjectId.trim());
  params.set('open_sync', '1');
  return `${cleanBase}#${params.toString()}`;
}

export async function buildZeroLoginSnapshotUrl(baseUrl: string, state: DashboardState): Promise<string> {
  const cleanBase = baseUrl.split('#')[0];
  const safe = sanitizeStateForCloudSync(state);
  const compact = {
    v: 2,
    selectedTier: safe.selectedTier,
    billingDayOfMonth: safe.billingDayOfMonth,
    billingCycle: safe.billingCycle,
    familySharingEnabled: safe.familySharingEnabled,
    familyMemberCount: safe.familyMemberCount,
    pools: safe.pools,
    creditTranches: safe.creditTranches,
    perks: safe.perks,
    googleLiveSync: { oauthClientId: safe.googleLiveSync.oauthClientId, gcpProjectId: safe.googleLiveSync.gcpProjectId },
  };
  const encoded = toBase64Url(new TextEncoder().encode(JSON.stringify(compact)));
  return `${cleanBase}#snapshot=${encoded}`;
}

export async function decodeSnapshotFromHashValue(rawValue: string): Promise<DashboardState> {
  const clean = decodeURIComponent(rawValue.trim());
  const parsed = JSON.parse(new TextDecoder().decode(fromBase64Url(clean))) as Partial<DashboardState>;
  return {
    ...parsed,
    advisorConfig: { engine: 'gemini_api', model: 'gemini-4-hydrogen', agyModel: 'gemini-4-hydrogen-medium', rememberApiKeyLocally: false, savedApiKey: '' },
  } as DashboardState;
}

export function mergeSnapshotIntoLocalState(local: DashboardState, snapshot: DashboardState): DashboardState {
  return {
    ...local,
    isDemoData: false,
    onboarded: true,
    selectedTier: snapshot.selectedTier ?? local.selectedTier,
    billingDayOfMonth: snapshot.billingDayOfMonth ?? local.billingDayOfMonth,
    billingCycle: snapshot.billingCycle ?? local.billingCycle,
    familySharingEnabled: snapshot.familySharingEnabled ?? local.familySharingEnabled,
    familyMemberCount: snapshot.familyMemberCount ?? local.familyMemberCount,
    pools: { ...local.pools, ...(snapshot.pools ?? {}) },
    creditTranches: snapshot.creditTranches ?? local.creditTranches,
    perks: snapshot.perks ?? local.perks,
    googleLiveSync: {
      ...local.googleLiveSync,
      oauthClientId: local.googleLiveSync.oauthClientId || snapshot.googleLiveSync?.oauthClientId || '',
      gcpProjectId: local.googleLiveSync.gcpProjectId || snapshot.googleLiveSync?.gcpProjectId || '',
    },
    advisorConfig: local.advisorConfig,
    agySyncConfig: local.agySyncConfig,
    theme: local.theme,
    stateUpdatedAt: new Date().toISOString(),
  };
}
