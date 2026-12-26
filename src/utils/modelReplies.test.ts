import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDemoUltraState } from '../data/plans';
import {
  SCREENSHOT_MAX_EDGE_PX,
  SCREENSHOT_MAX_FILE_BYTES,
  extractUsageFromScreenshot,
  parseStructuredReportJson,
  polishTopNextMoveCards,
  prepareScreenshotPayload,
} from './aiAdvisor';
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

  it('rejects non-image, empty, and >20 MiB screenshot files before calling the Vision API', async () => {
    const cases = [
      { file: new File(['hello'], 'notes.txt', { type: 'text/plain' }), error: /upload an image screenshot/i },
      { file: new File(['%PDF-1.7'], 'bill.pdf', { type: 'application/pdf' }), error: /upload an image screenshot/i },
      { file: new File(['<svg/>'], 'icon.svg', { type: 'image/svg+xml' }), error: /upload an image screenshot/i },
      { file: new File(['raw'], 'blob.bin', { type: '' }), error: /upload an image screenshot/i },
      { file: new File([], 'empty.png', { type: 'image/png' }), error: /empty/i },
      { file: new File([new Uint8Array(SCREENSHOT_MAX_FILE_BYTES + 1)], 'oversized.png', { type: 'image/png' }), error: /too large.*20 MiB/i },
    ];
    for (const { file, error } of cases) {
      await expect(extractUsageFromScreenshot({ apiKey: 'k', file })).rejects.toThrow(error);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('downscales oversized screenshots to <=2560px with legibility-first encoding and leaves standard images untouched', async () => {
    const closeSpy = vi.fn();
    const drawImageSpy = vi.fn();
    const bitmapDims = { width: 3840, height: 2160 };
    let encodedSizes: Record<string, number> = { 'image/png': 900_000, 'image/webp': 350_000, 'image/jpeg': 420_000 };

    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ ...bitmapDims, close: closeSpy })));
    vi.stubGlobal(
      'OffscreenCanvas',
      class FakeOffscreenCanvas {
        width: number;
        height: number;
        constructor(width: number, height: number) {
          this.width = width;
          this.height = height;
        }
        getContext() {
          return {
            imageSmoothingEnabled: false,
            imageSmoothingQuality: 'low',
            drawImage: drawImageSpy,
          };
        }
        async convertToBlob(opts?: { type?: string }) {
          const type = opts?.type ?? 'image/png';
          const size = encodedSizes[type] ?? 0;
          return new Blob([new Uint8Array(size)], { type });
        }
      },
    );

    // 1. Standard 1080p <= 2 MiB screenshot stays completely untouched.
    bitmapDims.width = 1920;
    bitmapDims.height = 1080;
    const normalFile = new File([new Uint8Array(400_000)], '1080p.png', { type: 'image/png' });
    const normalPrepared = await prepareScreenshotPayload(normalFile);
    expect(normalPrepared).toMatchObject({
      blob: normalFile,
      mimeType: 'image/png',
      wasResized: false,
      wasReencoded: false,
      width: 1920,
      height: 1080,
    });
    expect(drawImageSpy).not.toHaveBeenCalled();
    expect(closeSpy).toHaveBeenCalledTimes(1);

    // 2. 4K lossless UI PNG whose downscaled 2560px PNG fits under 2 MiB stays lossless PNG.
    bitmapDims.width = 3840;
    bitmapDims.height = 2160;
    const fourKFile = new File([new Uint8Array(4 * 1024 * 1024)], '4k-ui.png', { type: 'image/png' });
    const losslessPrepared = await prepareScreenshotPayload(fourKFile);
    expect(losslessPrepared).toMatchObject({
      mimeType: 'image/png',
      wasResized: true,
      wasReencoded: true,
      width: SCREENSHOT_MAX_EDGE_PX,
      height: 1440,
      encodedBytes: 900_000,
    });
    expect(drawImageSpy).toHaveBeenLastCalledWith(expect.anything(), 0, 0, SCREENSHOT_MAX_EDGE_PX, 1440);

    // 3. Noisy 4K PNG whose downscaled PNG still exceeds 2 MiB switches to high-quality WebP and sends updated mime_type.
    encodedSizes = { 'image/png': 3_500_000, 'image/webp': 420_000, 'image/jpeg': 510_000 };
    const noisyFourK = new File([new Uint8Array(12 * 1024 * 1024)], 'noisy-4k.png', { type: 'image/png' });
    vi.mocked(fetch).mockImplementation(async () =>
      Response.json({
        output_text: JSON.stringify({
          detectedScreen: 'Flow Credits',
          summary: '24,417 left',
          updates: [{ poolId: 'google-flow', used: 583, limit: 25000 }],
        }),
      }),
    );
    const result = await extractUsageFromScreenshot({ apiKey: 'k', file: noisyFourK });
    expect(result.updates).toEqual([expect.objectContaining({ poolId: 'google-flow', used: 583, limit: 25000 })]);
    const sentBody = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body)) as { input: Array<{ type: string; mime_type?: string; data?: string }> };
    const imagePart = sentBody.input.find((p) => p.type === 'image');
    expect(imagePart?.mime_type).toBe('image/webp');
    expect(imagePart?.data?.length).toBeLessThan(700_000);

    // 4. preserveOriginal skips downscaling while keeping validation.
    const originalPrepared = await prepareScreenshotPayload(noisyFourK, { preserveOriginal: true });
    expect(originalPrepared).toMatchObject({ blob: noisyFourK, mimeType: 'image/png', wasResized: false, wasReencoded: false });

    // 5. Decoding failures fall back gracefully to original bytes.
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('decode failed'); }));
    const fallbackPrepared = await prepareScreenshotPayload(fourKFile);
    expect(fallbackPrepared).toMatchObject({ blob: fourKFile, mimeType: 'image/png', wasResized: false, wasReencoded: false });
  });
});
