import type { ExtensionPoolObservation } from './parsers';

const OBS_KEY = 'pooldeck_ext_observations';
const SUM_KEY = 'pooldeck_web_summary';
const EXT_VERSION = '2.2.0';

const postTelemetry = (observations: Record<string, ExtensionPoolObservation>) =>
  window.postMessage({ type: 'POOLDECK_EXT_TELEMETRY_V1', version: EXT_VERSION, sentAt: new Date().toISOString(), observations }, window.location.origin);

const pushStored = () =>
  chrome.storage.local.get([OBS_KEY], (res) => postTelemetry((res?.[OBS_KEY] ?? {}) as Record<string, ExtensionPoolObservation>));

window.postMessage({ type: 'POOLDECK_EXT_HELLO_V1', version: EXT_VERSION }, window.location.origin);
pushStored();

window.addEventListener('message', (ev) => {
  if (ev.source !== window || ev.origin !== window.location.origin || !ev.data || typeof ev.data !== 'object') return;
  const data = ev.data as Record<string, unknown>;
  if (data.type === 'POOLDECK_REQUEST_EXT_SYNC') return pushStored();
  if (data.type === 'POOLDECK_WEB_SUMMARY_V1' && data.summary && typeof data.summary === 'object') {
    const r = data.summary as Record<string, unknown>;
    const num = (v: unknown) => (typeof v === 'number' ? Math.round(v) : null);
    chrome.storage.local.set({
      [SUM_KEY]: {
        updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : new Date().toISOString(),
        tierName: typeof r.tierName === 'string' ? r.tierName.slice(0, 48) : 'Google AI',
        agyGemini5h: num(r.agyGemini5h), agyGeminiWk: num(r.agyGeminiWk), agyPartnerWk: num(r.agyPartnerWk),
        flowRemaining: num(r.flowRemaining), flowLimit: num(r.flowLimit), cloudBalanceUsd: num(r.cloudBalanceUsd),
        balanceScore: num(r.balanceScore), coolestPoolName: typeof r.coolestPoolName === 'string' ? r.coolestPoolName.slice(0, 48) : null,
        unverifiedGapCount: typeof r.unverifiedGapCount === 'number' ? Math.round(r.unverifiedGapCount) : 0,
      },
    });
  }
});

chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && c[OBS_KEY]?.newValue) postTelemetry(c[OBS_KEY].newValue as Record<string, ExtensionPoolObservation>);
});
