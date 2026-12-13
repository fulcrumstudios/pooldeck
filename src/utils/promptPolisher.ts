import type { DashboardState, NextMoveCard, ProjectDecisionNote } from '../types/dashboard';
import { resolveLocalBridgeBase } from './agyUsageParser';

export interface PolishedCardOverlay {
  title: string;
  promptText: string;
  deliverable: string;
  polishedBy: string;
}

export interface PromptPolishResult {
  overlays: Record<string, PolishedCardOverlay>;
  engineUsed: 'agy_bridge' | 'gemini_api';
  modelUsed: string;
  polishedCount: number;
}

const POLISH_JSON_SCHEMA = {
  type: 'object',
  required: ['cards'],
  properties: {
    cards: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'title', 'promptText', 'deliverable'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          promptText: { type: 'string' },
          deliverable: { type: 'string' },
        },
      },
    },
  },
};

function buildPolishPayloadPrompt(
  topCards: NextMoveCard[],
  decisionNotes: Record<string, ProjectDecisionNote> | undefined
): string {
  const compact = topCards.slice(0, 3).map((c) => {
    const decisions = c.handoffBrief.openDecisions.map((d) => {
      const saved = decisionNotes?.[`${c.projectId}:${d.id}`];
      return {
        question: d.question,
        resolved: Boolean(saved?.resolved),
        userNote: saved?.note || undefined,
      };
    });
    return {
      id: c.id,
      projectName: c.projectName,
      assignedAgent: c.targetAgentLabel,
      archetype: c.archetypeLabel,
      evidence: c.evidenceSummary,
      whereLeftOff: c.handoffBrief.whereLeftOff,
      decisions,
      currentTitle: c.title,
      currentPrompt: c.promptText,
      currentDeliverable: c.deliverable,
    };
  });

  return [
    'You are PoolDeck Prompt Polisher. Tighten and sharpen the following Top 3 Next Move prompt cards so each prompt is crisp, concrete, immediately executable, and incorporates any user decision notes or Where-Left-Off context.',
    'Rules:',
    '- Preserve EVERY exact `id` and do NOT change the assigned agent or invent non-existent file names.',
    '- Keep each `title` concise (<= 78 chars) and action-oriented.',
    '- Make `promptText` super sharp, structured (Context -> Task -> Guardrails -> Verification), and copy-ready.',
    '- Return ONLY valid JSON matching `{"cards":[{"id":"...","title":"...","promptText":"...","deliverable":"..."}]}`.',
    '',
    JSON.stringify(compact, null, 2),
  ].join('\n');
}

function parsePolishedJson(
  rawText: string,
  topCards: NextMoveCard[],
  polishedBy: string
): Record<string, PolishedCardOverlay> {
  const validIds = new Set(topCards.slice(0, 3).map((c) => c.id));
  let parsed: unknown = null;
  const trimmed = rawText.trim();
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) {
      try {
        parsed = JSON.parse(fence[1].trim());
      } catch {
        // fallback below
      }
    }
    if (!parsed) {
      const s = trimmed.indexOf('{');
      const e = trimmed.lastIndexOf('}');
      if (s >= 0 && e > s) {
        try {
          parsed = JSON.parse(trimmed.slice(s, e + 1));
        } catch {
          return {};
        }
      }
    }
  }

  const list =
    parsed && typeof parsed === 'object' && Array.isArray((parsed as { cards?: unknown[] }).cards)
      ? (parsed as { cards: unknown[] }).cards
      : [];

  const overlays: Record<string, PolishedCardOverlay> = {};
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id : '';
    const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 96) : '';
    const promptText = typeof rec.promptText === 'string' ? rec.promptText.trim().slice(0, 2400) : '';
    const deliverable = typeof rec.deliverable === 'string' ? rec.deliverable.trim().slice(0, 180) : '';
    if (!validIds.has(id) || !title || !promptText) continue;
    overlays[id] = {
      title,
      promptText,
      deliverable: deliverable || topCards.find((c) => c.id === id)?.deliverable || '',
      polishedBy,
    };
  }
  return overlays;
}

/**
 * Opt-in LLM Prompt Polish for the Top 3 Next Move cards.
 * Tries local Antigravity Bridge (`gemini-4-hydrogen-medium`, zero API cost) first,
 * then falls back to configured Gemini API key (`@google/genai` Interactions API).
 * Deterministic cards remain instant by default; polish never alters agent routing or fingerprints.
 */
export async function polishTopNextMoveCards(
  topCards: NextMoveCard[],
  state: DashboardState
): Promise<PromptPolishResult> {
  const targets = topCards.slice(0, 3);
  if (targets.length === 0) {
    throw new Error('No Next Moves cards available to polish.');
  }

  const prompt = buildPolishPayloadPrompt(targets, state.projectDecisionNotes);
  const bridgeBase = resolveLocalBridgeBase(state.agySyncConfig?.bridgeUrl);

  // Engine 1: Local Antigravity Bridge (zero API key, zero cash cost!) — loopback URLs only
  try {
    if (!bridgeBase) throw new Error('Bridge URL is not an allowed loopback address.');
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 45_000);
    try {
      const resp = await fetch(`${bridgeBase}/agy-chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          prompt,
          model: 'gemini-4-hydrogen-medium',
          jsonSchema: POLISH_JSON_SCHEMA,
        }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { response?: string; model?: string };
        const modelUsed = data.model || 'gemini-4-hydrogen-medium';
        const overlays = parsePolishedJson(
          data.response || '',
          targets,
          `Antigravity (${modelUsed})`
        );
        const count = Object.keys(overlays).length;
        if (count > 0) {
          return {
            overlays,
            engineUsed: 'agy_bridge',
            modelUsed,
            polishedCount: count,
          };
        }
      }
    } finally {
      window.clearTimeout(timer);
    }
  } catch {
    // Local bridge offline — fall through cleanly to Gemini API if configured
  }

  // Engine 2: Configured Gemini API Key (lazy-loaded @google/genai Interactions API)
  const apiKey = state.advisorConfig?.savedApiKey?.trim();
  if (apiKey) {
    const { GoogleGenAI } = await import('@google/genai');
    const ai = new GoogleGenAI({ apiKey });
    const model = 'gemini-4-hydrogen';
    const interaction = await ai.interactions.create({
      model,
      input: prompt,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: POLISH_JSON_SCHEMA,
      },
    });
    const outputs = (interaction as { outputs?: Array<{ type?: string; text?: string }> }).outputs ?? [];
    const textOut = outputs
      .filter((o) => o?.type === 'text' && typeof o.text === 'string')
      .map((o) => o.text)
      .join('\n');
    const overlays = parsePolishedJson(textOut, targets, `Gemini API (${model})`);
    const count = Object.keys(overlays).length;
    if (count > 0) {
      return {
        overlays,
        engineUsed: 'gemini_api',
        modelUsed: model,
        polishedCount: count,
      };
    }
    throw new Error('Gemini API returned no valid polished cards.');
  }

  throw new Error(
    'Start `npm run agy-bridge` locally (zero API cost) or add a Gemini API key in AI Optimizer to polish prompts with AI.'
  );
}

export function applyPolishedOverlays(
  cards: NextMoveCard[],
  overlays: Record<string, PolishedCardOverlay>
): Array<NextMoveCard & { polishedBy?: string }> {
  return cards.map((card) => {
    const ov = overlays[card.id];
    if (!ov) return card;
    return {
      ...card,
      title: ov.title,
      promptText: ov.promptText,
      deliverable: ov.deliverable || card.deliverable,
      polishedBy: ov.polishedBy,
    };
  });
}
