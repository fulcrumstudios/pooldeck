import { parseSurfaceText, type ExtensionPoolObservation } from './parsers';

const STORAGE_KEY = 'pooldeck_ext_observations';
const DEBOUNCE_MS = 2500;
/** Upper bound between scans while mutations never pause (e.g. a streaming AI reply). */
const MAX_WAIT_MS = 10_000;
const MAX_TEXT_CHARS = 40_000;

/** Hosts whose main surface is a streaming chat transcript — never read the whole page there. */
const STREAMING_CHAT_HOSTS = ['gemini.google.com', 'claude.ai', 'chatgpt.com'];
/** Pages on those hosts that are dedicated usage/settings views (safe & cheap to read in full). */
const USAGE_PAGE_PATH_RE = /\/(settings|usage|billing|account|plans?|subscription)/i;
/** Where quota / rate-limit banners render on chat surfaces (outside the conversation log). */
const QUOTA_BANNER_SELECTORS = [
  '[role="alert"]',
  '[role="status"]',
  '[role="dialog"]',
  '[aria-live]',
  'header',
  'form',
  'footer',
].join(',');

let lastSignature = '';
let debounceTimer: number | null = null;
let firstPendingAt: number | null = null;

function buildSignature(obs: ExtensionPoolObservation): string {
  return JSON.stringify({
    poolId: obs.poolId,
    remaining: obs.remaining,
    used: obs.used,
    limit: obs.limit,
    primaryRemainingPct: obs.primaryRemainingPct,
    weeklyRemainingPct: obs.weeklyRemainingPct,
    secondaryUsed: obs.secondaryUsed,
    activePromoUsd: obs.activePromoUsd,
    prepayBalanceUsd: obs.prepayBalanceUsd,
    apiBillingMode: obs.apiBillingMode,
    resetHintText: obs.resetHintText,
  });
}

function isStreamingChatHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return STREAMING_CHAT_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/**
 * Returns the text to parse. On streaming chat tabs (outside usage/settings pages) only reads
 * quota-banner regions instead of `document.body.innerText`, which would force a full-page
 * layout of a growing transcript on every scan and pull chat content into the parser.
 */
function extractSurfaceText(): string {
  const body = document.body;
  if (!body) return '';
  if (!isStreamingChatHost(window.location.hostname) || USAGE_PAGE_PATH_RE.test(window.location.pathname)) {
    return (body.innerText || '').slice(0, MAX_TEXT_CHARS);
  }

  const parts: string[] = [];
  let total = 0;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(QUOTA_BANNER_SELECTORS))) {
    // Skip nested matches (their text is already included via the outer region)
    if (el.parentElement?.closest(QUOTA_BANNER_SELECTORS)) continue;
    const text = (el.textContent || '').trim();
    if (!text) continue;
    parts.push(text.slice(0, 2000));
    total += text.length;
    if (total >= MAX_TEXT_CHARS) break;
  }
  return parts.join('\n').slice(0, MAX_TEXT_CHARS);
}

function scanAndPersist(): void {
  if (document.hidden || !document.body) return;
  const text = extractSurfaceText();
  if (!text) return;
  const observation = parseSurfaceText(window.location.hostname, text, new Date());
  if (!observation) return;

  const sig = buildSignature(observation);
  if (sig === lastSignature) return;
  lastSignature = sig;

  chrome.storage.local.get([STORAGE_KEY], (res) => {
    const existing =
      res && typeof res[STORAGE_KEY] === 'object' && res[STORAGE_KEY]
        ? (res[STORAGE_KEY] as Record<string, ExtensionPoolObservation>)
        : {};
    const next = {
      ...existing,
      [observation.poolId]: observation,
    };
    chrome.storage.local.set({ [STORAGE_KEY]: next });
  });
}

function runPendingScan(): void {
  if (debounceTimer !== null) window.clearTimeout(debounceTimer);
  debounceTimer = null;
  firstPendingAt = null;
  scanAndPersist();
}

/** Trailing debounce with a `maxWait` cap so continuous mutations can't starve updates forever. */
function scheduleScan(): void {
  const nowMs = Date.now();
  if (firstPendingAt === null) firstPendingAt = nowMs;
  if (debounceTimer !== null) window.clearTimeout(debounceTimer);
  const waitMs = Math.max(0, Math.min(DEBOUNCE_MS, firstPendingAt + MAX_WAIT_MS - nowMs));
  debounceTimer = window.setTimeout(runPendingScan, waitMs);
}

// Initial scan after page settles + read-only throttled MutationObserver
window.setTimeout(scanAndPersist, 1800);

const observer = new MutationObserver(() => {
  if (!document.hidden) {
    scheduleScan();
  }
});

if (document.body) {
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) scheduleScan();
});
