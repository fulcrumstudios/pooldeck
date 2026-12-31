import { PLAN_TIERS } from '../data/plans';
import type { DashboardState, ExternalSubscriptionConfig, PlanTierId } from '../types/dashboard';
import { computeCreditSummary } from './creditLedger';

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
  if (externalSubscriptions?.grokEnabled) {
    flags.push(`--grok ${externalSubscriptions.grokTier || 'plus'}`);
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
  state: Pick<DashboardState, 'selectedTier' | 'externalSubscriptions' | 'creditTranches' | 'pools' | 'poolFlags'>,
  now: Date = new Date()
): { text: string; tokensEstimate: number } {
  const tier = PLAN_TIERS[state.selectedTier];
  const ext = state.externalSubscriptions;
  const vault = computeCreditSummary(state.creditTranches, now);
  const pools = state.pools;
  const flags = state.poolFlags ?? {};

  const codexActive = Boolean(ext?.codexEnabled) && pools['openai-codex']?.visible !== false;
  const claudeActive = Boolean(ext?.claudeEnabled) && pools['claude-code']?.visible !== false;
  const grokActive = Boolean(ext?.grokEnabled) && pools['xai-grok']?.visible !== false;
  const grokLabel =
    ext?.grokTier === 'ultra'
      ? 'Grok Ultra'
      : ext?.grokTier === 'super'
        ? 'Grok Super'
        : ext?.grokTier === 'premium'
          ? 'Grok Premium'
          : 'Grok Plus';

  const extras: string[] = [];
  if (codexActive) {
    extras.push(ext.codexTier === 'pro' ? 'Codex Pro' : 'Codex Plus');
  }
  if (claudeActive) {
    extras.push(
      ext.claudeTier === 'max_20x'
        ? 'Claude Max 20x'
        : ext.claudeTier === 'max_5x'
          ? 'Claude Max 5x'
          : 'Claude Pro'
    );
  }
  if (grokActive) {
    extras.push(grokLabel);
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
  if (codexActive) {
    const codex = pools['openai-codex'];
    codingParts.push(
      `Codex GPT-6.3-Astra (${codex?.primaryRemainingPct ?? 100}% 5h / ${codex?.weeklyRemainingPct ?? 100}% wk)`
    );
  }
  if (claudeActive) {
    const claudeLabel =
      ext.claudeTier === 'max_20x'
        ? 'Claude Max 20x'
        : ext.claudeTier === 'max_5x'
          ? 'Claude Max 5x'
          : 'Claude Pro';
    codingParts.push(`${claudeLabel} (separate from AGY 3P)`);
  }
  if (grokActive) {
    const grok = pools['xai-grok'];
    codingParts.push(`${grokLabel} (${grok?.weeklyRemainingPct ?? 100}% wk shared)`);
  }
  codingParts.push(`Gemini CLI (${tier.geminiCliDailyRequests.toLocaleString()}/day)`);
  lines.push(`- Coding & Audit Pools: ${codingParts.join(' · ')}`);

  lines.push(
    'Action: Before media/images/video, GPU, batch API, research, or large coding/review tasks — or on 402/429 — call `pooldeck_route_task` and FOLLOW its #1 pool (log spend/402/429 via `pooldeck_log_usage`).'
  );

  const text = lines.join('\n');
  return { text, tokensEstimate: Math.ceil(text.length / 4) };
}
