import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDemoUltraState } from '../data/plans';
import { PaidFallbackConfirmationRequiredError, extractUsageFromScreenshot, parseStructuredReportJson, polishTopNextMoveCards } from './aiAdvisor';
import { setSessionGeminiApiKey, streamGeminiInteraction } from './geminiClient';
import { parseJsonReply } from './jsonReply';
import { generateNextMoveCards } from './nextMovesEngine';

beforeEach(() => void vi.stubGlobal('fetch', vi.fn()));
afterEach(() => {
  setSessionGeminiApiKey('');
  vi.unstubAllGlobals();
});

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

  it('never silently falls back to paid Gemini API after AGY parse, empty-card, HTTP, or timeout failures', async () => {
    const baseState = buildDemoUltraState();
    const { topCards } = generateNextMoveCards(baseState);
    const state = {
      ...baseState,
      advisorConfig: { ...baseState.advisorConfig, engine: 'gemini_api' as const, savedApiKey: 'AIza-test-key' },
    };
    setSessionGeminiApiKey('AIza-session-key');

    const cases: Array<{ label: string; respond: () => Promise<Response>; expectedError: RegExp }> = [
      { label: 'malformed JSON reply', respond: async () => Response.json({ response: 'not valid json {' }), expectedError: /complete JSON object/ },
      { label: 'empty card list', respond: async () => Response.json({ response: JSON.stringify({ cards: [] }) }), expectedError: /did not contain any of your cards/ },
      { label: 'unreadable bridge envelope', respond: async () => new Response('<html>502</html>', { status: 200 }), expectedError: /unreadable response/ },
      { label: 'HTTP 502 from bridge', respond: async () => new Response(JSON.stringify({ error: 'Antigravity CLI failed: timed out' }), { status: 502 }), expectedError: /Antigravity CLI failed: timed out/ },
      { label: 'AbortError timeout', respond: async () => { throw new DOMException('The operation was aborted', 'AbortError'); }, expectedError: /timed out/ },
      { label: 'nested ETIMEDOUT cause', respond: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } }); }, expectedError: /timed out/ },
    ];

    for (const c of cases) {
      const urls: string[] = [];
      vi.mocked(fetch).mockImplementation(async (input) => {
        urls.push(String(input));
        return c.respond();
      });
      await expect(polishTopNextMoveCards(topCards, state), c.label).rejects.toThrow(c.expectedError);
      // Even with explicit paid fallback opt-in, post-request / parse / HTTP / timeout errors must never bill Gemini API
      await expect(polishTopNextMoveCards(topCards, state, { allowPaidFallback: true }), `${c.label} (opt-in)`).rejects.toThrow(c.expectedError);
      expect(urls.filter((u) => u.includes('generativelanguage.googleapis.com')), c.label).toHaveLength(0);
    }
  });

  it('never falls back to paid Gemini API in antigravity_cli mode even when the bridge is offline', async () => {
    const baseState = buildDemoUltraState();
    const { topCards } = generateNextMoveCards(baseState);
    const state = {
      ...baseState,
      advisorConfig: { ...baseState.advisorConfig, engine: 'antigravity_cli' as const, savedApiKey: 'AIza-test-key' },
    };
    const urls: string[] = [];
    vi.mocked(fetch).mockImplementation(async (input) => {
      urls.push(String(input));
      throw new TypeError('Failed to fetch');
    });

    await expect(polishTopNextMoveCards(topCards, state)).rejects.toThrow(/Paid Gemini API fallback is disabled/);
    await expect(polishTopNextMoveCards(topCards, state, { allowPaidFallback: true })).rejects.toThrow(/Paid Gemini API fallback is disabled/);
    expect(urls.filter((u) => u.includes('generativelanguage.googleapis.com'))).toHaveLength(0);
  });

  it('requires explicit opt-in before calling paid Gemini API when the bridge is offline', async () => {
    const baseState = buildDemoUltraState();
    const { topCards } = generateNextMoveCards(baseState);
    const state = {
      ...baseState,
      advisorConfig: { ...baseState.advisorConfig, engine: 'gemini_api' as const, savedApiKey: 'AIza-test-key' },
    };
    const paidReply = { cards: [{ id: topCards[0].id, title: 'Confirmed Paid Title', whyNow: 'Confirmed' }] };
    const urls: string[] = [];
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('generativelanguage.googleapis.com')) {
        return Response.json({ output_text: JSON.stringify(paidReply) });
      }
      throw new TypeError('Failed to fetch');
    });

    await expect(polishTopNextMoveCards(topCards, state)).rejects.toBeInstanceOf(PaidFallbackConfirmationRequiredError);
    expect(urls.filter((u) => u.includes('generativelanguage.googleapis.com'))).toHaveLength(0);

    const res = await polishTopNextMoveCards(topCards, state, { allowPaidFallback: true });
    expect(res).toEqual({
      engine: 'gemini_api',
      updates: { [topCards[0].id]: { title: 'Confirmed Paid Title', whyNow: 'Confirmed', promptText: undefined } },
    });
    expect(urls.filter((u) => u.includes('generativelanguage.googleapis.com'))).toHaveLength(1);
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
