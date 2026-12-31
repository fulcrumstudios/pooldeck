import { createDefaultLivingWorkflowsShared, createDefaultToolRadarShared } from '../shared/pooldeckDefaults.mjs';
import type { CreditTranche, DashboardState, ExternalSubscriptionConfig, PerkItem, PlanTierId, PlanTierSpec, PoolState } from '../types/dashboard';
import { createDefaultPlaybookPolicy } from '../utils/metaCoach';

export const GOOGLE_CLAIM_CREDITS_URL = 'https://aistudio.google.com/billing';
export const GOOGLE_DEV_PROGRAM_URL = 'https://developers.google.com/program';
export const JULES_SUNSET_ISO = '2026-12-31T23:59:59Z';

export const TIER_ORDER: PlanTierId[] = ['free', 'ai_plus', 'ai_pro', 'ai_ultra_5x', 'ai_ultra_20x'];

const TIER_ROWS: Array<[PlanTierId, string, string, number, number | null, string, PlanTierSpec['badgeColor'], string, string, PlanTierSpec['antigravityCadence'], number, number, number, number, number, number, number, number, PlanTierSpec['youtubePerk'], boolean, boolean, boolean, number]> = [
  ['free', 'Google Account (Free)', 'Free', 0, 0, 'Baseline Gemini, 15 GB storage, weekly Antigravity starter.', 'blue', '1x baseline', '32K tokens', 'weekly_only', 0, 0, 0, 15, 3, 3, 1000, 15, 'none', false, false, false, 0],
  ['ai_plus', 'Google AI Plus', 'AI Plus', 4.99, 49.99, '2x Gemini, 400 GB storage, 200 monthly Flow credits.', 'blue', '2x baseline', '128K tokens', 'weekly_only', 200, 0, 0, 15, 3, 6, 1000, 400, 'none', false, false, false, 5],
  ['ai_pro', 'Google AI Pro', 'AI Pro', 19.99, 199.99, '4x Gemini + 1M context, 5 TB, 1k Flow, $10/mo Cloud, AGY 5h refills.', 'emerald', '4x (Neon)', '1M tokens', 'rolling_5h_weekly', 1000, 100, 10, 100, 15, 20, 1500, 5120, 'lite', true, false, false, 42],
  ['ai_ultra_5x', 'Google AI Ultra (5x)', 'Ultra 5x', 99.99, null, '5x Pro limits, 10k Flow, 500 Colab CU, $40/mo Cloud, 20 TB, YT Family.', 'amber', '5x Pro (Carbon)', '1M tokens', 'rolling_5h_weekly', 10000, 500, 40, 300, 60, 100, 2000, 20480, 'family', true, true, true, 128],
  ['ai_ultra_20x', 'Google AI Ultra (20x)', 'Ultra 20x', 199.99, null, '20x Pro frontier compute, 25k Flow, 2k Colab CU, $100/mo Cloud, 30 TB, YT Family.', 'violet', '20x Pro (Max Carbon)', '1M tokens', 'rolling_5h_weekly', 25000, 2000, 100, 300, 60, 200, 2000, 30720, 'family', true, true, true, 156],
];

export const PLAN_TIERS: Record<PlanTierId, PlanTierSpec> = Object.fromEntries(
  TIER_ROWS.map(([id, name, shortName, monthlyPriceUsd, annualPriceUsd, tagline, badgeColor, geminiMultiplierLabel, contextWindowLabel, antigravityCadence, flowMonthlyCredits, colabMonthlyCu, cloudMonthlyCreditUsd, julesDailyTasks, julesConcurrentTasks, notebookLmAudioDailyApprox, geminiCliDailyRequests, storageGb, youtubePerk, workspaceAi, projectMariner, projectGenie, estimatedBundleValueUsd]) => [
    id,
    { id, name, shortName, monthlyPriceUsd, annualPriceUsd, tagline, badgeColor, geminiMultiplierLabel, contextWindowLabel, antigravityCadence, flowMonthlyCredits, colabMonthlyCu, cloudMonthlyCreditUsd, julesDailyTasks, julesConcurrentTasks, notebookLmAudioDailyApprox, geminiCliDailyRequests, storageGb, youtubePerk, workspaceAi, projectMariner, projectGenie, estimatedBundleValueUsd },
  ])
) as Record<PlanTierId, PlanTierSpec>;

export const isTierAtLeast = (current: PlanTierId, min: PlanTierId): boolean =>
  TIER_ORDER.indexOf(current) >= TIER_ORDER.indexOf(min);

export const getMonthString = (date: Date = new Date()): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

export function buildExpiryIsoForMonth(grantMonth: string): string {
  const [y, m] = grantMonth.split('-').map(Number);
  return new Date(Date.UTC(y + 1, m || 1, 0, 23, 59, 59)).toISOString();
}

export const POOL_ORDER_DEFAULT = [
  'antigravity', 'antigravity-partner', 'openai-codex', 'claude-code', 'xai-grok',
  'gemini-app', 'google-flow', 'google-colab', 'cloud-credits',
  'jules', 'notebooklm', 'gemini-cli', 'google-one-storage', 'labs-workspace',
];

/** Pools of other providers. Each is shown only while its subscription is switched on. */
export const PROVIDER_POOLS = { 'openai-codex': 'codexEnabled', 'claude-code': 'claudeEnabled', 'xai-grok': 'grokEnabled' } as const satisfies Record<string, keyof ExternalSubscriptionConfig>;

/** The switch that shows another provider's pool. Undefined for Google's own pools. */
export const subscriptionOf = (poolId: string): 'codexEnabled' | 'claudeEnabled' | 'grokEnabled' | undefined =>
  (PROVIDER_POOLS as Record<string, 'codexEnabled' | 'claudeEnabled' | 'grokEnabled' | undefined>)[poolId];

export function getPoolSunsetNotice(poolId: string, now: Date = new Date()): { daysLeft: number; expired: boolean; text: string } | null {
  if (poolId !== 'jules') return null;
  const daysLeft = Math.ceil((Date.parse(JULES_SUNSET_ISO) - now.getTime()) / (24 * 3600 * 1000));
  if (daysLeft > 45) return null;
  return {
    daysLeft: Math.max(0, daysLeft),
    expired: daysLeft <= 0,
    text: daysLeft <= 0 ? 'Jules wound down Dec 31, 2026 — shift to AGY Partner or Gemini CLI.' : `Jules winds down Dec 31, 2026 (${daysLeft}d left).`,
  };
}

/** True once a product has been shut down. Its card keeps the notice, but nothing recommends it any more. */
export const isPoolRetired = (poolId: string, now: Date = new Date()): boolean => getPoolSunsetNotice(poolId, now)?.expired ?? false;

export function buildInitialPoolsForTier(tierId: PlanTierId, now: Date = new Date()): Record<string, PoolState> {
  const s = PLAN_TIERS[tierId];
  const nowIso = now.toISOString();
  const base = (p: Partial<PoolState> & Pick<PoolState, 'id' | 'name' | 'shortName' | 'category' | 'accent' | 'metering' | 'cadence' | 'description' | 'officialUrl'>): PoolState => ({
    provider: 'google',
    sharing: 'individual',
    visible: true,
    unit: '%',
    used: 0,
    limit: 100,
    primaryRemainingPct: 100,
    weeklyRemainingPct: 100,
    windowStartedAt: null,
    weeklyAnchorAt: nowIso,
    lastResetAt: nowIso,
    lastUpdatedAt: nowIso,
    quickActions: [],
    ...p,
  });

  const pools: PoolState[] = [
    base({
      id: 'antigravity', name: 'Antigravity (Gemini Models)', shortName: 'AGY Gemini', category: 'developer', accent: 'violet',
      metering: 'dual_percent', cadence: s.antigravityCadence, sharing: 'shared', rollingWindowHours: s.antigravityCadence === 'rolling_5h_weekly' ? 5 : undefined,
      description: 'Agentic IDE/CLI quota for Gemini 4 Neon, Hydrogen & Carbon.', officialUrl: 'https://antigravity.google/',
      includedModels: ['Gemini 4 Neon', 'Gemini 4 Hydrogen', 'Gemini 4 Carbon'],
      quickActions: [{ id: 'a-10', label: '-10% sprint', delta: 10 }, { id: 'a-25', label: '-25% heavy', delta: 25 }],
    }),
    base({
      id: 'antigravity-partner', name: 'Antigravity (Claude & GPT)', shortName: 'AGY 3P', category: 'developer', accent: 'cyan',
      metering: 'dual_percent', cadence: s.antigravityCadence, sharing: 'shared', rollingWindowHours: s.antigravityCadence === 'rolling_5h_weekly' ? 5 : undefined,
      description: 'Separate Antigravity 3P bucket for Claude Sonnet/Opus 5.5 & partner models.', officialUrl: 'https://antigravity.google/',
      includedModels: ['Claude Opus 5.5', 'Claude Sonnet 5.5'],
      quickActions: [{ id: 'ap-10', label: '-10% review', delta: 10 }, { id: 'ap-25', label: '-25% audit', delta: 25 }],
    }),
    base({
      id: 'openai-codex', name: 'OpenAI Codex · GPT-6.3-Astra', shortName: 'Codex Astra', category: 'developer', provider: 'openai', accent: 'emerald',
      metering: 'dual_percent', cadence: 'rolling_5h_weekly', visible: false, rollingWindowHours: 5,
      description: 'Local read-only telemetry from ~/.codex/sessions rollout logs.', officialUrl: 'https://chatgpt.com/codex',
      includedModels: ['GPT-6.3-Astra'],
      quickActions: [{ id: 'cx-10', label: '-10% pass', delta: 10 }],
    }),
    base({
      id: 'claude-code', name: 'Claude Code · Anthropic Direct', shortName: 'Claude Code', category: 'developer', provider: 'anthropic', accent: 'amber',
      metering: 'dual_percent', cadence: 'rolling_5h_weekly', visible: false, rollingWindowHours: 5,
      description: 'Local read-only activity & rolling window tracking from ~/.claude/projects.', officialUrl: 'https://claude.ai/settings/usage',
      includedModels: ['Claude Opus 5.5', 'Claude Sonnet 5.5'],
      quickActions: [{ id: 'cc-10', label: '-10% session', delta: 10 }],
    }),
    base({
      id: 'xai-grok', name: 'xAI Grok · Shared Weekly Pool', shortName: 'Grok Build', category: 'developer', provider: 'xai', accent: 'rose',
      metering: 'dual_percent', cadence: 'weekly_only', visible: false,
      description: 'Shared weekly pool across Grok Build (CLI/ACP), Grok 4.7 chat, Voice, Imagine & Bot.', officialUrl: 'https://grok.com/',
      includedModels: ['Grok 4.7', 'Grok 4.6', 'Composer 2.5', 'Grok Build'],
      quickActions: [{ id: 'gk-5', label: '-5% sprint', delta: 5 }, { id: 'gk-15', label: '-15% heavy', delta: 15 }],
    }),
    base({
      id: 'gemini-app', name: 'Gemini App & Web', shortName: 'Gemini App', category: 'compute', accent: 'blue',
      metering: 'dual_percent', cadence: 'rolling_5h_weekly', rollingWindowHours: 5,
      description: `Individual Gemini web/mobile pool (${s.geminiMultiplierLabel}, ${s.contextWindowLabel}).`, officialUrl: 'https://gemini.google.com/app',
      includedModels: ['Gemini 4 Neon', 'Deep Research', 'Nano Banana 3', 'Lyria'],
      quickActions: [{ id: 'g-5', label: '-5% chat', delta: 5 }, { id: 'g-15', label: '-15% Deep Research', delta: 15 }],
    }),
    base({
      id: 'google-flow', name: 'Google Flow Credits', shortName: 'Google Flow', category: 'creative', accent: 'amber',
      metering: 'numeric_credits', cadence: 'monthly_billing', sharing: 'shared', unit: 'credits', limit: s.flowMonthlyCredits, visible: s.flowMonthlyCredits > 0,
      description: 'Monthly Veo 3.1 video, Whisk & Nano Banana 3 studio credits (no rollover).', officialUrl: 'https://labs.google/fx/tools/flow',
      includedModels: ['Veo 3.1', 'Nano Banana 3', 'Whisk'],
      quickActions: [{ id: 'fl-20', label: '+20 Veo Fast', delta: 20 }, { id: 'fl-100', label: '+100 Veo Quality', delta: 100 }],
    }),
    base({
      id: 'google-colab', name: 'Google Colab Compute Units', shortName: 'Colab GPU', category: 'compute', accent: 'amber',
      metering: 'numeric_credits', cadence: 'monthly_billing', unit: 'CU', limit: s.colabMonthlyCu, visible: s.colabMonthlyCu > 0,
      description: 'Cloud T4/L4/A100 GPU units (90-day rollover) via colab-mcp.', officialUrl: 'https://colab.research.google.com/',
      includedModels: ['L4 GPU', 'A100 GPU', 'T4 GPU'],
      quickActions: [{ id: 'cb-5', label: '+5 CU L4', delta: 5 }, { id: 'cb-25', label: '+25 CU A100', delta: 25 }],
    }),
    base({
      id: 'cloud-credits', name: 'Cloud / AI Studio Credits', shortName: 'Cloud Credits', category: 'developer', accent: 'emerald',
      metering: 'cloud_vault', cadence: 'credit_tranches_12m', unit: 'USD', limit: s.cloudMonthlyCreditUsd, visible: s.cloudMonthlyCreditUsd > 0,
      description: 'Monthly AI Studio / GCP promo grants that stack up to 12 months (FIFO).', officialUrl: GOOGLE_CLAIM_CREDITS_URL,
      includedModels: ['Gemini API', 'Vertex AI', 'TTS & Lyria API'],
      quickActions: [{ id: 'cl-1', label: '+$1 API run', delta: 1 }, { id: 'cl-5', label: '+$5 batch eval', delta: 5 }],
    }),
    base({
      id: 'jules', name: 'Jules Coding Agent', shortName: 'Jules', category: 'developer', accent: 'cyan',
      metering: 'daily_tasks', cadence: 'daily_utc', unit: 'tasks', limit: s.julesDailyTasks, secondaryUsed: 0, secondaryLimit: s.julesConcurrentTasks, visible: !isPoolRetired('jules', now),
      description: 'Autonomous GitHub PR agent (separate daily UTC cap).', officialUrl: 'https://jules.google.com/',
      includedModels: ['Jules Agent'],
      quickActions: [{ id: 'j-1', label: '+1 PR task', delta: 1 }, { id: 'j-5', label: '+5 batch tasks', delta: 5 }],
    }),
    base({
      id: 'notebooklm', name: 'NotebookLM', shortName: 'NotebookLM', category: 'compute', accent: 'emerald',
      metering: 'daily_requests', cadence: 'daily_utc', unit: 'overviews', limit: s.notebookLmAudioDailyApprox,
      description: 'Grounded notebooks, Audio Overviews, and Veo Video Overviews.', officialUrl: 'https://notebooklm.google.com/',
      includedModels: ['Audio Overviews', 'Video Overviews'],
      quickActions: [{ id: 'nb-1', label: '+1 Audio Overview', delta: 1 }],
    }),
    base({
      id: 'gemini-cli', name: 'Gemini CLI & Code Assist', shortName: 'Gemini CLI', category: 'developer', accent: 'blue',
      metering: 'daily_requests', cadence: 'daily_utc', unit: 'reqs', limit: s.geminiCliDailyRequests,
      description: 'Daily UTC request budget for terminal Gemini CLI & IDE Code Assist.', officialUrl: 'https://github.com/google-gemini/gemini-cli',
      includedModels: ['Gemini CLI'],
      quickActions: [{ id: 'gc-25', label: '+25 reqs', delta: 25 }],
    }),
    base({
      id: 'google-one-storage', name: 'Google One Storage', shortName: 'Storage', category: 'storage', accent: 'blue',
      metering: 'storage_gb', cadence: 'none', sharing: 'shared', unit: 'GB', limit: s.storageGb,
      description: 'Shared Drive, Gmail & Photos cloud storage quota (live OAuth syncable).', officialUrl: 'https://one.google.com/storage',
      quickActions: [{ id: 'st-50', label: '+50 GB', delta: 50 }],
    }),
    base({
      id: 'labs-workspace', name: 'Google Labs & Workspace AI', shortName: 'Labs & WS', category: 'labs', accent: 'rose',
      metering: 'entitlement', cadence: 'none', unit: 'features', limit: 3, used: [s.workspaceAi, s.projectMariner, s.projectGenie].filter(Boolean).length,
      description: 'Bundled Workspace AI, Project Mariner & Genie 4 entitlements.', officialUrl: 'https://labs.google/',
      entitlements: [
        { name: 'Workspace AI (Docs/Gmail/Sheets)', available: s.workspaceAi, note: 'AI Pro+' },
        { name: 'Project Mariner Web Agent', available: s.projectMariner, note: 'Ultra 5x+' },
        { name: 'Project Genie 4 Worlds', available: s.projectGenie, note: 'Ultra 5x+' },
      ],
    }),
  ];

  return Object.fromEntries(pools.map((p) => [p.id, p]));
}

export function buildInitialPerks(tierId: PlanTierId): PerkItem[] {
  const rows: Array<[string, string, PerkItem['category'], PlanTierId, number, string, string]> = [
    ['perk-claim-cloud', 'Claim monthly AI Studio / GCP Credit Grant', 'monthly_claim', 'ai_pro', PLAN_TIERS[tierId].cloudMonthlyCreditUsd || 10, GOOGLE_CLAIM_CREDITS_URL, 'Must be activated once to auto-stack up to 12 months.'],
    ['perk-yt-premium', tierId.startsWith('ai_ultra') ? 'YouTube Premium Family (6 seats)' : 'YouTube Premium Lite', 'subscription', 'ai_pro', tierId.startsWith('ai_ultra') ? 22.99 : 7.99, 'https://www.youtube.com/premium', 'Included at $0 extra in Google One benefits.'],
    ['perk-workspace-ai', 'Gemini in Gmail, Docs, Sheets & Slides', 'subscription', 'ai_pro', 15, 'https://workspace.google.com/', 'Enabled automatically on primary Google account.'],
    ['perk-colab-mcp', 'Connect Google Colab GPU via colab-mcp', 'labs', 'ai_pro', 20, 'https://colab.research.google.com/', 'Offload 4K renders, Whisper QA & Blender 3D to cloud GPUs.'],
    ['perk-mariner-genie', 'Activate Project Mariner & Genie 4 Labs', 'labs', 'ai_ultra_5x', 20, 'https://labs.google/', 'Early-access web agent & interactive world simulation.'],
    ['perk-dev-program', 'Link Google Developer Program Premium', 'subscription', 'ai_pro', 10, GOOGLE_DEV_PROGRAM_URL, 'Unlocks monthly GCP billing credits & developer perks.'],
  ];
  return rows.map(([id, title, category, minTier, estimatedMonthlyValueUsd, actionUrl, note]) => ({
    id, title, category, minTier, completed: false, estimatedMonthlyValueUsd, actionUrl, note,
  }));
}

export function buildInitialCreditTranches(tierId: PlanTierId, now: Date = new Date()): CreditTranche[] {
  const grant = PLAN_TIERS[tierId].cloudMonthlyCreditUsd;
  if (grant <= 0) return [];
  const curMonth = getMonthString(now);
  return [{
    id: `tranche-${curMonth}`,
    grantMonth: curMonth,
    grantedUsd: grant,
    spentUsd: 0,
    expiresAt: buildExpiryIsoForMonth(curMonth),
    claimed: false,
    source: 'monthly_grant',
    note: `${PLAN_TIERS[tierId].shortName} monthly grant (ready to claim)`,
  }];
}

/** `stateUpdatedAt` of a dashboard the user has not changed yet. In a Drive sync, any real copy wins over it. */
export const NEVER_EDITED = new Date(0).toISOString();

export function buildFreshState(tierId: PlanTierId = 'ai_pro', billingDay = 15, onboarded = false, now: Date = new Date()): DashboardState {
  const nowIso = now.toISOString();
  return {
    schemaVersion: 9,
    stateUpdatedAt: NEVER_EDITED,
    onboarded,
    isDemoData: false,
    theme: 'dark',
    valueDisplayMode: 'usage',
    selectedTier: tierId,
    billingDayOfMonth: billingDay,
    billingCycle: 'monthly',
    customMonthlyPriceUsd: null,
    familySharingEnabled: false,
    familyMemberCount: 1,
    poolOrder: [...POOL_ORDER_DEFAULT],
    pools: buildInitialPoolsForTier(tierId, now),
    creditTranches: buildInitialCreditTranches(tierId, now),
    perks: buildInitialPerks(tierId),
    usageLogs: [],
    usageHistory: [],
    poolFlags: {},
    apiBillingMode: 'unknown',
    prepayBalanceUsd: null,
    externalSubscriptions: { codexEnabled: false, codexTier: 'plus', claudeEnabled: false, claudeTier: 'pro', grokEnabled: false, grokTier: 'plus' },
    localProjectSignals: [],
    localProjectsLastSyncedAt: null,
    projectDecisionNotes: {},
    promptOutcomes: [],
    playbookPolicy: createDefaultPlaybookPolicy(nowIso),
    playbookSnapshots: [],
    livingWorkflows: createDefaultLivingWorkflowsShared(nowIso),
    workflowSnapshots: [],
    toolRadar: createDefaultToolRadarShared(nowIso),
    councilSessions: [],
    googleLiveSync: { oauthClientId: '', gcpProjectId: '', connectedEmail: null, lastDriveSyncAt: null, lastMonitoringSyncAt: null, monitoringSnapshot: null, autoSyncEnabled: false, refillAlertsEnabled: false },
    agySyncConfig: { bridgeUrl: 'http://127.0.0.1:47321', lastSyncedAt: null, lastSyncSource: null, lastRawSummary: null },
    driveSyncConfig: { oauthClientId: '', lastSyncedAt: null, connectedEmail: null },
    githubContext: { username: '', lastSyncedAt: null, repos: [] },
    advisorConfig: { engine: 'gemini_api', model: 'gemini-4-hydrogen', agyModel: 'gemini-4-hydrogen-medium', rememberApiKeyLocally: false, savedApiKey: '' },
    savedOptimizationReports: [],
  };
}

export function buildDemoUltraState(now: Date = new Date()): DashboardState {
  const s = buildFreshState('ai_ultra_20x', 15, true, now);
  s.isDemoData = true;
  s.familySharingEnabled = true;
  s.familyMemberCount = 3;
  const twoHrsAgo = new Date(now.getTime() - 2 * 3600 * 1000).toISOString();
  s.pools['antigravity'].primaryRemainingPct = 35;
  s.pools['antigravity'].weeklyRemainingPct = 62;
  s.pools['antigravity'].windowStartedAt = twoHrsAgo;
  s.pools['antigravity-partner'].primaryRemainingPct = 100;
  s.pools['antigravity-partner'].weeklyRemainingPct = 92;
  s.pools['gemini-app'].primaryRemainingPct = 18;
  s.pools['gemini-app'].weeklyRemainingPct = 88;
  s.pools['gemini-app'].windowStartedAt = twoHrsAgo;
  s.pools['google-flow'].used = 2400;
  s.pools['google-colab'].used = 120;
  s.pools['jules'].used = 8;
  s.pools['google-one-storage'].used = 2460;
  s.pools['google-one-storage'].storageBreakdownGb = { drive: 1400, photos: 820, gmail: 240 };
  const prevMonth = getMonthString(new Date(now.getFullYear(), now.getMonth() - 1, 15));
  s.creditTranches = [
    { id: `tranche-${prevMonth}`, grantMonth: prevMonth, grantedUsd: 100, spentUsd: 35, expiresAt: buildExpiryIsoForMonth(prevMonth), claimed: true, source: 'monthly_grant', note: 'Prior month stacked grant' },
    ...s.creditTranches,
  ];
  s.perks = s.perks.map((p) => (p.id === 'perk-yt-premium' || p.id === 'perk-workspace-ai' ? { ...p, completed: true, verifiedVia: 'self_confirmed' } : p));
  return s;
}
