import { PLAN_TIERS } from '../data/plans';
import type { DashboardState, ExternalSubscriptionConfig, PlanTierId } from '../types/dashboard';
import { computeCreditSummary } from './creditLedger';
import { DEFAULT_AGY_BRIDGE_URL, resolveLocalBridgeBase, syncLocalBridgeTelemetry } from './localBridge';

export type SessionClientId = 'antigravity' | 'claude' | 'cursor' | 'gemini-cli' | 'codex';

export interface SessionClientStatus {
  id: SessionClientId;
  name: string;
  mechanisms: string[];
  detail: string;
  detected: boolean;
  mcpConfigured: boolean;
  hookConfigured: boolean;
  routeGuardConfigured?: boolean;
  skillsInstalled: boolean;
  aware: boolean;
}

export interface SessionAwarenessStatus {
  ok: boolean;
  allDetectedAware: boolean;
  detectedCount: number;
  awareCount: number;
  tierConfigured: boolean;
  selectedTier: string | null;
  briefPreview: string;
  briefTokensEstimate: number;
  detectedTools: {
    hasColabMcp: boolean;
    hasGeminiApiPlugin: boolean;
  };
  runtimeReady: boolean;
  clients: SessionClientStatus[];
}

export interface SessionAwarenessActionResult {
  ok: boolean;
  installedClients?: string[];
  removedClients?: string[];
  results: Array<{
    ok: boolean;
    client: string;
    actions?: string[];
    error?: string;
  }>;
  status: SessionAwarenessStatus;
}

/**
 * Queries the local loopback bridge for current Session Awareness status & live brief preview.
 * Strictly refuses non-loopback bridge URLs and returns null when offline.
 */
export async function fetchSessionAwarenessStatusFromBridge(
  bridgeUrl: string = DEFAULT_AGY_BRIDGE_URL
): Promise<SessionAwarenessStatus | null> {
  const base = resolveLocalBridgeBase(bridgeUrl);
  if (!base) return null;

  const ctrl = new AbortController();
  const timer = globalThis.setTimeout(() => ctrl.abort(), 2000);
  try {
    const resp = await fetch(`${base}/session-awareness/status`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!resp.ok) return null;
    return (await resp.json()) as SessionAwarenessStatus;
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/**
 * 1-click install via local loopback bridge: first mirrors current PoolDeck plan/pool state
 * into ~/.pooldeck/live-state.json so the injected SessionStart brief immediately reflects
 * the user's actual tier and open quotas, then wires all selected/detected AI clients.
 */
export async function installSessionAwarenessViaBridge(
  state: DashboardState,
  options: {
    clients?: SessionClientId[];
    bridgeUrl?: string;
  } = {}
): Promise<SessionAwarenessActionResult | null> {
  const base = resolveLocalBridgeBase(options.bridgeUrl ?? state.agySyncConfig?.bridgeUrl);
  if (!base) return null;

  // Best-effort telemetry push first so live-state.json carries exact plan pools + credit vault
  await syncLocalBridgeTelemetry(state, base).catch(() => null);

  const ctrl = new AbortController();
  const timer = globalThis.setTimeout(() => ctrl.abort(), 8000);
  try {
    const resp = await fetch(`${base}/session-awareness/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        clients: options.clients,
        selectedTier: state.selectedTier,
        billingDayOfMonth: state.billingDayOfMonth,
        externalSubscriptions: state.externalSubscriptions,
      }),
      signal: ctrl.signal,
    });
    if (!resp.ok && resp.status !== 207) return null;
    return (await resp.json()) as SessionAwarenessActionResult;
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/**
 * Cleanly removes ONLY PoolDeck's MCP, SessionStart hook, and skill entries via loopback bridge.
 */
export async function uninstallSessionAwarenessViaBridge(
  options: {
    clients?: SessionClientId[];
    bridgeUrl?: string;
  } = {}
): Promise<SessionAwarenessActionResult | null> {
  const base = resolveLocalBridgeBase(options.bridgeUrl);
  if (!base) return null;

  const ctrl = new AbortController();
  const timer = globalThis.setTimeout(() => ctrl.abort(), 6000);
  try {
    const resp = await fetch(`${base}/session-awareness/uninstall`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ clients: options.clients }),
      signal: ctrl.signal,
    });
    if (!resp.ok) return null;
    return (await resp.json()) as SessionAwarenessActionResult;
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/**
 * Generates a single-command zero-clone setup string pre-filled with the user's chosen tier
 * and optional subscriptions, for users who haven't started `agy-bridge` yet.
 */
export function buildOneLineSetupCommand(
  platform: 'powershell' | 'unix',
  tierId: PlanTierId,
  billingDayOfMonth: number,
  externalSubscriptions?: ExternalSubscriptionConfig
): string {
  const flags: string[] = [`--tier ${tierId}`, `--billing-day ${Math.min(31, Math.max(1, Math.round(billingDayOfMonth || 15)))}`];
  if (externalSubscriptions?.codexEnabled) {
    flags.push(`--codex ${externalSubscriptions.codexTier || 'plus'}`);
  }
  if (externalSubscriptions?.claudeEnabled) {
    flags.push(`--claude ${externalSubscriptions.claudeTier || 'pro'}`);
  }
  const argStr = flags.join(' ');
  const rawUrl = 'https://raw.githubusercontent.com/fulcrumstudios/pooldeck/main/scripts/setup-session-awareness.mjs';

  if (platform === 'powershell') {
    return `irm ${rawUrl} -OutFile "$env:TEMP\\setup-session-awareness.mjs"; node "$env:TEMP\\setup-session-awareness.mjs" ${argStr}`;
  }
  return `curl -fsSL ${rawUrl} -o /tmp/setup-session-awareness.mjs && node /tmp/setup-session-awareness.mjs ${argStr}`;
}

/**
 * Pure client-side preview of the SessionStart capability brief (used when the local bridge
 * is offline so users still see the exact ~100-token context their sessions will receive).
 */
export function buildClientSideSessionBriefPreview(
  state: DashboardState,
  now: Date = new Date()
): { text: string; tokensEstimate: number } {
  const tier = PLAN_TIERS[state.selectedTier];
  const ext = state.externalSubscriptions;
  const vault = computeCreditSummary(state.creditTranches, now);
  const pools = state.pools;
  const flags = state.poolFlags ?? {};

  const extras: string[] = [];
  if (ext?.codexEnabled) {
    extras.push(ext.codexTier === 'pro' ? 'Codex Pro' : 'Codex Plus');
  }
  if (ext?.claudeEnabled) {
    extras.push(
      ext.claudeTier === 'max_20x'
        ? 'Claude Max 20x'
        : ext.claudeTier === 'max_5x'
          ? 'Claude Max 5x'
          : 'Claude Pro'
    );
  }
  const headerPlan = extras.length > 0 ? `${tier.name} + ${extras.join(' + ')}` : tier.name;

  const lines: string[] = [
    `[PoolDeck Session Brief · ${headerPlan}]`,
    "Better tools already included in this user's plan — prefer/suggest them over generic fallbacks:",
  ];

  if (tier.flowMonthlyCredits > 0) {
    const flow = pools['google-flow'];
    const limit = flow?.limit || tier.flowMonthlyCredits;
    const left = Math.max(0, Math.round(limit - (flow?.used ?? 0)));
    const mediaNote =
      tier.id === 'ai_ultra_20x' || tier.id === 'ai_ultra_5x'
        ? 'Veo 3.1, Nano Banana 3 Studio, Whisk, 8K upscale'
        : 'Nano Banana 3, Veo clips, Whisk';
    lines.push(
      `- Media / Images / Video (FLOW FIRST · NB3 ONLY): Google Flow (${left.toLocaleString()}/${limit.toLocaleString()} cr left — ${mediaNote}; $0 API/AGY burn — NEVER use Nano Banana 2/2.1 or built-in \`image-generator\`, and do NOT silently bypass to paid \`gemini-api image\`/\`video\`)`
    );
  }

  if (tier.cloudMonthlyCreditUsd > 0 || vault.activeBalanceUsd > 0) {
    let cloudStatus =
      vault.activeBalanceUsd > 0
        ? `$${vault.activeBalanceUsd.toFixed(0)} stacked`
        : `$${tier.cloudMonthlyCreditUsd}/mo stacking 12-mo credits`;
    if (vault.unclaimedUsd > 0) cloudStatus += `, $${vault.unclaimedUsd.toFixed(0)} unclaimed`;
    if (flags['cloud-credits']?.depleted) {
      cloudStatus = `PAUSED (${flags['cloud-credits'].note || '402 prepay gate'})`;
    }
    lines.push(
      `- API / Batch / TTS / Music: AI Studio & Vertex (${cloudStatus}) + Gemini App (${tier.contextWindowLabel}, Deep Research, Lyria)`
    );
  } else {
    lines.push(`- Research / Chat / Audio: Gemini App (${tier.contextWindowLabel}, Deep Research, Lyria)`);
  }

  const nlmSources =
    tier.id === 'ai_ultra_20x'
      ? 600
      : tier.id === 'ai_ultra_5x'
        ? 500
        : tier.id === 'ai_pro'
          ? 300
          : tier.id === 'ai_plus'
            ? 100
            : 50;
  const nlmNote =
    tier.id === 'ai_ultra_20x' || tier.id === 'ai_ultra_5x'
      ? `up to ${nlmSources} sources, Audio & Cinematic Video Overviews`
      : `up to ${nlmSources} sources, Audio Overviews`;
  lines.push(`- Grounded Docs & Synthesis: NotebookLM (${nlmNote})`);

  const agy = pools['antigravity'];
  const partner = pools['antigravity-partner'];
  const codingParts = [
    `AGY Gemini (${agy?.primaryRemainingPct ?? 100}% 5h / ${agy?.weeklyRemainingPct ?? 100}% wk)`,
  ];
  if (tier.antigravityCadence === 'rolling_5h_weekly' || partner) {
    codingParts.push(
      `AGY Claude/GPT (${partner?.primaryRemainingPct ?? 100}% 5h / ${partner?.weeklyRemainingPct ?? 100}% wk)`
    );
  }
  if (ext?.codexEnabled) {
    const codex = pools['openai-codex'];
    codingParts.push(
      `Codex GPT-6.3-Astra (${codex?.primaryRemainingPct ?? 100}% 5h / ${codex?.weeklyRemainingPct ?? 100}% wk)`
    );
  }
  if (ext?.claudeEnabled) {
    const claudeLabel =
      ext.claudeTier === 'max_20x'
        ? 'Claude Max 20x'
        : ext.claudeTier === 'max_5x'
          ? 'Claude Max 5x'
          : 'Claude Pro';
    codingParts.push(`${claudeLabel} (separate from AGY 3P)`);
  }
  codingParts.push(`Gemini CLI (${tier.geminiCliDailyRequests.toLocaleString()}/day)`);
  lines.push(`- Coding & Audit Pools: ${codingParts.join(' · ')}`);

  lines.push(
    'Action: Before media/images/video, GPU, batch API, research, or large coding/review tasks — or on 402/429 — call `pooldeck_route_task` and FOLLOW its #1 pool (log spend/402/429 via `pooldeck_log_usage`).'
  );

  const text = lines.join('\n');
  return { text, tokensEstimate: Math.ceil(text.length / 4) };
}

