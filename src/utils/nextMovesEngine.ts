import type { DashboardState, ExecutionTargetId, NextMoveCard, PoolProvider, ProjectSignal, ProjectSignalBundle, PromptMoveArchetype } from '../types/dashboard';
import { computeCreditSummary } from './creditLedger';
import { buildMergedProjectSignalBundles } from './projectsContext';

export interface ExecutionTargetSpec {
  id: ExecutionTargetId;
  label: string;
  poolId: string;
  provider: PoolProvider;
  safeLaunchCommand: string;
  openUrl: string;
}

export const EXECUTION_TARGETS: Record<ExecutionTargetId, ExecutionTargetSpec> = {
  antigravity_gemini: { id: 'antigravity_gemini', label: 'Antigravity · Gemini 4', poolId: 'antigravity', provider: 'google', safeLaunchCommand: 'agy --model gemini-4-neon-high', openUrl: 'https://antigravity.google/' },
  antigravity_claude: { id: 'antigravity_claude', label: 'Antigravity · Claude/GPT 3P', poolId: 'antigravity-partner', provider: 'google', safeLaunchCommand: 'agy --model claude-sonnet-5-5-high', openUrl: 'https://antigravity.google/' },
  codex_astra: { id: 'codex_astra', label: 'OpenAI Codex · GPT-6.3-Astra', poolId: 'openai-codex', provider: 'openai', safeLaunchCommand: 'codex -m gpt-6.3-astra', openUrl: 'https://chatgpt.com/codex' },
  claude_code: { id: 'claude_code', label: 'Claude Code · Anthropic', poolId: 'claude-code', provider: 'anthropic', safeLaunchCommand: 'claude', openUrl: 'https://claude.ai/' },
  grok_build: { id: 'grok_build', label: 'xAI Grok · Grok Build (4.7)', poolId: 'xai-grok', provider: 'xai', safeLaunchCommand: 'grok', openUrl: 'https://grok.com/' },
  google_flow: { id: 'google_flow', label: 'Google Flow · Veo / Nano Banana', poolId: 'google-flow', provider: 'google', safeLaunchCommand: 'open https://labs.google/fx/tools/flow', openUrl: 'https://labs.google/fx/tools/flow' },
  google_colab: { id: 'google_colab', label: 'Google Colab GPU (colab-mcp)', poolId: 'google-colab', provider: 'google', safeLaunchCommand: 'open https://colab.research.google.com/', openUrl: 'https://colab.research.google.com/' },
  cloud_api: { id: 'cloud_api', label: 'AI Studio / Cloud Credits', poolId: 'cloud-credits', provider: 'google', safeLaunchCommand: 'open https://aistudio.google.com/', openUrl: 'https://aistudio.google.com/' },
  gemini_cli: { id: 'gemini_cli', label: 'Gemini CLI', poolId: 'gemini-cli', provider: 'google', safeLaunchCommand: 'gemini', openUrl: 'https://github.com/google-gemini/gemini-cli' },
  notebooklm: { id: 'notebooklm', label: 'NotebookLM', poolId: 'notebooklm', provider: 'google', safeLaunchCommand: 'open https://notebooklm.google.com/', openUrl: 'https://notebooklm.google.com/' },
  gemini_app: { id: 'gemini_app', label: 'Gemini App (1M Context)', poolId: 'gemini-app', provider: 'google', safeLaunchCommand: 'open https://gemini.google.com/app', openUrl: 'https://gemini.google.com/app' },
};

export interface PoolRoutingHealth {
  eligible: boolean;
  surplusScore: number;
  statusBadge: string;
  weeklyPct: number;
  reasonIfIneligible?: string;
}

export function evaluatePoolForPromptRouting(targetId: ExecutionTargetId, state: DashboardState, now: Date = new Date()): PoolRoutingHealth {
  const spec = EXECUTION_TARGETS[targetId];
  const pool = state.pools[spec.poolId];
  if (targetId === 'codex_astra' && !state.externalSubscriptions?.codexEnabled) {
    return { eligible: false, surplusScore: -100, statusBadge: 'Codex off', weeklyPct: 0, reasonIfIneligible: 'Codex subscription disabled' };
  }
  if (targetId === 'claude_code' && !state.externalSubscriptions?.claudeEnabled) {
    return { eligible: false, surplusScore: -100, statusBadge: 'Claude off', weeklyPct: 0, reasonIfIneligible: 'Claude subscription disabled' };
  }
  if (targetId === 'grok_build' && !state.externalSubscriptions?.grokEnabled) {
    return { eligible: false, surplusScore: -100, statusBadge: 'Grok off', weeklyPct: 0, reasonIfIneligible: 'Grok subscription disabled' };
  }
  if (!pool || !pool.visible) return { eligible: false, surplusScore: -100, statusBadge: 'Hidden', weeklyPct: 0, reasonIfIneligible: 'Pool hidden' };
  if (state.poolFlags?.[pool.id]?.depleted) return { eligible: false, surplusScore: -100, statusBadge: 'Depleted', weeklyPct: 0, reasonIfIneligible: 'Flagged depleted' };

  if (pool.metering === 'dual_percent') {
    if (pool.cadence === 'weekly_only') {
      const eligible = pool.weeklyRemainingPct >= 10;
      return { eligible, surplusScore: pool.weeklyRemainingPct, statusBadge: `${pool.weeklyRemainingPct}% wk`, weeklyPct: pool.weeklyRemainingPct, reasonIfIneligible: eligible ? undefined : 'Low headroom' };
    }
    const eff = Math.min(pool.primaryRemainingPct, pool.weeklyRemainingPct);
    const eligible = eff >= 10;
    return { eligible, surplusScore: Math.round(pool.weeklyRemainingPct * 0.65 + pool.primaryRemainingPct * 0.35), statusBadge: `${pool.primaryRemainingPct}% 5h · ${pool.weeklyRemainingPct}% wk`, weeklyPct: pool.weeklyRemainingPct, reasonIfIneligible: eligible ? undefined : 'Low headroom' };
  }
  if (pool.metering === 'cloud_vault') {
    const v = computeCreditSummary(state.creditTranches, now);
    const eligible = v.activeBalanceUsd >= 2;
    return { eligible, surplusScore: Math.min(100, Math.round(v.activeBalanceUsd)), statusBadge: `$${v.activeBalanceUsd.toFixed(0)} stacked`, weeklyPct: eligible ? 90 : 0, reasonIfIneligible: eligible ? undefined : 'No active credits' };
  }
  const left = Math.max(0, pool.limit - pool.used);
  const pct = pool.limit > 0 ? Math.round((left / pool.limit) * 100) : 0;
  return { eligible: pct >= 10, surplusScore: pct, statusBadge: `${left.toLocaleString()} ${pool.unit} left`, weeklyPct: pct, reasonIfIneligible: pct >= 10 ? undefined : 'Pool low' };
}

function pickBestTarget(order: ExecutionTargetId[], state: DashboardState, now: Date): { target: ExecutionTargetSpec; health: PoolRoutingHealth } | null {
  let best: { target: ExecutionTargetSpec; health: PoolRoutingHealth; rank: number } | null = null;
  for (let i = 0; i < order.length; i++) {
    const h = evaluatePoolForPromptRouting(order[i], state, now);
    if (!h.eligible) continue;
    const rank = h.surplusScore - i * 8;
    if (!best || rank > best.rank) best = { target: EXECUTION_TARGETS[order[i]], health: h, rank };
  }
  return best ? { target: best.target, health: best.health } : null;
}

function mapSignalToMove(proj: ProjectSignalBundle, sig: ProjectSignal, state: DashboardState, now: Date): Omit<NextMoveCard, 'score' | 'exploration'> | null {
  const filesStr = (sig.files ?? []).slice(0, 4).join(', ') || proj.name;
  let archetype: PromptMoveArchetype = 'scoped_cleanup';
  let title = `Clean up recent work in ${proj.name}`;
  let deliverable = 'Verified cleanup commit + passing tests';
  let promptText = `Inspect ${filesStr} in ${proj.name}. Complete scoped cleanup and run tests to verify zero regressions.`;
  let order: ExecutionTargetId[] = ['antigravity_gemini', 'codex_astra', 'antigravity_claude', 'grok_build', 'claude_code'];
  let estMin = 15;

  if (sig.kind === 'visual_flow_opportunity') {
    archetype = 'flow_video_visuals';
    title = `Cut a Flow Veo showcase pack for ${proj.name}`;
    deliverable = '2–3 1080p Veo clips + hero thumbnail PNGs';
    promptText = `Using Google Flow credits, generate 2-3 crisp 1080p Veo 3.1 showcase clips and Nano Banana 3 hero visuals highlighting recent UI updates in ${proj.name} (${filesStr}).`;
    order = ['google_flow', 'gemini_app'];
    estMin = 20;
  } else if (sig.kind === 'subsystem_concentration') {
    archetype = 'fresh_perspective_review';
    title = `Fresh-perspective audit of ${proj.name}`;
    deliverable = 'Edge-case audit + surgical fixes';
    promptText = `Audit concentrated recent edits in ${proj.name} (${filesStr}) from a fresh perspective. Identify subtle bugs, race conditions, and simplification opportunities.`;
    order = ['codex_astra', 'antigravity_claude', 'grok_build', 'claude_code', 'antigravity_gemini'];
    estMin = 20;
  } else if (sig.kind === 'code_without_tests') {
    archetype = 'regression_tests';
    title = `Add regression tests for ${proj.name}`;
    deliverable = 'Passing unit/integration test suite';
    promptText = `Write targeted unit/integration tests covering recently modified files in ${proj.name}: ${filesStr}. Run the test suite and verify all assertions pass.`;
    order = ['codex_astra', 'antigravity_claude', 'grok_build', 'antigravity_gemini', 'claude_code'];
    estMin = 15;
  } else if (sig.kind === 'stale_wip_branch') {
    archetype = 'wip_branch_rescue';
    title = `Triage idle branch "${sig.branch}" in ${proj.name}`;
    deliverable = 'Merge, cherry-pick, or archive decision';
    promptText = `Inspect git diff between main and branch "${sig.branch}" (idle ${sig.daysSinceChange ?? 10}d) in ${proj.name}. Summarize what is worth rescuing and propose clean next steps.`;
    order = ['antigravity_claude', 'codex_astra', 'grok_build', 'claude_code', 'antigravity_gemini'];
    estMin = 10;
  } else if (sig.kind === 'interface_docs_drift') {
    archetype = 'docs_launch_polish';
    title = `Sync README & docs in ${proj.name}`;
    deliverable = 'Updated concise README/docs';
    promptText = `Compare recent changes in ${filesStr} against README/docs in ${proj.name} and update stale usage notes concisely.`;
    order = ['antigravity_gemini', 'gemini_cli', 'claude_code'];
    estMin = 10;
  } else if (sig.kind === 'recent_release_polish') {
    archetype = 'finishing_touches';
    title = `Polish recent milestone in ${proj.name}`;
    deliverable = 'Polished UX & edge-case pass';
    promptText = `Review recent commits in ${proj.name} (${filesStr}) for UX polish, error states, and quick performance wins.`;
    order = ['claude_code', 'antigravity_claude', 'antigravity_gemini'];
    estMin = 15;
  }

  const picked = pickBestTarget(order, state, now);
  if (!picked) return null;
  const fp = `${proj.projectId}:${archetype}:${sig.kind}`;
  return {
    id: `move-${fp}`,
    fingerprint: fp,
    projectId: proj.projectId,
    projectName: proj.name,
    archetype,
    title,
    whyNow: `${sig.summary} Routed to ${picked.target.label} (${picked.health.statusBadge}).`,
    evidence: [sig.summary, ...(sig.files?.length ? [`Files: ${filesStr}`] : [])],
    targetAgent: picked.target.id,
    targetAgentLabel: picked.target.label,
    targetPoolId: picked.target.poolId,
    targetPoolStatus: picked.health.statusBadge,
    targetProvider: picked.target.provider,
    launchHint: picked.target.safeLaunchCommand,
    safeLaunchCommand: picked.target.safeLaunchCommand,
    promptText,
    deliverable,
    estimatedMinutes: estMin,
    handoffBrief: proj.handoffBrief,
    openUrl: picked.target.openUrl,
  };
}

export interface NextMovesResult {
  topCards: NextMoveCard[];
  moreCards: NextMoveCard[];
  cards: NextMoveCard[];
  projectCount: number;
}

export function generateNextMoveCards(state: DashboardState, now: Date = new Date()): NextMovesResult {
  const projects = buildMergedProjectSignalBundles(state, now);
  const policy = state.playbookPolicy;
  const muted = new Set(policy?.mutedProjectIds ?? []);
  const cooldowns = policy?.cooldownUntilByFingerprint ?? {};
  const nowMs = now.getTime();

  const all: NextMoveCard[] = [];
  for (const proj of projects) {
    if (muted.has(proj.projectId)) continue;
    for (const sig of proj.signals) {
      const base = mapSignalToMove(proj, sig, state, now);
      if (!base) continue;
      const cd = cooldowns[base.fingerprint];
      if (cd && Date.parse(cd) > nowMs) continue;
      const archW = policy?.archetypeWeights?.[base.archetype] ?? 1.0;
      const agW = policy?.agentWeights?.[base.targetAgent] ?? 1.0;
      const confBase = sig.confidence === 'high' ? 84 : sig.confidence === 'medium' ? 72 : 60;
      const health = evaluatePoolForPromptRouting(base.targetAgent, state, now);
      const score = Math.round((confBase + health.surplusScore * 0.25) * archW * agW);
      const exploration = base.archetype === 'flow_video_visuals' || base.archetype === 'wip_branch_rescue' || base.archetype === 'finishing_touches' || sig.confidence !== 'high';
      all.push({ ...base, score, exploration });
    }
  }

  all.sort((a, b) => b.score - a.score);
  const topCards: NextMoveCard[] = [];
  const isLeft = (c: NextMoveCard) => !topCards.some((top) => top.id === c.id);
  const usedProj = new Set<string>();
  for (const c of all) {
    if (topCards.length >= 2) break;
    if (usedProj.has(c.projectId) && projects.length >= 2) continue;
    topCards.push(c);
    usedProj.add(c.projectId);
  }
  const exploreCand = all.find((c) => isLeft(c) && c.exploration) ?? all.find(isLeft);
  if (exploreCand) topCards.push({ ...exploreCand, exploration: true });
  for (const c of all) if (topCards.length < 3 && isLeft(c)) topCards.push(c);
  if (topCards.length > 0 && !topCards.some((c) => c.exploration)) {
    topCards[topCards.length - 1] = { ...topCards[topCards.length - 1], exploration: true };
  }

  const moreCards = all.filter(isLeft).slice(0, 9);
  return { topCards, moreCards, cards: [...topCards, ...moreCards], projectCount: projects.length };
}
