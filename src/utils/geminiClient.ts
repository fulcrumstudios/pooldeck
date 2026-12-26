/**
 * Ultra-lean native fetch client for Google Gemini GA v1 Interactions API & Antigravity local bridge.
 * Replaces the ~479 KB `@google/genai` browser SDK bundle with zero runtime dependencies.
 */
import type { AdvisorModelId, AgyAdvisorModelId } from '../types/dashboard';
import { resolveLocalBridgeBase } from './localBridge';

const INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1/interactions';

let sessionGeminiApiKey = '';
export const getSessionGeminiApiKey = (): string => sessionGeminiApiKey;
export const setSessionGeminiApiKey = (key: string): void => { sessionGeminiApiKey = key.trim(); };

function formatApiError(status: number, body: string): Error {
  if (status === 401 || status === 403 || /api key/i.test(body)) {
    return new Error(`Gemini API rejected the key (${status}). Verify your AI Studio API key at aistudio.google.com/apikey.`);
  }
  if (status === 429 || /resource_exhausted|quota/i.test(body)) {
    return new Error('Gemini API rate limit reached (429). Try Gemini 3.5 Flash-Lite or wait a minute.');
  }
  return new Error(`Gemini API error (${status}): ${body.slice(0, 180)}`);
}

export async function callGeminiInteraction(options: {
  apiKey: string;
  model: AdvisorModelId;
  input: string | Array<Record<string, unknown>>;
  systemInstruction?: string;
  previousInteractionId?: string | null;
  enableUrlContext?: boolean;
  jsonSchema?: Record<string, unknown>;
  store?: boolean;
}): Promise<{ interactionId: string | null; outputText: string; totalTokens?: number }> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) throw new Error('Enter your AI Studio Gemini API key first (or switch to Antigravity CLI).');

  const body: Record<string, unknown> = {
    model: options.model,
    input: options.input,
    store: options.store ?? false,
  };
  if (options.systemInstruction) body.system_instruction = options.systemInstruction;
  if (options.previousInteractionId) body.previous_interaction_id = options.previousInteractionId;
  if (options.enableUrlContext) body.tools = [{ type: 'url_context' }];
  if (options.jsonSchema) body.response_format = { type: 'text', mime_type: 'application/json', schema: options.jsonSchema };

  const resp = await fetch(INTERACTIONS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
  });
  const text = await resp.text();
  if (!resp.ok) throw formatApiError(resp.status, text);
  const data = JSON.parse(text) as { id?: string; output_text?: string; outputs?: Array<{ text?: string }>; usage?: { total_tokens?: number } };
  const outputText = data.output_text ?? data.outputs?.map((o) => o.text ?? '').join('') ?? '';
  return { interactionId: data.id ?? null, outputText, totalTokens: data.usage?.total_tokens };
}

interface StreamEvent {
  event_type?: string;
  delta?: { type?: string; text?: string };
  interaction?: { id?: string; usage?: { total_tokens?: number }; error?: { code?: string | number; message?: string } };
  error?: { code?: string | number; message?: string };
}

function parseStreamEvent(payload: string): StreamEvent | null {
  try {
    const ev: unknown = JSON.parse(payload);
    return typeof ev === 'object' ? (ev as StreamEvent | null) : null;
  } catch {
    return null; // Empty lines and the closing [DONE] mark
  }
}

export async function streamGeminiInteraction(options: {
  apiKey: string;
  model: AdvisorModelId;
  userMessage: string;
  systemInstruction: string;
  previousInteractionId?: string | null;
  enableUrlContext?: boolean;
  onDelta: (chunk: string) => void;
}): Promise<{ interactionId: string | null; fullText: string; totalTokens?: number }> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) throw new Error('Enter your AI Studio Gemini API key first (or switch to Antigravity CLI).');

  const body: Record<string, unknown> = {
    model: options.model,
    input: options.userMessage,
    system_instruction: options.systemInstruction,
    stream: true,
    store: true,
  };
  if (options.previousInteractionId) body.previous_interaction_id = options.previousInteractionId;
  if (options.enableUrlContext) body.tools = [{ type: 'url_context' }];

  const resp = await fetch(INTERACTIONS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
  });
  if (!resp.ok || !resp.body) throw formatApiError(resp.status, await resp.text());

  let fullText = '', interactionId: string | null = null;
  let totalTokens: number | undefined;
  const readLine = (line: string) => {
    const ev = line.startsWith('data:') ? parseStreamEvent(line.slice(5)) : null;
    if (!ev) return;
    const failure = ev.error ?? ev.interaction?.error;
    if (failure) throw new Error(`Gemini stopped answering: ${failure.message ?? failure.code ?? 'no reason given'}`);
    interactionId = ev.interaction?.id ?? interactionId;
    totalTokens = ev.interaction?.usage?.total_tokens ?? totalTokens;
    if (ev.event_type === 'step.delta' && ev.delta?.type === 'text' && ev.delta.text) {
      fullText += ev.delta.text;
      options.onDelta(ev.delta.text);
    }
  };

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  for (;;) {
    const { done, value } = await reader.read();
    pending += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = pending.split(/\r?\n/);
    // Only the end of the stream completes a line that has no line break yet.
    pending = done ? '' : (lines.pop() ?? '');
    lines.forEach(readLine);
    if (done) break;
  }
  if (!fullText) throw new Error('Gemini ended its answer without any text. Try again or pick another model.');
  return { interactionId, fullText, totalTokens };
}

export class AntigravityBridgeOfflineError extends Error {
  constructor(message = 'Local Antigravity bridge is offline. Start `npm run agy-bridge` in your repo terminal.') {
    super(message);
    this.name = 'AntigravityBridgeOfflineError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function isTimeoutOrAbortError(err: unknown): boolean {
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    const name = 'name' in cur ? String(cur.name) : '';
    const code = 'code' in cur ? String(cur.code) : '';
    const message = 'message' in cur ? String(cur.message) : '';
    if (
      name === 'AbortError' ||
      name === 'TimeoutError' ||
      /TIMED?OUT|ABORT/i.test(code) ||
      /\b(timed?\s*out|timeout|abort(?:ed)?)\b/i.test(message)
    ) {
      return true;
    }
    cur = 'cause' in cur ? cur.cause : null;
  }
  return false;
}

export async function runAntigravityBridgeChat(options: {
  bridgeUrl?: string;
  model: AgyAdvisorModelId;
  prompt: string;
  systemInstruction?: string;
  conversationId?: string | null;
  jsonSchema?: Record<string, unknown>;
}): Promise<{ conversationId: string | null; fullText: string; model: string; totalTokens?: number }> {
  const base = resolveLocalBridgeBase(options.bridgeUrl);
  if (!base) throw new Error('Local bridge URL must point to http://127.0.0.1 or http://localhost.');
  let resp: Response;
  try {
    resp = await fetch(`${base}/agy-chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        prompt: options.prompt,
        systemInstruction: options.conversationId ? undefined : options.systemInstruction,
        model: options.model,
        conversationId: options.conversationId ?? undefined,
        jsonSchema: options.jsonSchema,
      }),
    });
  } catch (err) {
    if (isTimeoutOrAbortError(err)) {
      throw new Error('Local Antigravity bridge request timed out. Check the bridge terminal before retrying.');
    }
    throw new AntigravityBridgeOfflineError();
  }
  const raw = await resp.text();
  if (!resp.ok) {
    let msg = `Antigravity bridge error (${resp.status})`;
    try { const parsed = JSON.parse(raw) as { error?: string }; if (parsed.error) msg = parsed.error; } catch { /* ignore */ }
    throw new Error(msg);
  }
  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(raw);
  } catch {
    throw new Error('Antigravity bridge returned an unreadable response.');
  }
  if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
    throw new Error('Antigravity bridge returned an unreadable response.');
  }
  const data = parsedRaw as { conversationId?: string | null; response?: string; model?: string; totalTokens?: number };
  return { conversationId: data.conversationId ?? options.conversationId ?? null, fullText: (data.response ?? '').trim(), model: data.model ?? options.model, totalTokens: data.totalTokens };
}
