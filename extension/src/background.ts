import type { ExtensionPoolObservation } from './parsers';
import { OBS_KEY, SAVE_OBS_MSG, SUM_KEY, currentNumbers, isValidObservation, mergeObservation, nextBadgeRefreshAt, readSaved, type Observations, type WebSummary } from './saved';

const ALARM = 'pooldeck-badge-refresh';
const OPTIONAL = [
  { id: 'pooldeck-claude-observer', origin: 'https://claude.ai/*' },
  { id: 'pooldeck-chatgpt-observer', origin: 'https://chatgpt.com/*' },
  { id: 'pooldeck-grok-observer', origin: 'https://grok.com/*' },
];

/** Runs the page observer on the optional sites the user has allowed, and only on those. */
async function syncOptionalScripts() {
  try {
    const ids = new Set((await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id));
    for (const item of OPTIONAL) {
      const granted = await chrome.permissions.contains({ origins: [item.origin] });
      if (granted && !ids.has(item.id)) {
        await chrome.scripting.registerContentScripts([{ id: item.id, matches: [item.origin], js: ['content-observer.js'], runAt: 'document_idle', persistAcrossSessions: true }]);
      } else if (!granted && ids.has(item.id)) {
        await chrome.scripting.unregisterContentScripts({ ids: [item.id] });
      }
    }
  } catch { /* ignore race */ }
}

function showBadge(text: string, color: string, title: string) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setTitle({ title });
}

/** Schedules a single wake at the next 5-hour refill boundary, or clears the alarm when nothing will change with time. */
function syncBadgeAlarm(observations: Observations, summary: WebSummary, now: number) {
  const when = nextBadgeRefreshAt(observations, summary, now);
  if (when !== null) chrome.alarms.create(ALARM, { when });
  else chrome.alarms.clear(ALARM);
}

function updateBadge() {
  readSaved((observations, summary) => {
    const now = Date.now();
    const { agyPct, geminiAppPct, flowCredits } = currentNumbers(observations, summary, now);
    const percentages = [agyPct, geminiAppPct].filter((n) => n !== null);
    if (percentages.length > 0) {
      const low = Math.min(...percentages);
      showBadge(low >= 100 ? '100' : `${low}%`, low <= 20 ? '#e11d48' : low <= 50 ? '#d97706' : '#059669', `PoolDeck · Lowest 5h pool: ${low}%`);
    } else if (flowCredits !== null) {
      showBadge(flowCredits >= 1000 ? `${Math.round(flowCredits / 1000)}k` : String(flowCredits), '#2563eb', `PoolDeck · Flow: ${flowCredits.toLocaleString()} credits`);
    } else {
      chrome.action.setBadgeText({ text: '' });
    }
    syncBadgeAlarm(observations, summary, now);
  });
}

let obsWriteQueue: Promise<void> = Promise.resolve();

/** Persists a single pool observation atomically inside the background worker's serialized queue. */
function saveObservation(obs: ExtensionPoolObservation): Promise<boolean> {
  return new Promise((resolve) => {
    chrome.storage.local.get([OBS_KEY], (items) => {
      const raw = items?.[OBS_KEY];
      const current = (raw && typeof raw === 'object' ? raw : {}) as Observations;
      const merged = mergeObservation(current, obs);
      if (!merged.changed) return resolve(true);
      chrome.storage.local.set({ [OBS_KEY]: merged.observations }, () => {
        resolve(!chrome.runtime.lastError);
      });
    });
  });
}

function enqueueObservationSave(obs: ExtensionPoolObservation): Promise<boolean> {
  const result = obsWriteQueue.then(() => saveObservation(obs));
  obsWriteQueue = result.then(() => undefined, () => undefined);
  return result;
}

function refresh() {
  void syncOptionalScripts();
  updateBadge();
}

chrome.runtime.onInstalled.addListener(refresh);
chrome.runtime.onStartup.addListener(refresh);
chrome.permissions.onAdded.addListener(() => void syncOptionalScripts());
chrome.permissions.onRemoved.addListener(() => void syncOptionalScripts());
chrome.alarms.onAlarm.addListener((a) => { if (a.name === ALARM) updateBadge(); });
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && (c[OBS_KEY] || c[SUM_KEY])) updateBadge(); });
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender?.id && chrome.runtime?.id && sender.id !== chrome.runtime.id) return;
  if (!message || typeof message !== 'object') return;
  const msg = message as Record<string, unknown>;
  if (msg.type !== SAVE_OBS_MSG || !isValidObservation(msg.observation)) return;
  void enqueueObservationSave(msg.observation).then(
    (ok) => sendResponse({ ok }),
    () => sendResponse({ ok: false })
  );
  return true;
});
