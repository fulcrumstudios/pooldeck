import { useSyncExternalStore } from 'react';

interface Ticker {
  now: Date;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
}

const tickers = new Map<number, Ticker>();
let visHooked = false;

function ensureVisibilityHook() {
  if (visHooked || typeof document === 'undefined') return;
  visHooked = true;
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      const fresh = new Date();
      for (const t of tickers.values()) {
        t.now = fresh;
        for (const l of t.listeners) l();
      }
    }
  });
}

function getTicker(intervalMs: number): Ticker {
  let t = tickers.get(intervalMs);
  if (!t) { t = { now: new Date(), listeners: new Set(), timer: null }; tickers.set(intervalMs, t); }
  return t;
}

function subscribe(intervalMs: number, listener: () => void): () => void {
  ensureVisibilityHook();
  const t = getTicker(intervalMs);
  t.listeners.add(listener);
  if (t.timer === null) {
    t.timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      t.now = new Date();
      for (const l of t.listeners) l();
    }, intervalMs);
  }
  return () => {
    t.listeners.delete(listener);
    if (t.listeners.size === 0 && t.timer !== null) { clearInterval(t.timer); t.timer = null; }
  };
}

function readSnapshot(intervalMs: number): Date {
  const t = getTicker(intervalMs);
  if (t.timer === null && Date.now() - t.now.getTime() >= intervalMs) t.now = new Date();
  return t.now;
}

/** Shared clock per interval that automatically pauses while the browser tab is hidden. */
export function useNow(intervalMs = 60_000): Date {
  return useSyncExternalStore((l) => subscribe(intervalMs, l), () => readSnapshot(intervalMs), () => readSnapshot(intervalMs));
}
