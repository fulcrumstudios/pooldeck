import { NEVER_EDITED, buildExpiryIsoForMonth, buildInitialPoolsForTier, getMonthString, subscriptionOf } from '../data/plans';
import { hasOwnData, normalizeDashboardState } from '../store/normalizeState';
import { leaveDemo } from '../store/planTransitions';
import type { CreditTranche, DashboardState, PoolState } from '../types/dashboard';
import { withLaterReadings } from './poolReadings';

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

async function pipe(bytes: Uint8Array, through: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const source = new Response(bytes as BlobPart).body as ReadableStream<BufferSource>;
  return new Uint8Array(await new Response(source.pipeThrough(through)).arrayBuffer());
}

export function buildOAuthPhoneSetupUrl(baseUrl: string, oauthClientId: string, gcpProjectId = ''): string {
  const cleanBase = baseUrl.split('#')[0];
  const params = new URLSearchParams();
  if (oauthClientId.trim()) params.set('oauth_client_id', oauthClientId.trim());
  if (gcpProjectId.trim()) params.set('gcp_project_id', gcpProjectId.trim());
  params.set('open_sync', '1');
  return `${cleanBase}#${params.toString()}`;
}

// A link has to fit in a QR code that a phone can still read off a screen. So names are single letters, times are whole
// minutes counted from the moment the link was made (`n`), and whatever the plan already implies is left out.
const NUMBERS = { p: 'primaryRemainingPct', w: 'weeklyRemainingPct', u: 'used', s: 'secondaryUsed', l: 'limit' } as const;
const TIMES = { m: 'quotaObservedAt', b: 'windowStartedAt', r: 'exactPrimaryResetAt', q: 'exactWeeklyResetAt' } as const;
const SOURCES: ReadonlyArray<CreditTranche['source']> = ['monthly_grant', 'manual', 'gcp_bonus'];

type LinkPool = Partial<Record<keyof typeof NUMBERS | keyof typeof TIMES, number>> & {
  /** Shown (1) or hidden (0), when that differs from the plan or subscription default. */
  v?: 0 | 1;
  /** The source that confirmed the numbers. */
  f?: string;
};

type LinkTranche = [month: string, grantedUsd: number, spentUsd: number, claimed: 0 | 1, source?: number, expiresAt?: number];

interface LinkData {
  v: 4;
  n: number;
  /** Plan, billing day, billed yearly, family members (0 when not shared). */
  t: [tier: string, billingDay: number, yearly: 0 | 1, family: number];
  /** Codex, Claude, and optional Grok plans, empty when switched off. */
  x?: [codex: string, claude: string] | [codex: string, claude: string, grok: string];
  p: Record<string, LinkPool>;
  c: LinkTranche[];
  /** Perks that are done. */
  k: string[];
  /** Google OAuth client ID and Cloud project. */
  g?: [clientId: string, projectId: string];
  /** Set to 1 only when the link carries synthetic demo data (0 extra bytes for real dashboards). */
  d?: 1;
}

const minuteOf = (time: string | number): number => Math.floor(new Date(time).getTime() / 60_000);

const entriesOf = <T extends object>(names: T) => Object.entries(names) as Array<{ [K in keyof T]: [K, T[K]] }[keyof T]>;

function packPool(pool: PoolState, plan: PoolState | undefined, now: number, expectedVisible = plan?.visible, isDemo = false): LinkPool {
  const packed: LinkPool = {};
  for (const [key, field] of entriesOf(NUMBERS)) {
    if (pool[field] !== plan?.[field]) packed[key] = pool[field];
  }
  for (const [key, field] of entriesOf(TIMES)) {
    if (isDemo && field === 'quotaObservedAt') continue;
    const time = pool[field];
    if (time) packed[key] = minuteOf(time) - now;
  }
  if (pool.visible !== expectedVisible) packed.v = pool.visible ? 1 : 0;
  if (!isDemo && pool.verifiedSource) packed.f = pool.verifiedSource;
  return packed;
}

function packTranche(t: CreditTranche, now: number): LinkTranche {
  const source = SOURCES.indexOf(t.source);
  const packed: [string, number, number, 0 | 1] = [t.grantMonth, t.grantedUsd, t.spentUsd, t.claimed ? 1 : 0];
  if (t.expiresAt !== buildExpiryIsoForMonth(t.grantMonth)) return [...packed, source, minuteOf(t.expiresAt) - now];
  return source > 0 ? [...packed, source] : packed;
}

function packState(state: DashboardState): LinkData {
  const now = minuteOf(Date.now());
  const plan = buildInitialPoolsForTier(state.selectedTier);
  const { codexEnabled, codexTier, claudeEnabled, claudeTier, grokEnabled, grokTier } = state.externalSubscriptions;
  const { oauthClientId, gcpProjectId } = state.googleLiveSync;
  const pools = Object.entries(state.pools)
    .filter(([, pool]) => pool.metering !== 'entitlement')
    .map(([id, pool]): [string, LinkPool] => {
      const subscription = subscriptionOf(id);
      const expectedVisible = subscription ? state.externalSubscriptions[subscription] : plan[id]?.visible;
      return [id, packPool(pool, plan[id], now, expectedVisible, state.isDemoData)];
    });
  const externalTuple: LinkData['x'] = grokEnabled
    ? [codexEnabled ? codexTier : '', claudeEnabled ? claudeTier : '', grokTier]
    : codexEnabled || claudeEnabled
      ? [codexEnabled ? codexTier : '', claudeEnabled ? claudeTier : '']
      : undefined;
  return {
    v: 4,
    n: now,
    t: [state.selectedTier, state.billingDayOfMonth, state.billingCycle === 'annual' ? 1 : 0, state.familySharingEnabled ? state.familyMemberCount : 0],
    ...(externalTuple ? { x: externalTuple } : {}),
    p: Object.fromEntries(pools.filter(([, packed]) => Object.keys(packed).length > 0)),
    c: state.creditTranches.filter((t) => minuteOf(t.expiresAt) > now).map((t) => packTranche(t, now)),
    k: state.perks.filter((p) => p.completed).map((p) => p.id),
    ...(oauthClientId || gcpProjectId ? { g: [oauthClientId, gcpProjectId] } : {}),
    ...(state.isDemoData ? { d: 1 as const } : {}),
  };
}

/** Puts the dashboard's plan, numbers and credits in a link that needs no sign-in. Never includes API keys. */
export async function buildZeroLoginSnapshotUrl(baseUrl: string, state: DashboardState): Promise<string> {
  const plain = new TextEncoder().encode(JSON.stringify(packState(state)));
  const packed = typeof CompressionStream === 'function' ? `z.${toBase64Url(await pipe(plain, new CompressionStream('deflate-raw')))}` : `p.${toBase64Url(plain)}`;
  return `${baseUrl.split('#')[0]}#snapshot=${packed}`;
}

/** A dashboard read from a link. What an older link does not carry is missing, not empty. */
export type DashboardSnapshot = Omit<DashboardState, 'perks' | 'creditTranches'> & Partial<Pick<DashboardState, 'perks' | 'creditTranches'>>;

function toSnapshot(saved: Record<string, unknown>): DashboardSnapshot {
  // A link never sets how this browser talks to AI engines.
  const isDemoData = saved.isDemoData === true;
  const { perks, creditTranches, ...state } = normalizeDashboardState({ ...saved, isDemoData, schemaVersion: 9, advisorConfig: undefined });
  // Synthetic demo snapshots must never carry verified or observed timestamps.
  const pools = isDemoData
    ? Object.fromEntries(
        Object.entries(state.pools).map(([id, pool]) => {
          const { quotaObservedAt: _ignored, ...rest } = pool;
          return [id, { ...rest, verifiedSource: null, lastVerifiedAt: null, lastUpdatedAt: pool.lastResetAt }];
        })
      )
    : state.pools;
  return { ...state, isDemoData, pools, ...(saved.perks ? { perks } : {}), ...(saved.creditTranches ? { creditTranches } : {}) };
}

function unpackPool(packed: LinkPool, timeAt: (minutes?: number) => string | undefined, isDemo = false): Record<string, unknown> {
  const measuredAt = isDemo ? undefined : timeAt(packed.m);
  const verifiedSource = isDemo ? undefined : packed.f;
  const pool: Record<string, unknown> = { verifiedSource, lastVerifiedAt: verifiedSource && measuredAt, lastUpdatedAt: measuredAt };
  for (const [key, field] of entriesOf(NUMBERS)) pool[field] = packed[key];
  for (const [key, field] of entriesOf(TIMES)) pool[field] = isDemo && field === 'quotaObservedAt' ? undefined : timeAt(packed[key]);
  if (packed.v !== undefined) pool.visible = packed.v === 1;
  return pool;
}

function unpackState(data: LinkData): Record<string, unknown> {
  const timeAt = (minutes?: number) => (minutes === undefined ? undefined : new Date((data.n + minutes) * 60_000).toISOString());
  const [tier, billingDay, yearly, family] = data.t;
  const [codex, claude, grok = ''] = data.x ?? ['', '', ''];
  const isDemoData = data.d === 1;
  return {
    selectedTier: tier,
    billingDayOfMonth: billingDay,
    billingCycle: yearly ? 'annual' : 'monthly',
    familySharingEnabled: family > 0,
    familyMemberCount: family || 1,
    isDemoData,
    externalSubscriptions: {
      codexEnabled: Boolean(codex),
      codexTier: codex || 'plus',
      claudeEnabled: Boolean(claude),
      claudeTier: claude || 'pro',
      grokEnabled: Boolean(grok),
      grokTier: grok || 'plus',
    },
    pools: Object.fromEntries(Object.entries(data.p).map(([id, packed]) => [id, unpackPool(packed, timeAt, isDemoData)])),
    creditTranches: data.c.map(([grantMonth, grantedUsd, spentUsd, claimed, source = 0, expiresAt], i) => ({
      id: `tranche-${grantMonth}-${i}`, grantMonth, grantedUsd, spentUsd, claimed: claimed === 1, source: SOURCES[source], expiresAt: timeAt(expiresAt),
    })),
    perks: data.k.map((id) => ({ id, completed: true, lastCompletedMonth: getMonthString(new Date(data.n * 60_000)) })),
    googleLiveSync: { oauthClientId: data.g?.[0] ?? '', gcpProjectId: data.g?.[1] ?? '' },
  };
}

/** What links looked like before they were compact. A PC with an older tab open still makes them. */
interface LinkDataV3 {
  v: 3;
  t: string;
  d: number;
  c: string;
  f: number;
  m: number;
  p: Record<string, { u?: number; l?: number; p?: number; w?: number; v?: number; pr?: string; wr?: string; vs?: string }>;
  ct?: Array<{ i: string; m: string; g: number; s: number; e: string; c: number }>;
  g?: { o?: string; p?: string };
}

function unpackV3(data: LinkDataV3): Record<string, unknown> {
  const pools = Object.entries(data.p).map(([id, p]) => [
    id,
    { used: p.u, limit: p.l, primaryRemainingPct: p.p, weeklyRemainingPct: p.w, visible: p.v === 1, exactPrimaryResetAt: p.pr, exactWeeklyResetAt: p.wr, verifiedSource: p.vs },
  ]);
  return {
    selectedTier: data.t,
    billingDayOfMonth: data.d,
    billingCycle: data.c === 'a' ? 'annual' : 'monthly',
    familySharingEnabled: data.f === 1,
    familyMemberCount: data.m,
    externalSubscriptions: { codexEnabled: data.p['openai-codex']?.v === 1, claudeEnabled: data.p['claude-code']?.v === 1, grokEnabled: data.p['xai-grok']?.v === 1 },
    pools: Object.fromEntries(pools),
    creditTranches: data.ct?.map((t) => ({ id: t.i, grantMonth: t.m, grantedUsd: t.g, spentUsd: t.s, expiresAt: t.e, claimed: t.c === 1 })),
    googleLiveSync: { oauthClientId: data.g?.o, gcpProjectId: data.g?.p },
  };
}

/** Longest compressed link that is read. Real ones stay far below it, and a longer one could unpack to gigabytes. */
const MAX_COMPRESSED_LENGTH = 20_000;

export async function decodeSnapshotFromHashValue(rawValue: string): Promise<DashboardSnapshot> {
  const value = rawValue.trim();
  const isCompressed = value.startsWith('z.');
  if (isCompressed && typeof DecompressionStream !== 'function') throw new Error('This browser is too old to read the phone link. Update it and scan again.');
  try {
    if (isCompressed && value.length > MAX_COMPRESSED_LENGTH) throw new Error('too long');
    const bytes = fromBase64Url(decodeURIComponent(value).replace(/^[pz]\./, ''));
    const data = JSON.parse(new TextDecoder().decode(isCompressed ? await pipe(bytes, new DecompressionStream('deflate-raw')) : bytes));
    if (data.v === 4) return toSnapshot(unpackState(data));
    if (data.v === 3) return toSnapshot(unpackV3(data));
    if (!data.pools) throw new Error('not a dashboard');
    return toSnapshot(data);
  } catch {
    throw new Error('This phone link is damaged or incomplete. Create a new one with "Phone Sync QR" on your PC.');
  }
}

export const DEMO_SNAPSHOT_BLOCKED_MESSAGE =
  'Blocked demo phone snapshot because this browser already has your own dashboard data.';

export type SnapshotMergeResult =
  | { applied: true; state: DashboardState; isDemo: boolean }
  | { applied: false; reason: 'demo_blocked_by_own_data'; state: DashboardState; message: string };

/**
 * Takes over the plan, credits and perks from a link. Each pool keeps whichever numbers were measured last, and keys,
 * settings and Google IDs that are already here stay. Refuses to overwrite real user data with a synthetic demo snapshot.
 */
export function applySnapshotToLocalState(current: DashboardState, snapshot: DashboardSnapshot): SnapshotMergeResult {
  if (snapshot.isDemoData && !current.isDemoData && hasOwnData(current)) {
    return {
      applied: false,
      reason: 'demo_blocked_by_own_data',
      state: current,
      message: DEMO_SNAPSHOT_BLOCKED_MESSAGE,
    };
  }
  const now = new Date();
  const local = leaveDemo(current, now);
  const state: DashboardState = {
    ...local,
    isDemoData: snapshot.isDemoData,
    onboarded: true,
    selectedTier: snapshot.selectedTier,
    billingDayOfMonth: snapshot.billingDayOfMonth,
    billingCycle: snapshot.billingCycle,
    familySharingEnabled: snapshot.familySharingEnabled,
    familyMemberCount: snapshot.familyMemberCount,
    externalSubscriptions: snapshot.externalSubscriptions,
    pools: { ...local.pools, ...withLaterReadings(snapshot, local) },
    creditTranches: snapshot.creditTranches ?? local.creditTranches,
    perks: snapshot.perks ?? local.perks,
    googleLiveSync: {
      ...local.googleLiveSync,
      oauthClientId: local.googleLiveSync.oauthClientId || snapshot.googleLiveSync.oauthClientId,
      gcpProjectId: local.googleLiveSync.gcpProjectId || snapshot.googleLiveSync.gcpProjectId,
    },
    stateUpdatedAt: snapshot.isDemoData ? NEVER_EDITED : now.toISOString(),
  };
  return { applied: true, state, isDemo: snapshot.isDemoData };
}

export function mergeSnapshotIntoLocalState(current: DashboardState, snapshot: DashboardSnapshot): DashboardState {
  return applySnapshotToLocalState(current, snapshot).state;
}
