import type { Notify } from '../components/ui/Toast';
import { bumpDashboardStateEpoch, getDashboardStateEpoch } from '../store/stateEpoch';
import { undoPoint, useDashboardStore } from '../store/useDashboardStore';
import type { ScreenshotSyncResult } from './aiAdvisor';
import { getSessionGeminiApiKey } from './geminiSession';

interface InFlightOcrOperation {
  id: number;
  epoch: number;
}

let nextOcrOpId = 1;
let inFlightOcr: InFlightOcrOperation | null = null;
const ocrListeners = new Set<() => void>();

function emitOcrChange(): void {
  for (const listener of ocrListeners) listener();
}

export const isScreenshotOcrInFlight = (): boolean => inFlightOcr !== null;

export function subscribeScreenshotOcr(listener: () => void): () => void {
  ocrListeners.add(listener);
  return () => {
    ocrListeners.delete(listener);
  };
}

/**
 * Coordinates Screenshot OCR outside any React component lifecycle so navigating away and back
 * cannot trigger duplicate paid Gemini Vision API calls, and late responses arriving after a
 * dashboard reset or backup restore are discarded instead of mutating reset state.
 */
export async function runScreenshotOcr(file: File, onNotify: Notify): Promise<void> {
  if (inFlightOcr !== null) return;
  const opId = nextOcrOpId++;
  const startedEpoch = getDashboardStateEpoch();
  inFlightOcr = { id: opId, epoch: startedEpoch };
  emitOcrChange();

  let result: ScreenshotSyncResult | null = null;
  let error: unknown = null;
  let failed = false;

  try {
    const apiKey = getSessionGeminiApiKey() || useDashboardStore.getState().advisorConfig.savedApiKey;
    const { extractUsageFromScreenshot } = await import('./aiAdvisor');
    result = await extractUsageFromScreenshot({ apiKey, file });
  } catch (err) {
    failed = true;
    error = err;
  } finally {
    if (inFlightOcr?.id === opId) {
      inFlightOcr = null;
      emitOcrChange();
    }
  }

  // Discard late completions/errors if the dashboard was reset or restored mid-flight.
  if (getDashboardStateEpoch() !== startedEpoch) return;

  if (failed) {
    onNotify(error instanceof Error ? error.message : 'That did not work. Please try again.');
    return;
  }

  if (result) {
    const undo = undoPoint();
    useDashboardStore.getState().applyScreenshotSync(result);
    onNotify(`Screenshot synced: ${result.summary}`, undo);
  }
}

export function resetScreenshotOcrCoordinatorForTests(): void {
  inFlightOcr = null;
  bumpDashboardStateEpoch();
  emitOcrChange();
}
