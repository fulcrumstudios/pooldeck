import { buildInitialPoolsForTier } from '../data/plans';
import type { CreditTranche, DashboardState, PlanTierId, PoolState } from '../types/dashboard';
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
  // Pack only compact live telemetry fields per pool so the URL fits comfortably inside a scannable QR code
  const compactPools: Record<string, Record<string, unknown>> = {};
  for (const [id, p] of Object.entries(safe.pools)) {
    compactPools[id] = {
      u: p.used,
      l: p.limit,
      p: p.primaryRemainingPct,
      w: p.weeklyRemainingPct,
      v: p.visible ? 1 : 0,
      ...(p.exactPrimaryResetAt ? { pr: p.exactPrimaryResetAt } : {}),
      ...(p.exactWeeklyResetAt ? { wr: p.exactWeeklyResetAt } : {}),
      ...(p.verifiedSource ? { vs: p.verifiedSource } : {}),
    };
  }
  const compact = {
    v: 3,
    t: safe.selectedTier,
    d: safe.billingDayOfMonth,
    c: safe.billingCycle === 'annual' ? 'a' : 'm',
    f: safe.familySharingEnabled ? 1 : 0,
    m: safe.familyMemberCount,
    p: compactPools,
    ct: safe.creditTranches.slice(0, 6).map((tr) => ({
      i: tr.id,
      m: tr.grantMonth,
      g: tr.grantedUsd,
      s: tr.spentUsd,
      e: tr.expiresAt,
      c: tr.claimed ? 1 : 0,
    })),
    g: {
      o: safe.googleLiveSync.oauthClientId || '',
      p: safe.googleLiveSync.gcpProjectId || '',
    },
  };
  const encoded = toBase64Url(new TextEncoder().encode(JSON.stringify(compact)));
  return `${cleanBase}#snapshot=${encoded}`;
}

export async function decodeSnapshotFromHashValue(rawValue: string): Promise<DashboardState> {
  const clean = decodeURIComponent(rawValue.trim());
  const parsed = JSON.parse(new TextDecoder().decode(fromBase64Url(clean))) as Record<string, unknown>;
  if (parsed.v === 3) {
    const tierId = (typeof parsed.t === 'string' ? parsed.t : 'ai_ultra_20x') as PlanTierId;
    const basePools = buildInitialPoolsForTier(tierId);
    const rawPools = (parsed.p && typeof parsed.p === 'object' ? parsed.p : {}) as Record<string, Record<string, unknown>>;
    const pools: Record<string, PoolState> = { ...basePools };
    for (const [id, d] of Object.entries(rawPools)) {
      if (!pools[id] || !d) continue;
      pools[id] = {
        ...pools[id],
        used: typeof d.u === 'number' ? d.u : pools[id].used,
        limit: typeof d.l === 'number' ? d.l : pools[id].limit,
        primaryRemainingPct: typeof d.p === 'number' ? d.p : pools[id].primaryRemainingPct,
        weeklyRemainingPct: typeof d.w === 'number' ? d.w : pools[id].weeklyRemainingPct,
        visible: typeof d.v === 'number' ? d.v === 1 : pools[id].visible,
        exactPrimaryResetAt: typeof d.pr === 'string' ? d.pr : pools[id].exactPrimaryResetAt,
        exactWeeklyResetAt: typeof d.wr === 'string' ? d.wr : pools[id].exactWeeklyResetAt,
        verifiedSource: typeof d.vs === 'string' ? (d.vs as PoolState['verifiedSource']) : pools[id].verifiedSource,
      };
    }
    const g = (parsed.g && typeof parsed.g === 'object' ? parsed.g : {}) as { o?: string; p?: string };
    const creditTranches: CreditTranche[] | undefined = Array.isArray(parsed.ct)
      ? (parsed.ct as Array<Record<string, unknown>>).map((tr, idx) => ({
          id: typeof tr.i === 'string' ? tr.i : `tr-${idx}`,
          grantMonth: typeof tr.m === 'string' ? tr.m : '',
          grantedUsd: typeof tr.g === 'number' ? tr.g : 0,
          spentUsd: typeof tr.s === 'number' ? tr.s : 0,
          expiresAt: typeof tr.e === 'string' ? tr.e : new Date().toISOString(),
          claimed: tr.c === 1,
          source: 'monthly_grant',
        }))
      : undefined;
    return {
      selectedTier: tierId,
      billingDayOfMonth: typeof parsed.d === 'number' ? parsed.d : 15,
      billingCycle: parsed.c === 'a' ? 'annual' : 'monthly',
      familySharingEnabled: parsed.f === 1,
      familyMemberCount: typeof parsed.m === 'number' ? parsed.m : 1,
      pools,
      ...(creditTranches ? { creditTranches } : {}),
      googleLiveSync: { oauthClientId: g.o || '', gcpProjectId: g.p || '' },
      advisorConfig: { engine: 'gemini_api', model: 'gemini-4-hydrogen', agyModel: 'gemini-4-hydrogen-medium', rememberApiKeyLocally: false, savedApiKey: '' },
    } as DashboardState;
  }
  const legacy = parsed as Partial<DashboardState>;
  return {
    ...legacy,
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
