import { useSyncExternalStore } from 'react';

interface Ticker {
  now: Date;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
}

const tickers = new Map<number, Ticker>();

function getTicker(intervalMs: number): Ticker {
  let ticker = tickers.get(intervalMs);
  if (!ticker) {
    ticker = { now: new Date(), listeners: new Set(), timer: null };
    tickers.set(intervalMs, ticker);
  }
  return ticker;
}

function subscribe(intervalMs: number, listener: () => void): () => void {
  const ticker = getTicker(intervalMs);
  ticker.listeners.add(listener);
  if (ticker.timer === null) {
    ticker.timer = setInterval(() => {
      ticker.now = new Date();
      for (const l of ticker.listeners) l();
    }, intervalMs);
  }
  return () => {
    ticker.listeners.delete(listener);
    if (ticker.listeners.size === 0 && ticker.timer !== null) {
      clearInterval(ticker.timer);
      ticker.timer = null;
    }
  };
}

function readSnapshot(intervalMs: number): Date {
  const ticker = getTicker(intervalMs);
  // An idle ticker's Date goes stale between mounts — refresh it before the first subscriber reads it
  if (ticker.timer === null && Date.now() - ticker.now.getTime() >= intervalMs) {
    ticker.now = new Date();
  }
  return ticker.now;
}

/**
 * Live clock shared by every component using the same interval (one timer per interval).
 * Use it in leaf countdown components so only they re-render on each tick — not the whole app tree.
 */
export function useNow(intervalMs = 1000): Date {
  return useSyncExternalStore(
    (listener) => subscribe(intervalMs, listener),
    () => readSnapshot(intervalMs),
    () => readSnapshot(intervalMs)
  );
}
