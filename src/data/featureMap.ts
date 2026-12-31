import { isTierAtLeast } from './plans';
import type { DashboardState, PlanTierId, PoolState } from '../types/dashboard';
import { computeCreditSummary } from '../utils/creditLedger';

export interface FeatureRoute { poolId: string; surfaceName: string; costHint: string; recommended?: boolean; }
export interface FeatureRoutingEntry { id: string; name: string; aliases: string[]; minTier: PlanTierId; summary: string; routes: FeatureRoute[]; }

const ROWS: Array<[string, string, string[], PlanTierId, string, FeatureRoute[]]> = [
  ['nano-banana-3', 'Nano Banana 3 (Image Gen)', ['nano banana 3', 'image', 'icon', 'sprite', 'thumbnail', 'banana', 'whisk'], 'free', 'Generates icons, thumbnails & layered art.', [
    { poolId: 'gemini-app', surfaceName: 'Gemini App & Web', costHint: 'Draws from 5h Gemini App pool' },
    { poolId: 'google-flow', surfaceName: 'Google Flow Studio', costHint: 'Monthly Flow credits (protects 5h cap)', recommended: true },
    { poolId: 'cloud-credits', surfaceName: 'Gemini Image API', costHint: 'Draws from stacked $ Cloud credits' },
  ]],
  ['veo-video', 'Veo 3.1 / Omni Video', ['veo', 'video', 'clip', 'trailer', 'reel', 'omni'], 'ai_plus', 'Generates & edits 1080p cinema clips.', [
    { poolId: 'google-flow', surfaceName: 'Google Flow · Veo 3.1', costHint: '20–100 Flow credits / clip', recommended: true },

  ]],
  ['claude-partner', 'Claude, GPT & Grok Coding', ['claude', 'opus', 'sonnet', 'gpt', 'codex', 'grok', 'grok build', 'review'], 'ai_pro', 'Partner models on separate AGY 3P, Codex, Claude Code & xAI Grok pools.', [
    { poolId: 'antigravity-partner', surfaceName: 'Antigravity 3P (Claude/GPT)', costHint: 'Separate AGY 3P weekly bucket', recommended: true },
    { poolId: 'openai-codex', surfaceName: 'OpenAI Codex (GPT-6.3-Astra)', costHint: 'Separate ChatGPT weekly bucket' },
    { poolId: 'claude-code', surfaceName: 'Claude Code Direct', costHint: 'Separate Anthropic 5h/7d pool' },
    { poolId: 'xai-grok', surfaceName: 'xAI Grok Build (Grok 4.7)', costHint: 'Shared weekly xAI Grok pool' },
  ]],
  ['agentic-coding', 'Antigravity Gemini Coding', ['code', 'unit test', 'write tests', 'refactor', 'bug', 'antigravity', 'neon', 'hydrogen'], 'free', 'Multi-file coding, architecture & browser QA.', [
    { poolId: 'antigravity', surfaceName: 'Antigravity (Gemini 4)', costHint: '5h + Weekly AGY Gemini pool', recommended: true },
    { poolId: 'gemini-cli', surfaceName: 'Gemini CLI', costHint: 'Daily UTC request budget' },
  ]],
  ['deep-research', 'Deep Research & Synthesis', ['deep research', 'research', 'report', 'podcast', 'notebook'], 'free', 'Long-horizon web research & grounded audio briefs.', [
    { poolId: 'gemini-app', surfaceName: 'Gemini App Deep Research', costHint: 'Individual 5h Gemini App pool', recommended: true },
    { poolId: 'notebooklm', surfaceName: 'NotebookLM Audio Overview', costHint: 'Separate daily NotebookLM pool' },
  ]],
  ['project-genie', 'Project Genie 4 Interactive Worlds', ['genie 4', 'genie', 'world', 'mariner', 'labs'], 'ai_ultra_5x', 'Real-time 24fps interactive world simulation & Mariner web agent.', [
    { poolId: 'labs-workspace', surfaceName: 'Google Labs (Ultra)', costHint: 'Included entitlement on Ultra 5x/20x', recommended: true },
  ]],
  ['gpu-offload', 'Cloud GPU Offload (Colab MCP)', ['colab', 'gpu', 'blender', 'whisper', 'ocr', '3d'], 'ai_pro', 'Heavy CUDA, Blender 3D, Whisper QA & 4K renders.', [
    { poolId: 'google-colab', surfaceName: 'Google Colab via colab-mcp', costHint: '90-day rollover Compute Units', recommended: true },
    { poolId: 'cloud-credits', surfaceName: 'Vertex AI / Gemini Batch API', costHint: '50%-off async via Cloud credits' },
  ]],
];

export const FEATURE_ROUTING_MAP: FeatureRoutingEntry[] = ROWS.map(([id, name, aliases, minTier, summary, routes]) => ({ id, name, aliases, minTier, summary, routes }));

export function searchFeatures(query: string): FeatureRoutingEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return FEATURE_ROUTING_MAP;
  return FEATURE_ROUTING_MAP.filter((f) =>
    f.name.toLowerCase().includes(q) || f.summary.toLowerCase().includes(q) || f.aliases.some((a) => a.includes(q) || q.includes(a))
  );
}

export interface TaskRouteOption { poolId: string; poolName: string; surfaceName: string; statusText: string; score: number; recommended: boolean; officialUrl: string; }

type RoutingInput = Pick<DashboardState, 'pools' | 'poolFlags' | 'creditTranches' | 'selectedTier'>;

/** Pools of the plan that can do this, the one with the most room first. */
export function rankFeaturePools(feature: FeatureRoutingEntry, state: RoutingInput, now: Date = new Date()): TaskRouteOption[] {
  const vault = computeCreditSummary(state.creditTranches, now);
  return feature.routes
    .map((r, idx): TaskRouteOption | null => {
      const pool: PoolState | undefined = state.pools[r.poolId];
      if (!pool || !pool.visible || !isTierAtLeast(state.selectedTier, feature.minTier)) return null;
      if (state.poolFlags?.[pool.id]?.depleted) return null;
      if (feature.id === 'veo-video' && pool.limit - pool.used < 20) return null;
      let remPct = 100, statusText = r.costHint;
      if (pool.metering === 'dual_percent') {
        remPct = pool.cadence === 'weekly_only' ? pool.weeklyRemainingPct : Math.min(pool.primaryRemainingPct, pool.weeklyRemainingPct);
        statusText = pool.cadence === 'weekly_only' ? `${pool.weeklyRemainingPct}% wk` : `${pool.primaryRemainingPct}% 5h · ${pool.weeklyRemainingPct}% wk`;
      }
      else if (pool.metering === 'cloud_vault') { if (vault.activeBalanceUsd <= 0) return null; remPct = 90; statusText = `$${vault.activeBalanceUsd.toFixed(0)} stacked`; }
      else if (pool.limit > 0) { const left = Math.max(0, pool.limit - pool.used); remPct = (left / pool.limit) * 100; statusText = `${left.toLocaleString()} ${pool.unit} left`; }
      if (remPct <= 0) return null;
      return { poolId: pool.id, poolName: pool.shortName, surfaceName: r.surfaceName, statusText, score: remPct + (r.recommended ? 15 : 0) - idx * 3, recommended: Boolean(r.recommended), officialUrl: pool.officialUrl };
    })
    .filter((x): x is TaskRouteOption => Boolean(x))
    .sort((a, b) => b.score - a.score);
}

export function routeTaskToOpenPools(query: string, state: RoutingInput, now?: Date): { feature: FeatureRoutingEntry; options: TaskRouteOption[] } | null {
  const feature = searchFeatures(query)[0];
  return feature ? { feature, options: rankFeaturePools(feature, state, now) } : null;
}
