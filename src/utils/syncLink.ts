import type { CreditTranche, DashboardState, PlanTierId } from '../types/dashboard';
import { buildFreshState } from '../data/plans';

interface CompactPoolEntry {
  p?: number; // primaryRemainingPct
  w?: number; // weeklyRemainingPct
  u?: number; // used
  l?: number; // limit
  r1?: string | null; // exactPrimaryResetAt
  r2?: string | null; // exactWeeklyResetAt
  vs?: DashboardState['pools'][string]['verifiedSource'];
  lv?: string | null; // lastVerifiedAt
}

interface CompactSnapshotPayload {
  v: 1;
  t: PlanTierId;
  bd: number;
  fam: boolean;
  fc: number;
  ts: string;
  pools: Record<string, CompactPoolEntry>;
  tr: Array<{
    m: string;
    g: number;
    s: number;
    e: string;
    c: boolean;
  }>;
  pk: string[]; // completed perk IDs
  gh?: string;
  cid?: string; // optional OAuth Client ID (public web client ID, not a secret)
  pid?: string; // optional GCP Project ID
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64: string): Uint8Array {
  const padded = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function compressUtf8(text: string): Promise<{ prefix: 'z' | 'p'; encoded: string }> {
  const rawBytes = new TextEncoder().encode(text);
  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('deflate-raw');
      // Start draining readable BEFORE writing to avoid Chromium TransformStream backpressure deadlock
      const bufPromise = new Response(cs.readable).arrayBuffer();
      const writer = cs.writable.getWriter();
      await writer.write(rawBytes);
      await writer.close();
      const buf = await bufPromise;
      const compressed = new Uint8Array(buf);
      if (compressed.length < rawBytes.length) {
        return { prefix: 'z', encoded: bytesToBase64Url(compressed) };
      }
    } catch {
      // Fallback cleanly to uncompressed base64url
    }
  }
  return { prefix: 'p', encoded: bytesToBase64Url(rawBytes) };
}

async function decompressUtf8(prefix: string, encoded: string): Promise<string> {
  const bytes = base64UrlToBytes(encoded);
  if (prefix === 'z' && typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('deflate-raw');
    const bufPromise = new Response(ds.readable).arrayBuffer();
    const writer = ds.writable.getWriter();
    await writer.write(bytes as BufferSource);
    await writer.close();
    const buf = await bufPromise;
    return new TextDecoder().decode(buf);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Builds a clean URL carrying the user's OAuth Client ID & GCP Project ID in the `#hash`
 * so scanning on a phone skips typing OAuth setup fields.
 */
export function buildOAuthPhoneSetupUrl(
  baseUrl: string,
  oauthClientId: string,
  gcpProjectId: string
): string {
  const cleanBase = baseUrl.split('#')[0].split('?')[0];
  const params = new URLSearchParams();
  if (oauthClientId.trim()) params.set('oauth_client_id', oauthClientId.trim());
  if (gcpProjectId.trim()) params.set('gcp_project_id', gcpProjectId.trim());
  params.set('open_sync', '1');
  return `${cleanBase}#${params.toString()}`;
}

/**
 * Encodes a compact, secret-free PoolDeck snapshot into a `#snapshot=...` URL
 * so anyone can transfer their dashboard from PC to phone by scanning a QR code (zero login required).
 */
export async function buildZeroLoginSnapshotUrl(
  baseUrl: string,
  state: DashboardState
): Promise<string> {
  const cleanBase = baseUrl.split('#')[0].split('?')[0];
  const compactPools: Record<string, CompactPoolEntry> = {};

  for (const [id, pool] of Object.entries(state.pools)) {
    if (pool.metering === 'entitlement') continue;
    compactPools[id] = {
      ...(pool.metering === 'dual_percent'
        ? {
            p: pool.primaryRemainingPct,
            w: pool.weeklyRemainingPct,
            r1: pool.exactPrimaryResetAt ?? null,
            r2: pool.exactWeeklyResetAt ?? null,
          }
        : {
            u: pool.used,
            l: pool.limit,
          }),
      ...(pool.verifiedSource ? { vs: pool.verifiedSource, lv: pool.lastVerifiedAt ?? null } : {}),
    };
  }

  const payload: CompactSnapshotPayload = {
    v: 1,
    t: state.selectedTier,
    bd: state.billingDayOfMonth,
    fam: state.familySharingEnabled,
    fc: state.familyMemberCount,
    ts: state.stateUpdatedAt || new Date().toISOString(),
    pools: compactPools,
    tr: state.creditTranches.slice(0, 12).map((t) => ({
      m: t.grantMonth,
      g: t.grantedUsd,
      s: t.spentUsd,
      e: t.expiresAt,
      c: t.claimed,
    })),
    pk: state.perks.filter((p) => p.completed).map((p) => p.id),
    ...(state.githubContext?.username ? { gh: state.githubContext.username } : {}),
    ...(state.googleLiveSync?.oauthClientId
      ? { cid: state.googleLiveSync.oauthClientId.trim() }
      : {}),
    ...(state.googleLiveSync?.gcpProjectId
      ? { pid: state.googleLiveSync.gcpProjectId.trim() }
      : {}),
  };

  const { prefix, encoded } = await compressUtf8(JSON.stringify(payload));
  return `${cleanBase}#snapshot=${prefix}.${encoded}`;
}

/**
 * Applies a decoded QR snapshot on top of the user's current local state.
 * Only the snapshot's telemetry fields (tier, billing, family, pools, credits, perks) are taken;
 * local API keys, OAuth client/project IDs, bridge URL, GitHub context, workflows, history and
 * preferences are always preserved (snapshot IDs only fill in fields that are empty locally).
 */
export function mergeSnapshotIntoLocalState(
  local: DashboardState,
  snapshot: DashboardState
): DashboardState {
  const tierChanged = snapshot.selectedTier !== local.selectedTier;
  return {
    ...local,
    onboarded: true,
    isDemoData: false,
    selectedTier: snapshot.selectedTier,
    billingDayOfMonth: snapshot.billingDayOfMonth,
    familySharingEnabled: snapshot.familySharingEnabled,
    familyMemberCount: snapshot.familyMemberCount,
    pools: snapshot.pools,
    poolOrder: tierChanged ? snapshot.poolOrder : local.poolOrder,
    creditTranches: snapshot.creditTranches,
    perks: snapshot.perks,
    stateUpdatedAt: snapshot.stateUpdatedAt,
    githubContext: {
      ...local.githubContext,
      username: local.githubContext?.username || snapshot.githubContext?.username || '',
    },
    googleLiveSync: {
      ...local.googleLiveSync,
      oauthClientId: local.googleLiveSync?.oauthClientId || snapshot.googleLiveSync?.oauthClientId || '',
      gcpProjectId: local.googleLiveSync?.gcpProjectId || snapshot.googleLiveSync?.gcpProjectId || '',
    },
    driveSyncConfig: {
      ...local.driveSyncConfig,
      oauthClientId: local.driveSyncConfig?.oauthClientId || snapshot.driveSyncConfig?.oauthClientId || '',
    },
  };
}

/**
 * Decodes a `#snapshot=...` hash value back into a full DashboardState.
 */
export async function decodeSnapshotFromHashValue(rawValue: string): Promise<DashboardState> {
  const dotIdx = rawValue.indexOf('.');
  if (dotIdx !== 1) {
    throw new Error('Malformed PoolDeck snapshot link.');
  }
  const prefix = rawValue.slice(0, 1);
  const encoded = rawValue.slice(2);
  const jsonText = await decompressUtf8(prefix, encoded);
  const parsed = JSON.parse(jsonText) as CompactSnapshotPayload;

  if (!parsed || parsed.v !== 1 || !parsed.t) {
    throw new Error('Unsupported PoolDeck snapshot format.');
  }

  const fresh = buildFreshState(parsed.t, parsed.bd || 15, Boolean(parsed.fam));
  fresh.onboarded = true;
  fresh.isDemoData = false;
  fresh.familyMemberCount = parsed.fc || 1;
  fresh.stateUpdatedAt = parsed.ts || new Date().toISOString();

  for (const [id, entry] of Object.entries(parsed.pools ?? {})) {
    const target = fresh.pools[id];
    if (!target) continue;
    fresh.pools[id] = {
      ...target,
      ...(entry.p !== undefined ? { primaryRemainingPct: entry.p } : {}),
      ...(entry.w !== undefined ? { weeklyRemainingPct: entry.w } : {}),
      ...(entry.u !== undefined ? { used: entry.u } : {}),
      ...(entry.l !== undefined ? { limit: entry.l } : {}),
      ...(entry.r1 !== undefined ? { exactPrimaryResetAt: entry.r1 } : {}),
      ...(entry.r2 !== undefined ? { exactWeeklyResetAt: entry.r2 } : {}),
      ...(entry.vs !== undefined ? { verifiedSource: entry.vs } : {}),
      ...(entry.lv !== undefined ? { lastVerifiedAt: entry.lv } : {}),
    };
  }

  if (Array.isArray(parsed.tr) && parsed.tr.length > 0) {
    fresh.creditTranches = parsed.tr.map(
      (t, idx): CreditTranche => ({
        id: `snap-tr-${t.m}-${idx}`,
        grantMonth: t.m,
        grantedUsd: t.g,
        spentUsd: t.s,
        expiresAt: t.e,
        claimed: t.c,
        source: 'monthly_grant',
      })
    );
  }

  if (Array.isArray(parsed.pk)) {
    const done = new Set(parsed.pk);
    fresh.perks = fresh.perks.map((p) => (done.has(p.id) ? { ...p, completed: true } : p));
  }

  if (parsed.gh) {
    fresh.githubContext.username = parsed.gh;
  }
  if (parsed.cid) {
    fresh.googleLiveSync.oauthClientId = parsed.cid;
    fresh.driveSyncConfig.oauthClientId = parsed.cid;
  }
  if (parsed.pid) {
    fresh.googleLiveSync.gcpProjectId = parsed.pid;
  }

  return fresh;
}
