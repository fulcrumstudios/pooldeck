export type PlanTierId =
  | 'free'
  | 'ai_plus'
  | 'ai_pro'
  | 'ai_ultra_5x'
  | 'ai_ultra_20x';

export type PoolCategory = 'compute' | 'developer' | 'creative' | 'storage' | 'labs';

export type PoolProvider = 'google' | 'anthropic' | 'openai';

export type ClaudeSubscriptionTier = 'pro' | 'max_5x' | 'max_20x';
export type CodexSubscriptionTier = 'plus' | 'pro';

export interface ExternalSubscriptionConfig {
  claudeEnabled: boolean;
  claudeTier: ClaudeSubscriptionTier;
  codexEnabled: boolean;
  codexTier: CodexSubscriptionTier;
}

export type MeteringKind =
  | 'dual_percent'   // 5h rolling window (%) + weekly ceiling (%)
  | 'numeric_credits' // e.g., Google Flow monthly credits, Top-Up AI credits
  | 'daily_tasks'    // e.g., Jules daily tasks + concurrent slots
  | 'daily_requests' // e.g., Gemini CLI / Code Assist requests/day
  | 'cloud_vault'    // Accumulating 12-month FIFO USD credit tranches
  | 'storage_gb'     // Persistent storage quota (GB / TB)
  | 'entitlement';   // Feature access pool (Labs / Mariner / Genie / Workspace)

export type ResetCadence =
  | 'rolling_5h_weekly'
  | 'weekly_only'
  | 'rolling_24h'
  | 'daily_utc'
  | 'monthly_billing'
  | 'monthly_accumulating_12m'
  | 'pay_as_you_go'
  | 'persistent';

export type SharingScope = 'individual' | 'family_shared';

export type AccentTone = 'blue' | 'emerald' | 'amber' | 'violet' | 'rose';

export interface QuickActionPreset {
  id: string;
  label: string;
  delta: number; // Positive consumes usage / reduces remaining; negative restores
  hint?: string;
}

export interface PoolState {
  id: string;
  name: string;
  shortName: string;
  provider?: PoolProvider;
  subscriptionLabel?: string;
  category: PoolCategory;
  accent: AccentTone;
  metering: MeteringKind;
  cadence: ResetCadence;
  sharing: SharingScope;
  sharingNote: string;
  officialUrl: string;
  officialUrlLabel: string;
  description: string;
  tierHighlight: string;
  includedModels: string[];
  liveCheckPath: string;
  liveSyncSupport: 'official_api' | 'agy_cli' | 'manual_ui';

  // Dual percent metering (0..100 remaining)
  primaryRemainingPct: number;   // 5h rolling remaining % (or weekly if weekly_only)
  weeklyRemainingPct: number;    // Weekly cap remaining %
  rollingWindowHours: number;    // 5 for 5h pools, 24 for rolling 24h, 0 otherwise
  windowStartedAt: string | null; // ISO when current rolling window began
  weeklyAnchorAt: string;        // ISO when current weekly cycle began
  exactPrimaryResetAt?: string | null; // Exact ISO reset timestamp from live agy CLI / screenshot
  exactWeeklyResetAt?: string | null;  // Exact ISO weekly reset timestamp from live agy CLI / screenshot
  lastVerifiedAt?: string | null;      // ISO timestamp of last live-verified sync for this pool
  verifiedSource?:
    | 'google_oauth'
    | 'agy_cli_live'
    | 'agy_cli_paste'
    | 'codex_local_live'
    | 'claude_local_activity'
    | 'screenshot_ocr'
    | 'extension_live'
    | 'gemini_self_audit'
    | 'mcp_bridge'
    | null;
  freshnessState?: 'live' | 'reset_expected' | 'stale' | 'manual';
  observedApiActivityUsd7d?: number;
  recentSessions24h?: number;

  // Numeric metering (used / limit)
  used: number;
  limit: number;
  unit: string; // 'credits' | 'tasks' | 'reqs' | 'GB' | 'USD' | '%'
  secondaryUsed?: number;  // e.g. Jules concurrent active tasks
  secondaryLimit?: number; // e.g. Jules max concurrent slots
  secondaryUnit?: string;

  // Storage breakdown (optional)
  storageBreakdownGb?: {
    drive: number;
    gmail: number;
    photos: number;
    trash?: number;
  };

  // Entitlement items (for Labs & Workspace pool)
  entitlements?: Array<{
    id: string;
    name: string;
    available: boolean;
    note: string;
  }>;

  // Monthly / daily reset tracking
  lastResetAt: string;
  lastUpdatedAt: string;

  // Customization & UX
  visible: boolean;
  customLimitOverride?: number;
  customNotes?: string;
  quickActions: QuickActionPreset[];
}

export interface CreditTranche {
  id: string;
  grantMonth: string; // 'YYYY-MM'
  grantedUsd: number;
  spentUsd: number;
  expiresAt: string; // ISO date
  claimed: boolean;
  source: 'monthly_grant' | 'promo' | 'manual';
  note?: string;
}

export interface UsageLogEntry {
  id: string;
  timestamp: string;
  poolId: string;
  poolName: string;
  label: string;
  delta: number;
  unit: string;
  source:
    | 'quick_action'
    | 'slider'
    | 'csv_import'
    | 'manual'
    | 'auto_reset'
    | 'drive_sync'
    | 'agy_sync'
    | 'screenshot_sync'
    | 'extension_sync'
    | 'gemini_audit'
    | 'mcp_agent';
}

export interface PerkItem {
  id: string;
  title: string;
  description: string;
  category: 'monthly_claim' | 'one_time_activation' | 'family_sharing';
  minTier: PlanTierId;
  estimatedMonthlyValueUsd: number;
  url: string;
  urlLabel: string;
  completed: boolean;
  lastCompletedMonth?: string; // 'YYYY-MM' for recurring monthly claims
  verifiedVia?: 'billing_csv' | 'drive_oauth' | 'self_confirmed' | 'gemini_audit';
  verifiedAt?: string;
  proTip?: string;
}

export interface PlanTierSpec {
  id: PlanTierId;
  name: string;
  shortName: string;
  monthlyPriceUsd: number;
  annualPriceUsd: number | null;
  tagline: string;
  badgeColor: AccentTone;
  geminiMultiplierLabel: string;
  contextWindowLabel: string;
  antigravityCadence: 'weekly_only' | 'rolling_5h_weekly';
  antigravityLabel: string;
  flowMonthlyCredits: number;
  cloudMonthlyCreditUsd: number;
  julesDailyTasks: number;
  julesConcurrentTasks: number;
  notebookLmAudioDailyApprox: number;
  notebookLmMaxSources: number;
  notebookLmMaxNotebooks: number;
  notebookLmCinematicVideo: boolean;
  geminiCliDailyRequests: number;
  storageGb: number;
  youtubePerk: 'none' | 'lite' | 'family';
  healthPremium: boolean;
  homePremium: 'none' | 'standard' | 'premium';
  projectMariner: boolean;
  projectGenie: boolean;
  workspaceAi: boolean;
  estimatedBundleValueUsd: number;
}

export interface CloudMonitoringMetricSummary {
  metricKey: string;
  label: string;
  service: 'generativelanguage.googleapis.com' | 'aiplatform.googleapis.com';
  kind: 'requests' | 'tokens' | 'quota';
  last24hTotal: number;
  last7dTotal: number;
  modelHint?: string;
}

export interface LiveCloudMonitoringSnapshot {
  projectId: string;
  syncedAt: string;
  geminiApiRequests24h: number;
  geminiApiRequests7d: number;
  vertexApiRequests24h: number;
  vertexApiRequests7d: number;
  quotaMetrics: CloudMonitoringMetricSummary[];
  source: 'oauth_live' | 'gcloud_paste' | 'sample';
}

export interface UsageSnapshotPoint {
  timestamp: string;
  agyGemini5h: number;
  agyGeminiWk: number;
  agyPartnerWk: number;
  geminiApp5h: number;
  flowRemaining: number;
  cloudBalanceUsd: number;
  julesUsed?: number;
  flowUsed?: number;
  storageUsedGb?: number;
  cloudSpentUsd?: number;
}

export interface PoolDepletionFlag {
  depleted: boolean;
  note: string;
  flaggedAt: string;
  source: 'mcp_agent' | 'manual' | 'extension';
}

export type ApiBillingMode = 'postpay_gcp' | 'prepay_ai_studio' | 'unknown';

export type ValueDisplayMode = 'usage' | 'api_value';

export interface FamilySeatTracker {
  totalSeats: number; // Max 6 including manager on Google One Family
  filledSeats: number; // Active members including manager (1..6)
  youtubeSeatsFilled: number; // Members actively using YouTube Premium Family
}

export interface GoogleLiveSyncConfig {
  oauthClientId: string;
  gcpProjectId: string;
  connectedEmail: string | null;
  lastDriveSyncAt: string | null;
  lastMonitoringSyncAt: string | null;
  lastCloudSyncAt?: string | null;
  monitoringSnapshot: LiveCloudMonitoringSnapshot | null;
}

export interface AgyLiveSyncConfig {
  bridgeUrl: string;
  lastSyncedAt: string | null;
  lastSource: 'agy_cli_live' | 'agy_cli_paste' | 'screenshot_ocr' | null;
}

export interface DriveSyncConfig {
  oauthClientId: string;
  lastSyncedAt: string | null;
  connectedEmail: string | null;
}

export type ActiveTab = 'overview' | 'next_moves' | 'credits' | 'perks' | 'hub' | 'integrations' | 'advisor';

export type PromptArchetypeId =
  | 'regression_tests'
  | 'fresh_perspective_review'
  | 'ux_finishing_touches'
  | 'scoped_cleanup'
  | 'wip_branch_rescue'
  | 'docs_launch_polish'
  | 'flow_video_visuals'
  | 'api_batch_or_eval'
  | 'notebooklm_briefing';

export type ExecutionTargetId =
  | 'antigravity_gemini'
  | 'antigravity_claude'
  | 'claude_code'
  | 'codex_astra'
  | 'google_flow'
  | 'cloud_api'
  | 'gemini_cli'
  | 'notebooklm'
  | 'gemini_app';

export type DismissReasonId =
  | 'too_generic'
  | 'wrong_agent'
  | 'already_done'
  | 'bad_timing'
  | 'not_relevant';

export type PromptOutcomeKind =
  | 'impression'
  | 'copied'
  | 'edited'
  | 'launched'
  | 'completed'
  | 'snoozed'
  | 'dismissed';

export type EditDistanceBucket = 'untouched' | 'light_tweak' | 'heavy_rewrite';

export interface ProjectSignalItem {
  kind:
    | 'code_without_tests'
    | 'interface_docs_drift'
    | 'subsystem_concentration'
    | 'visual_flow_opportunity'
    | 'stale_wip_branch'
    | 'dirty_working_tree'
    | 'todo_hotspot'
    | 'recent_release_polish'
    | 'github_repo_momentum';
  summary: string;
  confidence: 'high' | 'medium' | 'low';
  files?: string[];
  branch?: string;
  daysSinceChange?: number;
  metricValue?: number;
}

export interface ProjectDecisionItem {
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
  dirtyFilesPreview?: string[];
  keyPoints: string[];
  openDecisions: ProjectDecisionItem[];
}

export interface ProjectDecisionNote {
  resolved: boolean;
  note?: string;
  updatedAt: string;
}

export interface ProjectSignalBundle {
  projectId: string; // Opaque stable hash ID (never a raw local absolute path!)
  name: string;
  source: 'local_git' | 'github';
  language?: string | null;
  homepage?: string | null;
  htmlUrl?: string | null;
  isPublicFacing: boolean;
  lastCommitAt?: string | null;
  lastActiveAgent?: 'codex' | 'claude' | 'antigravity' | 'unknown';
  recentCommitCount7d: number;
  signals: ProjectSignalItem[];
  handoffBrief?: ProjectHandoffBrief;
  scannedAt: string;
}

export interface NextMoveCard {
  id: string;
  fingerprint: string;
  projectId: string;
  projectName: string;
  projectSource: 'local_git' | 'github';
  archetype: PromptArchetypeId;
  archetypeLabel: string;
  title: string;
  estMinutes: number;
  targetAgent: ExecutionTargetId;
  targetAgentLabel: string;
  targetPoolId: string;
  targetPoolName: string;
  targetPoolAccent: AccentTone;
  poolStatusBadge: string;
  resetHint: string;
  timeSensitive: boolean;
  evidenceSummary: string;
  opportunityWhyNow: string;
  deliverable: string;
  verification: string;
  promptText: string;
  handoffBrief: ProjectHandoffBrief;
  safeLaunchCommand?: string | null;
  launchUrl?: string | null;
  launchUrlLabel?: string;
  score: number;
  scoreBreakdown: {
    projectImpact: number;
    evidenceStrength: number;
    agentSuitability: number;
    capacityOpportunity: number;
    learnedPreference: number;
    novelty: number;
  };
  exploration: boolean;
  policyVersion: number;
  generatedAt: string;
}

export interface PromptOutcomeEvent {
  v: 1;
  eventId: string;
  cardId: string;
  fingerprint: string;
  projectId: string;
  projectName: string;
  at: string;
  event: PromptOutcomeKind;
  reason?: DismissReasonId;
  editBucket?: EditDistanceBucket;
  archetype: PromptArchetypeId;
  targetAgent: ExecutionTargetId;
  targetPoolId: string;
  policyVersion: number;
  rank: number;
  exploration: boolean;
}

export interface PlaybookPolicyState {
  version: number;
  updatedAt: string;
  explorationRate: number; // Floor 0.20
  archetypeWeights: Partial<Record<PromptArchetypeId, number>>; // 0.5..1.5
  agentWeights: Partial<Record<ExecutionTargetId, number>>; // 0.5..1.5
  projectArchetypeMultipliers: Record<string, Partial<Record<PromptArchetypeId, number>>>;
  mutedProjectIds: string[];
  cooldownUntilByFingerprint: Record<string, string>; // ISO timestamp
  activeMetaRules: string[];
}

export interface MetaCoachPatchProposal {
  id: string;
  scope: 'global' | string; // 'global' or projectId
  scopeLabel: string;
  kind: 'archetype_weight' | 'agent_weight' | 'project_archetype' | 'meta_rule';
  key: string;
  fromValue?: number;
  toValue?: number;
  ruleText?: string;
  reason: string;
  sampleSize: number;
  meetsSampleGate: boolean;
  confidence: 'high' | 'medium' | 'early';
}

export interface MetaCoachSnapshot {
  version: number;
  savedAt: string;
  summary: string;
  policy: PlaybookPolicyState;
}

export interface MetaCoachReport {
  generatedAt: string;
  policyVersion: number;
  totalEvents: number;
  sessionsObserved: number;
  completedLast7d: number;
  copiedCount: number;
  completedCount: number;
  dismissedCount: number;
  copyToDoneRatePct: number;
  expiringPoolMovesCompleted: number;
  dismissReasonCounts: Record<DismissReasonId, number>;
  proposals: MetaCoachPatchProposal[];
  headline: string;
  meetsMinimumEvidence: boolean;
}

export type CouncilSeatId = 'gemini_neon' | 'codex_astra' | 'claude_opus';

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
  origin: 'core' | 'council_designed' | 'radar_adapted' | 'user_custom';
  goal: string;
  whenToUse: string;
  targetProjectTypes: string[];
  steps: LivingWorkflowStep[];
  learnedNotes: string[];
  changelog: Array<{ version: number; at: string; summary: string }>;
}

export interface LivingWorkflowSnapshot {
  savedAt: string;
  summary: string;
  workflows: LivingWorkflowBlueprint[];
}

export type ToolRadarStatus = 'watching' | 'testing' | 'adopted' | 'dismissed';

export interface EmergingToolEntry {
  id: string;
  name: string;
  provider: 'google' | 'openai' | 'anthropic' | 'ecosystem';
  category: 'model' | 'cli_agent' | 'creative' | 'mcp_skill' | 'workflow_pattern';
  status: ToolRadarStatus;
  summary: string;
  suggestedWorkflowImpact: string;
  replacesOrUpgrades?: string;
  discoveredAt: string;
  discoveredBy: 'built_in' | 'meta_council' | 'user';
  sourceUrl?: string;
}

export interface CouncilWorkflowProposal {
  id: string;
  kind: 'create_workflow' | 'update_workflow' | 'adopt_tool';
  title: string;
  rationale: string;
  proposedBy: CouncilSeatId[];
  targetWorkflowId?: string;
  workflowDraft?: Omit<LivingWorkflowBlueprint, 'version' | 'updatedAt' | 'changelog'>;
  stepPatch?: {
    stepId?: string;
    phase: string;
    preferredAgent: ExecutionTargetId;
    preferredModel: string;
    action: string;
    expectedOutput: string;
  };
  learnedNote?: string;
  toolEntry?: Omit<EmergingToolEntry, 'id' | 'discoveredAt' | 'discoveredBy' | 'status'>;
  applied?: boolean;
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

export interface CouncilSessionRecord {
  id: string;
  ranAt: string;
  focusTopic: string;
  mode: 'live_bridge' | 'gemini_api' | 'local_synthesis';
  includedWebResearch: boolean;
  seats: CouncilSeatTake[];
  consensusSummary: string;
  proposals: CouncilWorkflowProposal[];
}

export type AdvisorEngine = 'gemini_api' | 'antigravity_cli';

export type AdvisorModelId =
  | 'gemini-4-hydrogen'
  | 'gemini-4-argon'
  | 'gemini-4-neon'
  | 'gemini-4-carbon'
  | 'gemini-3.5-flash-lite';

export type AgyAdvisorModelId =
  | 'gemini-4-hydrogen-medium'
  | 'gemini-4-neon-high'
  | 'gemini-4-carbon-medium'
  | 'claude-sonnet-5-5-medium'
  | 'claude-opus-5-5-medium';

export interface AttachedProjectLink {
  id: string;
  url: string;
  hostname: string;
  kind: 'github_repo' | 'web';
  title: string;
  summary?: string;
  language?: string | null;
  status: 'ready' | 'loading' | 'error';
}

export interface GitHubRepoSummary {
  id: number;
  name: string;
  fullName: string;
  description: string | null;
  language: string | null;
  topics: string[];
  stars: number;
  isPrivate: boolean;
  pushedAt: string;
  htmlUrl: string;
  homepage: string | null;
  readmeExcerpt?: string;
  includedInContext: boolean;
}

export interface GitHubContextState {
  username: string;
  lastSyncedAt: string | null;
  repos: GitHubRepoSummary[];
}

export interface AdvisorMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  model?: string;
  engine?: AdvisorEngine;
  attachedUrls?: string[];
  totalTokens?: number;
}

export interface AdvisorConfig {
  engine?: AdvisorEngine;
  model: AdvisorModelId;
  agyModel?: AgyAdvisorModelId;
  rememberApiKeyLocally: boolean;
  savedApiKey: string; // Empty unless user explicitly checks rememberApiKeyLocally
}

export type PoolPressure = 'hot' | 'healthy' | 'cold' | 'inactive';

export type OptimizerPresetId =
  | 'load_balance'
  | 'coding_split'
  | 'flow_creative'
  | 'cloud_burn'
  | 'tier_audit';

export interface RebalanceMove {
  fromPool: string;
  toPool: string;
  taskToShift: string;
  repoTarget?: string;
  whyItUnblocks: string;
  estimatedSavingsOrImpact: string;
}

export interface SplitWorkflowPhase {
  stepNumber: number;
  phaseName: string;
  assignedPool: string;
  toolOrModel: string;
  concreteAction: string;
}

export interface ActionChecklistItem {
  id: string;
  text: string;
  targetPool: string;
  completed: boolean;
}

export interface StructuredOptimizationReport {
  id: string;
  presetId: OptimizerPresetId;
  presetTitle: string;
  generatedAt: string;
  model: string;
  engine?: AdvisorEngine;
  totalTokens?: number;
  isSample?: boolean;
  headlineDiagnosis: string;
  balanceSummary: string;
  rebalanceMoves: RebalanceMove[];
  splitWorkflow: SplitWorkflowPhase[];
  weeklyActionPlan: ActionChecklistItem[];
}

export interface DashboardState {
  schemaVersion: number;
  onboarded: boolean;
  isDemoData?: boolean;
  theme: 'dark' | 'light';
  selectedTier: PlanTierId;
  billingCycle: 'monthly' | 'annual';
  billingDayOfMonth: number; // 1..31
  familySharingEnabled: boolean;
  familyMemberCount: number; // 1..6
  customMonthlyPriceUsd: number | null;
  pools: Record<string, PoolState>;
  poolOrder: string[];
  creditTranches: CreditTranche[];
  usageLogs: UsageLogEntry[];
  perks: PerkItem[];
  hubLastChecked: Record<string, string>; // hubItemId -> ISO timestamp
  driveSyncConfig: DriveSyncConfig;
  googleLiveSync: GoogleLiveSyncConfig;
  agySyncConfig: AgyLiveSyncConfig;
  githubContext: GitHubContextState;
  advisorConfig: AdvisorConfig;
  savedOptimizationReports: StructuredOptimizationReport[];
  usageHistory: UsageSnapshotPoint[];
  poolFlags?: Record<string, PoolDepletionFlag>;
  /** poolId -> ISO time the user cleared that flag locally (tombstone so stale bridge flags aren't re-imported). */
  clearedPoolFlags?: Record<string, string>;
  recipeProgress?: Record<string, Record<string, boolean>>;
  extensionLastSyncedAt?: string | null;
  apiBillingMode?: ApiBillingMode;
  prepayBalanceUsd?: number | null;
  dismissedNoticeIds?: string[];
  familySeats?: FamilySeatTracker;
  valueDisplayMode?: ValueDisplayMode;
  externalSubscriptions?: ExternalSubscriptionConfig;
  localProjectSignals?: ProjectSignalBundle[];
  projectDecisionNotes?: Record<string, ProjectDecisionNote>;
  promptOutcomes?: PromptOutcomeEvent[];
  playbookPolicy?: PlaybookPolicyState;
  playbookSnapshots?: MetaCoachSnapshot[];
  livingWorkflows?: LivingWorkflowBlueprint[];
  workflowSnapshots?: LivingWorkflowSnapshot[];
  toolRadar?: EmergingToolEntry[];
  councilSessions?: CouncilSessionRecord[];
  autoSyncEnabled?: boolean;
  refillAlertsEnabled?: boolean;
  stateUpdatedAt?: string;
}
