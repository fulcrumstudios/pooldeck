import { parseSurfaceText } from './parsers';
import { RESCAN_NONCE_KEY, SAVE_OBS_MSG } from './saved';

const DEBOUNCE_MS = 2500;
const MAX_WAIT_MS = 10_000;
const MAX_CHARS = 40_000;
/** An unchanged number is saved again after this long, so revisiting a tab after a free reset gets a fresh capturedAt. */
const RESAVE_MS = 60_000;
const CHAT_HOSTS = ['gemini.google.com', 'claude.ai', 'chatgpt.com'];
const USAGE_PATH_RE = /\/(settings|usage|billing|account|plans?|subscription)/i;
const BANNER_SEL = '[role="alert"],[role="status"],[role="dialog"],[aria-live],header,form,footer';

let savedSig = '', timer: number | undefined, firstAt: number | null = null;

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

function scanAndPersist(force = false) {
  if (!chrome.runtime?.id) return stopWatching();
  if ((!force && document.hidden) || !document.body) return;
  const obs = parseSurfaceText(window.location.hostname, extractText(), new Date());
  if (!obs) return;
  const sig = JSON.stringify([Math.floor(Date.now() / RESAVE_MS), obs.poolId, obs.remaining, obs.used, obs.limit, obs.primaryRemainingPct, obs.weeklyRemainingPct, obs.activePromoUsd, obs.prepayBalanceUsd, obs.resetHintText]);
  if (!force && sig === savedSig) return;
  try {
    chrome.runtime.sendMessage({ type: SAVE_OBS_MSG, observation: obs }, (reply) => {
      const ok = !chrome.runtime.lastError && Boolean(reply && typeof reply === 'object' && (reply as { ok?: unknown }).ok);
      if (ok) savedSig = sig;
    });
  } catch {
    stopWatching();
  }
}

function scheduleScan() {
  const now = Date.now();
  if (firstAt === null) firstAt = now;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => { firstAt = null; scanAndPersist(); }, Math.max(0, Math.min(DEBOUNCE_MS, firstAt + MAX_WAIT_MS - now)));
}

const watcher = new MutationObserver(() => { if (!document.hidden) scheduleScan(); });
const onVisible = () => { if (!document.hidden) scheduleScan(); };
const onStorageChanged = (changes: Record<string, { newValue?: unknown }>, areaName: string) => {
  if (areaName !== 'local') return;
  if (changes[RESCAN_NONCE_KEY]?.newValue) scanAndPersist(true);
};

/** After an update or removal of the extension, this copy can save nothing any more. The next page load brings the new one. */
function stopWatching() {
  watcher.disconnect();
  document.removeEventListener('visibilitychange', onVisible);
  window.removeEventListener('focus', onVisible);
  const storageOnChanged = chrome.storage?.onChanged as
    | { removeListener?: (listener: typeof onStorageChanged) => void }
    | undefined;
  storageOnChanged?.removeListener?.(onStorageChanged);
  window.clearTimeout(timer);
}

window.setTimeout(() => scanAndPersist(), 1800);
if (document.body) watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
document.addEventListener('visibilitychange', onVisible);
window.addEventListener('focus', onVisible);
chrome.storage?.onChanged?.addListener(onStorageChanged);
