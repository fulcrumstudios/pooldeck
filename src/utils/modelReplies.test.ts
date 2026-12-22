import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDemoUltraState } from '../data/plans';
import { extractUsageFromScreenshot, parseStructuredReportJson, polishTopNextMoveCards } from './aiAdvisor';
import { streamGeminiInteraction } from './geminiClient';
import { parseJsonReply } from './jsonReply';
import { generateNextMoveCards } from './nextMovesEngine';

beforeEach(() => void vi.stubGlobal('fetch', vi.fn()));
afterEach(() => void vi.unstubAllGlobals());

describe('JSON in a reply', () => {
  it('is found on its own, in a code fence, and between other text', () => {
    for (const reply of ['{"a":1}', '```json\n{"a":1}\n```', 'Here you go:\n```\n{"a":1}\n```\nAnything else?', 'The result is {"a":1}. Done!', 'About {this}:\n```json\n{"a":1}\n```']) {
      expect(parseJsonReply(reply)).toEqual({ a: 1 });
    }
  });

  it('may contain code fences of its own', () => {
    const report = { headlineDiagnosis: 'Run:\n```bash\nnpm test\n```\nthen ship.', weeklyActionPlan: [{ text: 'Ship', targetPool: 'AGY' }] };
    const parsed = parseStructuredReportJson(JSON.stringify(report), { presetId: 'flow_creative', presetTitle: 'Flow', model: 'm' });
    expect(parsed.headlineDiagnosis).toBe(report.headlineDiagnosis);
    expect(parsed.weeklyActionPlan).toEqual([expect.objectContaining({ text: 'Ship', completed: false })]);
  });

  it('is refused when it is cut off or not an object', () => {
    for (const reply of ['', 'no', '[1,2]', '{"a":1', '```json\n{"a":\n```']) expect(() => parseJsonReply(reply)).toThrow(/complete JSON object/);
  });
});

describe('a streamed answer', () => {
  const text = (part: string) => `data: ${JSON.stringify({ event_type: 'step.delta', delta: { type: 'text', text: part } })}`;
  /** Runs one chat turn. The answer arrives in exactly these pieces. */
  async function stream(...pieces: Array<string | Uint8Array>) {
    const bytes = pieces.map((p) => (typeof p === 'string' ? new TextEncoder().encode(p) : p));
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) {
        for (const piece of bytes) ctrl.enqueue(piece);
        ctrl.close();
      },
    });
    vi.mocked(fetch).mockResolvedValue(new Response(body));
    const deltas: string[] = [];
    const result = await streamGeminiInteraction({ apiKey: 'k', model: 'gemini-4-hydrogen', userMessage: 'q', systemInstruction: 's', onDelta: (d) => deltas.push(d) });
    return { ...result, deltas };
  }

  it('keeps its last piece when no line break follows, and characters that arrive in two parts', async () => {
    const whole = new TextEncoder().encode(`${text('Grüße')}\r\n\r\n${text(' an alle')}`);
    const cut = whole.indexOf(0xc3) + 1;
    expect(await stream(whole.slice(0, cut), whole.slice(cut))).toMatchObject({ fullText: 'Grüße an alle', deltas: ['Grüße', ' an alle'] });
  });

  it('remembers the conversation and skips lines that are not events', async () => {
    const start = `data: ${JSON.stringify({ interaction: { id: 'int-1', usage: { total_tokens: 12 } } })}`;
    expect(await stream(`: ping\n\n${start}\n\n${text('Hi')}\n\ndata: [DONE]\n\n`)).toMatchObject({ interactionId: 'int-1', totalTokens: 12, fullText: 'Hi' });
  });

  it('reports a failure in the middle of the stream, and an answer without text', async () => {
    await expect(stream(`${text('Hi')}\n\ndata: {"error":{"message":"overloaded"}}\n\n`)).rejects.toThrow('Gemini stopped answering: overloaded');
    await expect(stream('data: [DONE]\n\n')).rejects.toThrow(/without any text/);
  });
});

describe('what a model sends back about the dashboard', () => {
  it('may reword the cards it was given, and no others', async () => {
    const state = buildDemoUltraState();
    const { topCards } = generateNextMoveCards(state);
    const reply = { cards: [{ id: topCards[0].id, title: 'Sharper', promptText: '  ', whyNow: 7 }, { id: 'made-up', title: 'X' }, null] };
    vi.mocked(fetch).mockImplementation(async () => Response.json({ response: JSON.stringify(reply) }));
    expect(await polishTopNextMoveCards(topCards, state)).toEqual({
      engine: 'antigravity_bridge',
      updates: { [topCards[0].id]: { title: 'Sharper', promptText: undefined, whyNow: undefined } },
    });
  });

  it('only counts as a screenshot reading when the numbers can be true', async () => {
    const file = new File(['x'], 'usage.png', { type: 'image/png' });
    const read = (updates: unknown) => {
      vi.mocked(fetch).mockImplementation(async () => Response.json({ output_text: JSON.stringify({ detectedScreen: 'Usage', summary: 'ok', updates }) }));
      return extractUsageFromScreenshot({ apiKey: 'k', file });
    };
    const { updates } = await read([
      { poolId: 'antigravity', primaryRemainingPct: 40, weeklyRemainingPct: null, primaryResetMinutes: -3 },
      { poolId: 'google-flow', used: 250, limit: 0 },
      { poolId: 'google-flow', primaryRemainingPct: 140 },
      { poolId: 'constructor', used: 1 },
    ]);
    expect(updates).toEqual([
      expect.objectContaining({ poolId: 'antigravity', primaryRemainingPct: 40, weeklyRemainingPct: undefined, primaryResetMinutes: undefined }),
      expect.objectContaining({ poolId: 'google-flow', used: 250, limit: undefined }),
    ]);
    await expect(read([{ poolId: 'antigravity', primaryRemainingPct: null }])).rejects.toThrow(/No Google AI usage metrics/);
  });
});
