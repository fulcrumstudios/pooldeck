const OBS_KEY = 'pooldeck_ext_observations';
const SUM_KEY = 'pooldeck_web_summary';
const ALARM = 'pooldeck-badge-refresh';
const OPTIONAL = [
  { id: 'pooldeck-claude-observer', origin: 'https://claude.ai/*' },
  { id: 'pooldeck-chatgpt-observer', origin: 'https://chatgpt.com/*' },
];

async function syncOptionalScripts() {
  if (!chrome.permissions?.contains || !chrome.scripting?.registerContentScripts) return;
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

function updateBadge() {
  chrome.storage.local.get([SUM_KEY, OBS_KEY], (res) => {
    const s = (res?.[SUM_KEY] || {}) as { agyGemini5h?: number; flowRemaining?: number };
    const o = (res?.[OBS_KEY] || {}) as Record<string, { primaryRemainingPct?: number; remaining?: number }>;
    const pcts = [s.agyGemini5h, o['gemini-app']?.primaryRemainingPct].filter((n): n is number => typeof n === 'number');
    if (pcts.length) {
      const low = Math.min(...pcts);
      chrome.action.setBadgeText({ text: low >= 100 ? '100' : `${low}%` });
      chrome.action.setBadgeBackgroundColor({ color: low <= 20 ? '#e11d48' : low <= 50 ? '#d97706' : '#059669' });
      chrome.action.setTitle({ title: `PoolDeck · Lowest 5h pool: ${low}%` });
      return;
    }
    const flow = o['google-flow']?.remaining ?? s.flowRemaining;
    if (typeof flow === 'number') {
      chrome.action.setBadgeText({ text: flow >= 1000 ? `${Math.round(flow / 1000)}k` : String(flow) });
      chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
      chrome.action.setTitle({ title: `PoolDeck · Flow: ${flow.toLocaleString()} credits` });
      return;
    }
    chrome.action.setBadgeText({ text: '' });
  });
}

chrome.runtime.onInstalled.addListener(() => { chrome.alarms.create(ALARM, { periodInMinutes: 1 }); void syncOptionalScripts(); updateBadge(); });
chrome.runtime.onStartup?.addListener(() => { void syncOptionalScripts(); updateBadge(); });
chrome.permissions?.onAdded?.addListener(() => void syncOptionalScripts());
chrome.permissions?.onRemoved?.addListener(() => void syncOptionalScripts());
chrome.alarms.onAlarm.addListener((a) => { if (a.name === ALARM) updateBadge(); });
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && (c[OBS_KEY] || c[SUM_KEY])) updateBadge(); });
void syncOptionalScripts();
updateBadge();
