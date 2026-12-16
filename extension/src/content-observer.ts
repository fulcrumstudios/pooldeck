import { parseSurfaceText, type ExtensionPoolObservation } from './parsers';

const STORAGE_KEY = 'pooldeck_ext_observations';
const DEBOUNCE_MS = 2500;
const MAX_WAIT_MS = 10_000;
const MAX_CHARS = 40_000;
const CHAT_HOSTS = ['gemini.google.com', 'claude.ai', 'chatgpt.com'];
const USAGE_PATH_RE = /\/(settings|usage|billing|account|plans?|subscription)/i;
const BANNER_SEL = '[role="alert"],[role="status"],[role="dialog"],[aria-live],header,form,footer';

let lastSig = '', timer: number | null = null, firstAt: number | null = null;

function extractText(): string {
  const body = document.body;
  if (!body) return '';
  const host = window.location.hostname.toLowerCase();
  if (!CHAT_HOSTS.some((h) => host === h || host.endsWith(`.${h}`)) || USAGE_PATH_RE.test(window.location.pathname)) {
    return (body.innerText || '').slice(0, MAX_CHARS);
  }
  const parts: string[] = [];
  let total = 0;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(BANNER_SEL))) {
    if (el.parentElement?.closest(BANNER_SEL)) continue;
    const t = (el.textContent || '').trim();
    if (!t) continue;
    parts.push(t.slice(0, 2000));
    total += t.length;
    if (total >= MAX_CHARS) break;
  }
  return parts.join('\n').slice(0, MAX_CHARS);
}

function scanAndPersist() {
  if (document.hidden || !document.body) return;
  const obs = parseSurfaceText(window.location.hostname, extractText(), new Date());
  if (!obs) return;
  const sig = JSON.stringify([obs.poolId, obs.remaining, obs.used, obs.limit, obs.primaryRemainingPct, obs.weeklyRemainingPct, obs.activePromoUsd, obs.prepayBalanceUsd, obs.resetHintText]);
  if (sig === lastSig) return;
  lastSig = sig;
  chrome.storage.local.get([STORAGE_KEY], (res) => {
    const existing = (res?.[STORAGE_KEY] && typeof res[STORAGE_KEY] === 'object' ? res[STORAGE_KEY] : {}) as Record<string, ExtensionPoolObservation>;
    chrome.storage.local.set({ [STORAGE_KEY]: { ...existing, [obs.poolId]: obs } });
  });
}

function scheduleScan() {
  const now = Date.now();
  if (firstAt === null) firstAt = now;
  if (timer !== null) window.clearTimeout(timer);
  timer = window.setTimeout(() => { timer = null; firstAt = null; scanAndPersist(); }, Math.max(0, Math.min(DEBOUNCE_MS, firstAt + MAX_WAIT_MS - now)));
}

window.setTimeout(scanAndPersist, 1800);
if (document.body) new MutationObserver(() => { if (!document.hidden) scheduleScan(); }).observe(document.body, { childList: true, subtree: true, characterData: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleScan(); });
