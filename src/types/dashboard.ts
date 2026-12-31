export type PlanTierId = 'free' | 'ai_plus' | 'ai_pro' | 'ai_ultra_5x' | 'ai_ultra_20x';
export type PoolCategory = 'compute' | 'developer' | 'creative' | 'storage' | 'labs';
export type PoolProvider = 'google' | 'openai' | 'anthropic' | 'xai';
export type GrokTierId = 'plus' | 'premium' | 'super' | 'ultra';
export type PoolAccent = 'blue' | 'emerald' | 'amber' | 'violet' | 'rose' | 'cyan';
export type ActiveTab = 'overview' | 'next_moves' | 'advisor' | 'credits' | 'integrations';
export type ValueDisplayMode = 'usage' | 'api_value';
export type PoolMeteringMode = 'dual_percent' | 'numeric_credits' | 'daily_tasks' | 'daily_requests' | 'cloud_vault' | 'storage_gb' | 'entitlement';
export type PoolResetCadence = 'rolling_5h_weekly' | 'weekly_only' | 'monthly_billing' | 'daily_utc' | 'credit_tranches_12m' | 'none';
export type PoolVerifiedSource = 'agy_cli_live' | 'agy_cli_paste' | 'codex_local_live' | 'claude_local_activity' | 'extension_live' | 'gemini_self_audit' | 'mcp_bridge' | 'screenshot_ocr' | 'google_oauth';

export interface PlanTierSpec {
  id: PlanTierId;
  name: string;
  shortName: string;
  monthlyPriceUsd: number;
  annualPriceUsd: number | null;
  tagline: string;
  badgeColor: PoolAccent;
  geminiMultiplierLabel: string;
  contextWindowLabel: string;
  antigravityCadence: 'weekly_only' | 'rolling_5h_weekly';
  flowMonthlyCredits: number;
  colabMonthlyCu: number;
  cloudMonthlyCreditUsd: number;
  julesDailyTasks: number;
  julesConcurrentTasks: number;
  notebookLmAudioDailyApprox: number;
  geminiCliDailyRequests: number;
  storageGb: number;
  youtubePerk: 'none' | 'lite' | 'family';
  workspaceAi: boolean;
  projectMariner: boolean;
  projectGenie: boolean;
  estimatedBundleValueUsd: number;
}

export interface PoolQuickAction {
  id: string;
  label: string;
  delta: number;
  description?: string;
}

export interface PoolState {
  id: string;
  name: string;
  shortName: string;
  category: PoolCategory;
  provider?: PoolProvider;
  accent: PoolAccent;
  metering: PoolMeteringMode;
  cadence: PoolResetCadence;
  sharing: 'individual' | 'shared';
  visible: boolean;
  description: string;
  officialUrl: string;
  unit: string;
  used: number;
  limit: number;
  secondaryUsed?: number;
  secondaryLimit?: number;
  primaryRemainingPct: number;
  weeklyRemainingPct: number;
  rollingWindowHours?: number;
  windowStartedAt: string | null;
  weeklyAnchorAt: string | null;
  exactPrimaryResetAt?: string | null;
  exactWeeklyResetAt?: string | null;
  lastResetAt: string;
  lastUpdatedAt: string;
  /** When the quota numbers were measured or entered. Missing while a pool still shows plan defaults or demo numbers. */
  quotaObservedAt?: string;
  verifiedSource?: PoolVerifiedSource | null;
  lastVerifiedAt?: string | null;
  freshnessState?: 'live' | 'stale' | 'reset_expected' | 'activity_only';
  subscriptionLabel?: string;
  observedApiActivityUsd5h?: number;
  observedApiActivityUsd7d?: number;
  recentSessions24h?: number;
  customLimitOverride?: number;
  customNotes?: string;
  storageBreakdownGb?: { drive: number; photos: number; gmail: number };
  includedModels?: string[];
  quickActions: PoolQuickAction[];
  entitlements?: Array<{ name: string; available: boolean; note: string }>;
}

export interface CreditTranche {
  id: string;
  grantMonth: string;
  grantedUsd: number;
  spentUsd: number;
  expiresAt: string;
  claimed: boolean;
  source: 'monthly_grant' | 'manual' | 'gcp_bonus';
  note?: string;
}

export interface PerkItem {
  id: string;
  title: string;
  category: 'monthly_claim' | 'subscription' | 'device' | 'labs';
  minTier: PlanTierId;
  completed: boolean;
  estimatedMonthlyValueUsd: number;
  lastCompletedMonth?: string;
  verifiedVia?: 'self_confirmed' | 'billing_csv' | 'oauth_live' | 'gemini_audit';
  verifiedAt?: string;
  actionUrl?: string;
  note: string;
}

export interface UsageLogEntry {
  id: string;
  timestamp: string;
  poolId: string;
  poolName: string;
  label: string;
  delta: number;
  unit: string;
  source: 'manual' | 'quick_action' | 'auto_reset' | 'csv_import' | 'drive_sync' | 'agy_sync' | 'mcp_agent';
}

export interface UsageHistoryPoint {
  id: string;
  timestamp: string;
  agyGeminiPct: number;
  agyPartnerPct: number;
  geminiAppPct: number;
  flowUsedPct: number;
  cloudActiveUsd: number;
  storageUsedPct: number;
}

export interface LiveCloudMonitoringSnapshot {
  projectId: string;
  fetchedAt: string;
  geminiApiRequests24h: number;
  geminiApiRequests7d: number;
  vertexApiRequests24h: number;
  vertexApiRequests7d: number;
  quotaMetrics: Array<{ label: string; modelHint?: string; last24hTotal: number; last7dTotal: number }>;
}

export interface GitHubRepoSummary {
  id: number;
  name: string;
  fullName: string;
  description: string | null;
  language: string | null;
  topics: string[];
  stars: number;
  pushedAt: string;
  htmlUrl: string;
  homepage: string | null;
  isPrivate: boolean;
  readmeExcerpt?: string;
  includedInContext: boolean;
}

export interface AttachedProjectLink {
  id: string;
  url: string;
  kind: 'github_repo' | 'web_url';
  title: string;
  summary?: string;
  repoContext?: GitHubRepoSummary;
}

export type AdvisorEngine = 'gemini_api' | 'antigravity_cli';
export type AdvisorModelId = 'gemini-4-hydrogen' | 'gemini-4-argon' | 'gemini-4-neon' | 'gemini-4-carbon' | 'gemini-3.5-flash-lite';
export type AgyAdvisorModelId = 'gemini-4-hydrogen-medium' | 'gemini-4-neon-high' | 'gemini-4-carbon-medium' | 'claude-sonnet-5-5-medium' | 'claude-opus-5-5-medium';
export type OptimizerPresetId = 'load_balance' | 'coding_split' | 'flow_creative' | 'cloud_burn' | 'tier_audit';

export interface AdvisorConfig {
  engine: AdvisorEngine;
  model: AdvisorModelId;
  agyModel: AgyAdvisorModelId;
  rememberApiKeyLocally: boolean;
  savedApiKey: string;
}

export interface StructuredOptimizationReport {
  id: string;
  presetId: OptimizerPresetId;
  presetTitle: string;
  generatedAt: string;
  model: string;
  engine?: AdvisorEngine;
  totalTokens?: number;
  headlineDiagnosis: string;
  balanceSummary: string;
  rebalanceMoves: Array<{
    fromPool: string;
    toPool: string;
    taskToShift: string;
    repoTarget?: string;
    whyItUnblocks: string;
    estimatedSavingsOrImpact: string;
  }>;
  splitWorkflow: Array<{
    stepNumber: number;
    phaseName: string;
    assignedPool: string;
    toolOrModel: string;
    concreteAction: string;
  }>;
  weeklyActionPlan: Array<{ id: string; text: string; targetPool: string; completed: boolean }>;
}

export interface PoolDepletionFlag {
  depleted: boolean;
  note: string;
  flaggedAt: string;
  source: string;
}

export type ExecutionTargetId = 'antigravity_gemini' | 'antigravity_claude' | 'claude_code' | 'codex_astra' | 'grok_build' | 'google_flow' | 'google_colab' | 'cloud_api' | 'gemini_cli' | 'notebooklm' | 'gemini_app';
export type PromptMoveArchetype = 'regression_tests' | 'fresh_perspective_review' | 'scoped_cleanup' | 'docs_launch_polish' | 'flow_video_visuals' | 'wip_branch_rescue' | 'finishing_touches' | 'colab_gpu_offload';
export type ProjectSignalKind = 'code_without_tests' | 'subsystem_concentration' | 'interface_docs_drift' | 'visual_flow_opportunity' | 'dirty_working_tree' | 'stale_wip_branch' | 'todo_hotspot' | 'recent_release_polish';

export interface ProjectSignal {
  kind: ProjectSignalKind;
  summary: string;
  confidence: 'high' | 'medium' | 'low';
  files?: string[];
  branch?: string;
  daysSinceChange?: number;
  metricValue?: number;
}

export interface ProjectOpenDecision {
  id: string;
  question: string;
  context?: string;
  optionsHint?: string;
}

export interface ProjectHandoffBrief {
  whereLeftOff: string;
  activeBranch?: string | null;
  lastCommitSubject?: string | null;
  recentCommits: Array<{ subject: string; ageLabel: string }>;
  dirtyFilesPreview: string[];
  keyPoints: string[];
  openDecisions: ProjectOpenDecision[];
}

export interface ProjectSignalBundle {
  projectId: string;
  name: string;
  source: 'local_git' | 'github' | 'demo';
  language: string | null;
  homepage?: string | null;
  htmlUrl?: string | null;
  isPublicFacing: boolean;
  lastCommitAt: string | null;
  lastActiveAgent?: string;
  recentCommitCount7d: number;
  signals: ProjectSignal[];
  handoffBrief?: ProjectHandoffBrief;
  scannedAt: string;
}

export interface ProjectDecisionNote {
  decisionId: string;
  resolved: boolean;
  note: string;
  updatedAt: string;
}

export interface NextMoveCard {
  id: string;
  fingerprint: string;
  projectId: string;
  projectName: string;
  archetype: PromptMoveArchetype;
  title: string;
  whyNow: string;
  evidence: string[];
  targetAgent: ExecutionTargetId;
  targetAgentLabel: string;
  targetPoolId: string;
  targetPoolStatus: string;
  targetProvider: PoolProvider;
  launchHint: string;
  promptText: string;
  deliverable: string;
  estimatedMinutes: number;
  score: number;
  exploration: boolean;
  safeLaunchCommand: string;
  handoffBrief?: ProjectHandoffBrief;
  openUrl?: string;
}

export type OutcomeEventKind = 'impression' | 'copied' | 'edited' | 'launched' | 'completed' | 'snoozed' | 'dismissed';
export type DismissReason = 'too_generic' | 'wrong_agent' | 'already_done' | 'bad_timing' | 'not_relevant';

export interface PromptOutcomeEvent {
  v: 1;
  eventId: string;
  cardId: string;
  fingerprint: string;
  projectId: string;
  projectName: string;
  at: string;
  event: OutcomeEventKind;
  reason?: DismissReason;
  archetype: PromptMoveArchetype;
  targetAgent: ExecutionTargetId;
  targetPoolId: string;
  policyVersion: number;
  rank: number;
  exploration: boolean;
}

export interface PlaybookPolicy {
  version: number;
  updatedAt: string;
  explorationRate: number;
  archetypeWeights: Partial<Record<PromptMoveArchetype, number>>;
  agentWeights: Partial<Record<ExecutionTargetId, number>>;
  projectArchetypeMultipliers?: Record<string, number>;
  mutedProjectIds: string[];
  cooldownUntilByFingerprint: Record<string, string>;
  activeMetaRules: string[];
}

export interface PlaybookPolicySnapshot {
  version: number;
  savedAt: string;
  summary: string;
  policy: PlaybookPolicy;
}

export interface MetaCoachPatchProposal {
  id: string;
  scope: 'global';
  scopeLabel: string;
  kind: 'archetype_weight' | 'agent_weight' | 'meta_rule';
  key: string;
  fromValue?: number;
  toValue?: number;
  ruleText?: string;
  reason: string;
  sampleSize: number;
  meetsSampleGate: boolean;
  confidence: 'high' | 'early';
}

export type CouncilSeatId = 'gemini_neon' | 'codex_astra' | 'claude_opus';
export type ToolRadarStatus = 'watching' | 'testing' | 'adopted' | 'dismissed';

export interface LivingWorkflowStep {
  id: string;
  phase: string;
  preferredAgent: ExecutionTargetId;
  preferredModel: string;
  fallbackAgent?: ExecutionTargetId;
  action: string;
  expectedOutput: string;
}

export interface LivingWorkflowBlueprint {
  id: string;
  title: string;
  version: number;
  updatedAt: string;
  origin: 'core' | 'council_designed' | 'user';
  goal: string;
  whenToUse: string;
  targetProjectTypes: string[];
  steps: LivingWorkflowStep[];
  learnedNotes: string[];
  changelog: Array<{ version: number; at: string; summary: string }>;
}

export interface EmergingToolEntry {
  id: string;
  name: string;
  provider: PoolProvider | 'ecosystem';
  category: 'model' | 'cli_agent' | 'creative' | 'mcp_skill' | 'workflow_pattern';
  status: ToolRadarStatus;
  summary: string;
  suggestedWorkflowImpact: string;
  replacesOrUpgrades?: string;
  discoveredAt: string;
  discoveredBy: 'built_in' | 'meta_council' | 'user';
  sourceUrl?: string;
}

export interface CouncilSeatTake {
  seatId: CouncilSeatId;
  provider: PoolProvider;
  modelName: string;
  roleLabel: string;
  status: 'ok' | 'skipped' | 'error';
  durationMs?: number;
  quotaSourceNote?: string;
  headlineTake: string;
  blindSpotAlert?: string;
  projectDecisionAdvice?: string[];
  errorMessage?: string;
}

export interface CouncilWorkflowProposal {
  id: string;
  kind: 'update_workflow' | 'create_workflow' | 'adopt_tool';
  targetWorkflowId?: string;
  title: string;
  rationale: string;
  proposedBy: CouncilSeatId[];
  applied?: boolean;
  learnedNote?: string;
  stepPatch?: Partial<LivingWorkflowStep>;
  workflowDraft?: Omit<LivingWorkflowBlueprint, 'version' | 'updatedAt' | 'changelog'>;
  toolEntry?: Omit<EmergingToolEntry, 'id' | 'status' | 'discoveredAt' | 'discoveredBy'>;
}

export interface CouncilSessionRecord {
  id: string;
  ranAt: string;
  focusTopic: string;
  mode: 'live_bridge' | 'local_synthesis';
  includedWebResearch: boolean;
  seats: CouncilSeatTake[];
  consensusSummary: string;
  proposals: CouncilWorkflowProposal[];
}

export interface ExternalSubscriptionConfig {
  codexEnabled: boolean;
  codexTier: 'plus' | 'pro';
  claudeEnabled: boolean;
  claudeTier: 'pro' | 'max_5x' | 'max_20x';
  grokEnabled: boolean;
  grokTier: GrokTierId;
}

export type ApiBillingMode = 'unknown' | 'prepay' | 'postpay' | 'vertex';

export interface DashboardState {
  schemaVersion: number;
  /** When the user last changed something. Synced numbers do not count: each pool knows when it was measured. */
  stateUpdatedAt: string;
  onboarded: boolean;
  isDemoData: boolean;
  theme: 'dark' | 'light';
  valueDisplayMode: ValueDisplayMode;
  selectedTier: PlanTierId;
  billingDayOfMonth: number;
  billingCycle: 'monthly' | 'annual';
  customMonthlyPriceUsd: number | null;
  familySharingEnabled: boolean;
  familyMemberCount: number;
  poolOrder: string[];
  pools: Record<string, PoolState>;
  creditTranches: CreditTranche[];
  perks: PerkItem[];
  usageLogs: UsageLogEntry[];
  usageHistory: UsageHistoryPoint[];
  poolFlags: Record<string, PoolDepletionFlag>;
  apiBillingMode: ApiBillingMode;
  prepayBalanceUsd: number | null;
  externalSubscriptions: ExternalSubscriptionConfig;
  localProjectSignals: ProjectSignalBundle[];
  localProjectsLastSyncedAt: string | null;
  projectDecisionNotes: Record<string, Record<string, ProjectDecisionNote>>;
  promptOutcomes: PromptOutcomeEvent[];
  playbookPolicy: PlaybookPolicy;
  playbookSnapshots: PlaybookPolicySnapshot[];
  livingWorkflows: LivingWorkflowBlueprint[];
  workflowSnapshots: Array<{ savedAt: string; summary: string; workflows: LivingWorkflowBlueprint[] }>;
  toolRadar: EmergingToolEntry[];
  councilSessions: CouncilSessionRecord[];
  googleLiveSync: {
    oauthClientId: string;
    gcpProjectId: string;
    connectedEmail: string | null;
    lastDriveSyncAt: string | null;
    lastMonitoringSyncAt: string | null;
    monitoringSnapshot: LiveCloudMonitoringSnapshot | null;
    autoSyncEnabled: boolean;
    refillAlertsEnabled: boolean;
  };
  agySyncConfig: {
    bridgeUrl: string;
    lastSyncedAt: string | null;
    lastSyncSource: 'agy_cli_live' | 'agy_cli_paste' | 'screenshot_ocr' | null;
    lastRawSummary: string | null;
  };
  driveSyncConfig: {
    oauthClientId: string;
    lastSyncedAt: string | null;
    connectedEmail: string | null;
  };
  githubContext: {
    username: string;
    lastSyncedAt: string | null;
    repos: GitHubRepoSummary[];
  };
  advisorConfig: AdvisorConfig;
  savedOptimizationReports: StructuredOptimizationReport[];
}
