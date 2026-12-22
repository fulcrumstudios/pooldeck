import { OBS_KEY, SUM_KEY, currentNumbers, readSaved } from './saved';

const ALARM = 'pooldeck-badge-refresh';
const OPTIONAL = [
  { id: 'pooldeck-claude-observer', origin: 'https://claude.ai/*' },
  { id: 'pooldeck-chatgpt-observer', origin: 'https://chatgpt.com/*' },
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

function updateBadge() {
  readSaved((observations, summary) => {
    const { agyPct, geminiAppPct, flowCredits } = currentNumbers(observations, summary);
    const percentages = [agyPct, geminiAppPct].filter((n) => n !== null);
    if (percentages.length > 0) {
      const low = Math.min(...percentages);
      showBadge(low >= 100 ? '100' : `${low}%`, low <= 20 ? '#e11d48' : low <= 50 ? '#d97706' : '#059669', `PoolDeck · Lowest 5h pool: ${low}%`);
    } else if (flowCredits !== null) {
      showBadge(flowCredits >= 1000 ? `${Math.round(flowCredits / 1000)}k` : String(flowCredits), '#2563eb', `PoolDeck · Flow: ${flowCredits.toLocaleString()} credits`);
    } else {
      chrome.action.setBadgeText({ text: '' });
    }
  });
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

// Quotas come back with time alone, so the badge needs a clock. Chrome can lose alarms when it restarts.
chrome.alarms.get(ALARM, (alarm) => { if (!alarm) chrome.alarms.create(ALARM, { periodInMinutes: 1 }); });
refresh();
