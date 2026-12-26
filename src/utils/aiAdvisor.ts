import { PLAN_TIERS, isPoolRetired, isTierAtLeast } from '../data/plans';
import type {
  AdvisorEngine,
  AdvisorModelId,
  AgyAdvisorModelId,
  AttachedProjectLink,
  DashboardState,
  NextMoveCard,
  OptimizerPresetId,
  StructuredOptimizationReport,
} from '../types/dashboard';
import { calculatePlanRoi, computeCreditSummary } from './creditLedger';
import { AntigravityBridgeOfflineError, callGeminiInteraction, getSessionGeminiApiKey, runAntigravityBridgeChat, streamGeminiInteraction } from './geminiClient';
import { parseJsonReply } from './jsonReply';
import { analyzePoolBalance } from './loadBalancer';
import { resolveLocalBridgeBase } from './localBridge';
import { numberIn } from './poolReadings';
import { buildProjectLinksContextBlock, extractUrlsFromText } from './projectsContext';
import { computeNextBillingReset, formatCountdown, formatGb, getPoolResetInfo } from './resetTimers';

export const ADVISOR_MODELS: Array<{ id: AdvisorModelId; label: string; tagline: string }> = [
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', tagline: 'Fast balanced default' },
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon', tagline: 'Frontier coding & workflow' },
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon', tagline: 'Frontier reasoning' },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', tagline: 'Deepest analysis' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', tagline: 'Ultra-fast, lowest cost' },
];

export const AGY_ADVISOR_MODELS: Array<{ id: AgyAdvisorModelId; label: string }> = [
  { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen · AGY Gemini' },
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon High · AGY Gemini' },
  { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon · AGY Gemini' },
  { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 · AGY 3P' },
  { id: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 · AGY 3P' },
];

export const OPTIMIZER_PRESETS: Array<{ id: OptimizerPresetId; title: string; shortLabel: string; tagline: string; instruction: string }> = [
  { id: 'load_balance', title: 'Auto Load-Balance Bottlenecks', shortLabel: 'Load-Balance', tagline: 'Shift work off hot pools onto open sibling pools.', instruction: 'Analyze Hot vs. Cold pool imbalances. Produce 3-4 concrete From->To rebalance moves, a 4-step split workflow, and weekly actions.' },
  { id: 'coding_split', title: 'Split Coding Across Pools', shortLabel: 'Coding Split', tagline: 'Stop draining 100% of AGY Gemini on tasks Codex, AGY 3P, or CLI can run.', instruction: 'Design a developer task-splitting rubric across Antigravity, Codex, Claude Code, Gemini App, and Cloud API.' },
  { id: 'flow_creative', title: 'Unlock Unused Flow & Veo', shortLabel: 'Flow & Veo', tagline: 'Turn idle monthly Flow credits into showcase clips before reset.', instruction: 'Propose concrete Veo 3.1 & Nano Banana 3 deliverables for the user repos with credit estimates.' },
  { id: 'cloud_burn', title: 'Burn Stacking AI Studio Credits', shortLabel: 'Cloud Credits', tagline: 'High-ROI API scripts (Batch, TTS, Lyria, Vision QA) for stacking $.', instruction: 'Propose concrete low-effort Gemini API / Vertex scripts that burn expiring FIFO credits and relieve 5h caps.' },
  { id: 'tier_audit', title: 'Full Plan ROI Audit', shortLabel: 'ROI Audit', tagline: 'Find missed perks & verify optimal subscription tier.', instruction: 'Audit every pool, unclaimed perk, and compute ceiling to advise whether the active plan tier is optimal.' },
];

export function buildAdvisorSystemContext(state: DashboardState, now: Date = new Date(), attachedLinks: AttachedProjectLink[] = []): string {
  const spec = PLAN_TIERS[state.selectedTier];
  const roi = calculatePlanRoi(state, now);
  const vault = computeCreditSummary(state.creditTranches, now);
  const daysToRenewal = Math.max(0, Math.ceil((computeNextBillingReset(state.billingDayOfMonth, now).getTime() - now.getTime()) / 86400_000));
  const poolLines = state.poolOrder
    .map((id) => state.pools[id])
    .filter((p): p is NonNullable<typeof p> => Boolean(p && p.visible) && !isPoolRetired(p.id, now))
    .map((p) => {
      const r = getPoolResetInfo(p, state.billingDayOfMonth, now);
      const rs = r.primaryResetAt ? formatCountdown(r.primaryResetAt.getTime() - now.getTime(), true) : r.primaryLabel;
      if (p.metering === 'dual_percent') return `- ${p.name}: ${p.primaryRemainingPct}% 5h, ${p.weeklyRemainingPct}% wk (reset ${rs})`;
      if (p.metering === 'cloud_vault') return `- ${p.name}: $${vault.activeBalanceUsd.toFixed(0)} active ($${vault.unclaimedUsd.toFixed(0)} unclaimed, $${vault.expiringSoonUsd.toFixed(0)} <60d)`;
      if (p.metering === 'storage_gb') return `- ${p.name}: ${formatGb(p.used)} / ${formatGb(p.limit)}`;
      return `- ${p.name}: ${Math.max(0, p.limit - p.used).toLocaleString()} / ${p.limit.toLocaleString()} ${p.unit} left (${rs})`;
    });

  const repos = (state.githubContext?.repos ?? []).filter((r) => r.includedInContext);
  const repoBlock = repos.length
    ? `\n### Active Repos\n${repos.map((r) => `- ${r.name} (${r.language || 'code'}): ${r.description || 'No description'}${r.readmeExcerpt ? ` | ${r.readmeExcerpt.slice(0, 180)}` : ''}`).join('\n')}`
    : '';
  const unclaimed = state.perks.filter((p) => isTierAtLeast(state.selectedTier, p.minTier) && !p.completed).map((p) => `- ${p.title}`);

  return [
    `You are PoolDeck AI Advisor, a concise personal coach for Google AI, OpenAI Codex, and Claude subscriptions (${now.toISOString().slice(0, 10)}).`,
    `Plan: ${spec.name} ($${roi.effectiveMonthlyCostUsd.toFixed(2)}/mo, resets in ${daysToRenewal}d, ${roi.coveragePct}% realized ROI).`,
    `### Active Pools\n${poolLines.join('\n')}`,
    unclaimed.length ? `### Unclaimed Perks\n${unclaimed.join('\n')}` : '',
    repoBlock,
    buildProjectLinksContextBlock(attachedLinks),
    'Ground recommendations strictly in the user numbers and repos above. Be concise, concrete, and respect pool separation.',
  ].filter(Boolean).join('\n\n');
}

export function buildSmartPromptSuggestions(state: DashboardState, now: Date = new Date()): Array<{ id: string; label: string; prompt: string }> {
  const flow = state.pools['google-flow'];
  const flowLeft = flow ? Math.max(0, flow.limit - flow.used) : 0;
  const vault = computeCreditSummary(state.creditTranches, now);
  return [
    { id: 'flow', label: flowLeft > 0 ? `Use ${flowLeft.toLocaleString()} Flow credits` : 'Where to use Flow?', prompt: `I have ${flowLeft.toLocaleString()} Google Flow credits left. Give 3 concrete Veo / Nano Banana deliverables for my projects.` },
    ...(vault.activeBalanceUsd >= 10 || vault.expiringSoonUsd > 0 ? [{ id: 'cloud', label: `Use $${vault.activeBalanceUsd.toFixed(0)} Cloud credits`, prompt: `I have $${vault.activeBalanceUsd.toFixed(0)} in stacked AI Studio credits ($${vault.expiringSoonUsd.toFixed(0)} expiring <60d). Suggest 3 high-ROI API workflows.` }] : []),
    { id: 'balance', label: 'Rebalance hot vs cold pools', prompt: 'Analyze my hot vs cold pools across Google AI, Codex, and Claude and propose a concrete weekly split.' },
  ];
}

export async function runAdvisorChatTurn(options: {
  engine: AdvisorEngine;
  apiKey: string;
  bridgeUrl?: string;
  model: AdvisorModelId;
  agyModel: AgyAdvisorModelId;
  userMessage: string;
  systemInstruction: string;
  previousInteractionId?: string | null;
  agyConversationId?: string | null;
  enableUrlContext?: boolean;
  onDelta: (chunk: string) => void;
}): Promise<{ fullText: string; interactionId?: string | null; conversationId?: string | null; modelLabel: string; totalTokens?: number }> {
  if (options.engine === 'antigravity_cli') {
    const res = await runAntigravityBridgeChat({
      bridgeUrl: options.bridgeUrl,
      model: options.agyModel,
      prompt: options.userMessage,
      systemInstruction: options.systemInstruction,
      conversationId: options.agyConversationId,
    });
    return { fullText: res.fullText, conversationId: res.conversationId, modelLabel: `Antigravity · ${res.model}`, totalTokens: res.totalTokens };
  }
  const res = await streamGeminiInteraction({
    apiKey: options.apiKey,
    model: options.model,
    userMessage: options.userMessage,
    systemInstruction: options.systemInstruction,
    previousInteractionId: options.previousInteractionId,
    enableUrlContext: options.enableUrlContext || extractUrlsFromText(options.userMessage).length > 0,
    onDelta: options.onDelta,
  });
  return { fullText: res.fullText, interactionId: res.interactionId, modelLabel: options.model, totalTokens: res.totalTokens };
}

const REPORT_SCHEMA = {
  type: 'object',
  properties: {
    headlineDiagnosis: { type: 'string' },
    balanceSummary: { type: 'string' },
    rebalanceMoves: { type: 'array', items: { type: 'object', properties: { fromPool: { type: 'string' }, toPool: { type: 'string' }, taskToShift: { type: 'string' }, repoTarget: { type: 'string' }, whyItUnblocks: { type: 'string' }, estimatedSavingsOrImpact: { type: 'string' } }, required: ['fromPool', 'toPool', 'taskToShift', 'whyItUnblocks', 'estimatedSavingsOrImpact'] } },
    splitWorkflow: { type: 'array', items: { type: 'object', properties: { stepNumber: { type: 'integer' }, phaseName: { type: 'string' }, assignedPool: { type: 'string' }, toolOrModel: { type: 'string' }, concreteAction: { type: 'string' } }, required: ['stepNumber', 'phaseName', 'assignedPool', 'toolOrModel', 'concreteAction'] } },
    weeklyActionPlan: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, targetPool: { type: 'string' } }, required: ['text', 'targetPool'] } },
  },
  required: ['headlineDiagnosis', 'balanceSummary', 'rebalanceMoves', 'splitWorkflow', 'weeklyActionPlan'],
};

export function parseStructuredReportJson(rawText: string, meta: { presetId: OptimizerPresetId; presetTitle: string; model: string; engine?: AdvisorEngine; totalTokens?: number; now?: Date }): StructuredOptimizationReport {
  const obj = parseJsonReply(rawText);
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')) : []);
  return {
    id: `opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    presetId: meta.presetId,
    presetTitle: meta.presetTitle,
    generatedAt: (meta.now ?? new Date()).toISOString(),
    model: meta.model,
    engine: meta.engine,
    totalTokens: meta.totalTokens,
    headlineDiagnosis: String(obj.headlineDiagnosis ?? 'Optimization plan generated.'),
    balanceSummary: String(obj.balanceSummary ?? ''),
    rebalanceMoves: arr(obj.rebalanceMoves).map((m) => ({ fromPool: String(m.fromPool ?? ''), toPool: String(m.toPool ?? ''), taskToShift: String(m.taskToShift ?? ''), repoTarget: m.repoTarget ? String(m.repoTarget) : undefined, whyItUnblocks: String(m.whyItUnblocks ?? ''), estimatedSavingsOrImpact: String(m.estimatedSavingsOrImpact ?? '') })).filter((m) => m.taskToShift),
    splitWorkflow: arr(obj.splitWorkflow).map((w, i) => ({ stepNumber: typeof w.stepNumber === 'number' ? w.stepNumber : i + 1, phaseName: String(w.phaseName ?? `Phase ${i + 1}`), assignedPool: String(w.assignedPool ?? ''), toolOrModel: String(w.toolOrModel ?? ''), concreteAction: String(w.concreteAction ?? '') })).filter((w) => w.concreteAction),
    weeklyActionPlan: arr(obj.weeklyActionPlan).map((a, i) => ({ id: `act-${Date.now()}-${i}`, text: String(a.text ?? ''), targetPool: String(a.targetPool ?? 'Plan'), completed: false })).filter((a) => a.text),
  };
}

export async function runStructuredOptimizerPreset(options: {
  presetId: OptimizerPresetId;
  state: DashboardState;
  customGoal?: string;
  attachedLinks?: AttachedProjectLink[];
  apiKey?: string;
}): Promise<StructuredOptimizationReport> {
  const preset = OPTIMIZER_PRESETS.find((p) => p.id === options.presetId) ?? OPTIMIZER_PRESETS[0];
  const now = new Date();
  const bal = analyzePoolBalance(options.state, now);
  const sys = buildAdvisorSystemContext(options.state, now, options.attachedLinks ?? []);
  const prompt = `Balance Score: ${bal.balanceScore}/100 (${bal.scoreLabel}). ${preset.instruction}${options.customGoal ? ` Goal: ${options.customGoal}` : ''}\nReturn valid JSON matching the schema.`;
  const adv = options.state.advisorConfig;

  if (adv.engine === 'antigravity_cli') {
    const res = await runAntigravityBridgeChat({ bridgeUrl: options.state.agySyncConfig?.bridgeUrl, model: adv.agyModel, prompt, systemInstruction: sys, jsonSchema: REPORT_SCHEMA });
    return parseStructuredReportJson(res.fullText, { presetId: preset.id, presetTitle: preset.title, model: `Antigravity · ${res.model}`, engine: 'antigravity_cli', totalTokens: res.totalTokens, now });
  }
  const key = options.apiKey || getSessionGeminiApiKey() || adv.savedApiKey;
  const res = await callGeminiInteraction({ apiKey: key, model: adv.model, input: prompt, systemInstruction: sys, jsonSchema: REPORT_SCHEMA, enableUrlContext: (options.attachedLinks?.length ?? 0) > 0 });
  return parseStructuredReportJson(res.outputText, { presetId: preset.id, presetTitle: preset.title, model: adv.model, engine: 'gemini_api', totalTokens: res.totalTokens, now });
}

export class PaidFallbackConfirmationRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaidFallbackConfirmationRequiredError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface PolishNextMoveCardsOptions {
  /**
   * Explicitly opt in to using the paid Gemini API when the local Antigravity
   * bridge is unreachable. Defaults to `false` so PoolDeck never bills silently.
   */
  allowPaidFallback?: boolean;
}

export async function polishTopNextMoveCards(
  cards: NextMoveCard[],
  state: DashboardState,
  options?: PolishNextMoveCardsOptions
): Promise<{ engine: 'antigravity_bridge' | 'gemini_api'; updates: Record<string, { title?: string; promptText?: string; whyNow?: string }> }> {
  const top = cards.slice(0, 3);
  const payload = top.map((c) => ({ id: c.id, projectName: c.projectName, title: c.title, promptText: c.promptText, deliverable: c.deliverable }));
  const prompt = `Tighten these PoolDeck Next Move prompt cards so each prompt is crisp, concrete, and ready to paste. Return JSON { "cards": [{ "id": "...", "title": "...", "whyNow": "...", "promptText": "..." }] }.\n${JSON.stringify(payload)}`;
  const textOf = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
  const parseUpdates = (txt: string) => {
    const { cards: polished } = parseJsonReply(txt);
    const updates: Record<string, { title?: string; promptText?: string; whyNow?: string }> = {};
    for (const c of (Array.isArray(polished) ? polished : []) as Array<Record<string, unknown> | null>) {
      if (c && top.some((card) => card.id === c.id)) updates[String(c.id)] = { title: textOf(c.title), whyNow: textOf(c.whyNow), promptText: textOf(c.promptText) };
    }
    if (Object.keys(updates).length === 0) throw new Error('The reply did not contain any of your cards.');
    return updates;
  };

  let bridgeProblem = 'Start the local bridge (`npm run agy-bridge`) to polish prompts.';
  if (resolveLocalBridgeBase(state.agySyncConfig?.bridgeUrl)) {
    let bridgeRes: Awaited<ReturnType<typeof runAntigravityBridgeChat>> | null = null;
    try {
      bridgeRes = await runAntigravityBridgeChat({
        bridgeUrl: state.agySyncConfig?.bridgeUrl,
        model: state.advisorConfig?.agyModel ?? 'gemini-4-hydrogen-medium',
        prompt,
      });
    } catch (err) {
      if (!(err instanceof AntigravityBridgeOfflineError)) throw err;
      bridgeProblem = err.message;
    }
    if (bridgeRes) {
      return { engine: 'antigravity_bridge', updates: parseUpdates(bridgeRes.fullText) };
    }
  } else {
    bridgeProblem = 'Local bridge URL must point to http://127.0.0.1 or http://localhost.';
  }

  if (state.advisorConfig?.engine === 'antigravity_cli') {
    throw new Error(`${bridgeProblem} Paid Gemini API fallback is disabled while Antigravity CLI is selected.`);
  }

  const key = (getSessionGeminiApiKey() || state.advisorConfig?.savedApiKey || '').trim();
  if (!key) throw new Error(`${bridgeProblem} You can also enter a Gemini API key in AI Optimizer.`);

  if (!options?.allowPaidFallback) {
    throw new PaidFallbackConfirmationRequiredError(
      `${bridgeProblem} Confirm if you want to spend paid Gemini API credits instead.`
    );
  }

  const res = await callGeminiInteraction({ apiKey: key, model: state.advisorConfig?.model ?? 'gemini-4-hydrogen', input: prompt });
  return { engine: 'gemini_api', updates: parseUpdates(res.outputText) };
}

export interface ScreenshotPoolUpdate {
  poolId: 'antigravity' | 'antigravity-partner' | 'gemini-app' | 'google-flow' | 'notebooklm' | 'jules' | 'gemini-cli' | 'google-one-storage';
  primaryRemainingPct?: number;
  weeklyRemainingPct?: number;
  primaryResetMinutes?: number;
  weeklyResetHours?: number;
  used?: number;
  limit?: number;
}

export interface ScreenshotSyncResult {
  detectedScreen: string;
  summary: string;
  updates: ScreenshotPoolUpdate[];
  syncedAt: string;
}

const SCREENSHOT_POOLS = ['antigravity', 'antigravity-partner', 'gemini-app', 'google-flow', 'notebooklm', 'jules', 'gemini-cli', 'google-one-storage'] as const;
const WEEK_HOURS = 7 * 24;

/** Keeps the numbers that can be true. A model that misreads a screenshot returns nulls and impossible values. */
function readScreenshotUpdate(raw: Record<string, unknown> | null): ScreenshotPoolUpdate | null {
  const poolId = SCREENSHOT_POOLS.find((id) => id === raw?.poolId);
  if (!raw || !poolId) return null;
  const measured = {
    primaryRemainingPct: numberIn(raw.primaryRemainingPct, 0, 100),
    weeklyRemainingPct: numberIn(raw.weeklyRemainingPct, 0, 100),
    used: numberIn(raw.used, 0, 1_000_000),
  };
  if (Object.values(measured).every((v) => v === undefined)) return null;
  return {
    poolId,
    ...measured,
    limit: numberIn(raw.limit, 1, 1_000_000),
    primaryResetMinutes: numberIn(raw.primaryResetMinutes, 0, WEEK_HOURS * 60),
    weeklyResetHours: numberIn(raw.weeklyResetHours, 0, WEEK_HOURS),
  };
}

export async function extractUsageFromScreenshot(options: { apiKey: string; file: File; model?: AdvisorModelId }): Promise<ScreenshotSyncResult> {
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('Failed to read screenshot.'));
    reader.readAsDataURL(options.file);
  });
  const schema = {
    type: 'object',
    properties: {
      detectedScreen: { type: 'string' },
      summary: { type: 'string' },
      updates: { type: 'array', items: { type: 'object', properties: { poolId: { type: 'string' }, primaryRemainingPct: { type: 'number' }, weeklyRemainingPct: { type: 'number' }, primaryResetMinutes: { type: 'number' }, weeklyResetHours: { type: 'number' }, used: { type: 'number' }, limit: { type: 'number' } }, required: ['poolId'] } },
    },
    required: ['detectedScreen', 'summary', 'updates'],
  };
  const res = await callGeminiInteraction({
    apiKey: options.apiKey,
    model: options.model ?? 'gemini-4-hydrogen',
    input: [
      { type: 'text', text: 'Extract exact Google AI subscription remaining % or credit balances from this screenshot. Map Antigravity Gemini -> antigravity, Antigravity Claude/GPT -> antigravity-partner, Gemini App -> gemini-app, Flow -> google-flow, Storage -> google-one-storage (GB). Return strictly JSON.' },
      { type: 'image', data: base64, mime_type: options.file.type || 'image/png' },
    ],
    jsonSchema: schema,
  });
  const parsed = parseJsonReply(res.outputText);
  const updates = (Array.isArray(parsed.updates) ? parsed.updates : []).map(readScreenshotUpdate).filter((u): u is ScreenshotPoolUpdate => u !== null);
  if (updates.length === 0) throw new Error('No Google AI usage metrics detected in that screenshot.');
  return {
    detectedScreen: String(parsed.detectedScreen || 'Usage Screenshot'),
    summary: String(parsed.summary || `Extracted ${updates.length} pool(s).`),
    updates,
    syncedAt: new Date().toISOString(),
  };
}
