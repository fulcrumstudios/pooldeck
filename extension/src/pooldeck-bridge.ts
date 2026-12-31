import { OBS_KEY, RESCAN_NONCE_KEY, SUM_KEY, readSaved, type Observations, type WebSummary } from './saved';

/** This script also runs on localhost, for local copies of PoolDeck. Other projects there have no business with the numbers. */
const isPoolDeck = window.location.hostname === 'pooldeck.fulcrumstudios.dev' || document.title.includes('PoolDeck');

const wholeNumber = (v: unknown) => (typeof v === 'number' ? Math.round(v) : null);
const shortText = (v: unknown) => (typeof v === 'string' ? v.slice(0, 48) : null);
const isoTime = (v: unknown) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);

function readSummary(r: Record<string, unknown>): WebSummary {
  return {
    updatedAt: isoTime(r.updatedAt) ?? new Date().toISOString(),
    tierName: shortText(r.tierName) ?? 'Google AI',
    agyGemini5h: wholeNumber(r.agyGemini5h),
    agyGeminiWk: wholeNumber(r.agyGeminiWk),
    agyCadence: r.agyCadence === 'weekly_only' || r.agyCadence === 'rolling_5h_weekly' ? r.agyCadence : undefined,
    agyObservedAt: isoTime(r.agyObservedAt),
    agyPrimaryResetAt: isoTime(r.agyPrimaryResetAt),
    agyWeeklyResetAt: isoTime(r.agyWeeklyResetAt),
    agyPartnerWk: wholeNumber(r.agyPartnerWk),
    flowRemaining: wholeNumber(r.flowRemaining),
    flowLimit: wholeNumber(r.flowLimit),
    cloudBalanceUsd: wholeNumber(r.cloudBalanceUsd),
    balanceScore: wholeNumber(r.balanceScore),
    coolestPoolName: shortText(r.coolestPoolName),
    unverifiedGapCount: wholeNumber(r.unverifiedGapCount) ?? 0,
  };
}

function connect() {
  const { version } = chrome.runtime.getManifest();
  const send = (message: Record<string, unknown>) => window.postMessage({ version, ...message }, window.location.origin);
  const sendTelemetry = (observations: Observations) => send({ type: 'POOLDECK_EXT_TELEMETRY_V1', sentAt: new Date().toISOString(), observations });
  const sendSaved = () => readSaved(sendTelemetry);

  send({ type: 'POOLDECK_EXT_HELLO_V1' });
  sendSaved();

  const onMessage = (ev: MessageEvent) => {
    if (ev.source !== window || ev.origin !== window.location.origin || !ev.data || typeof ev.data !== 'object') return;
    // After an update or removal of the extension, this copy of the script can no longer reach it.
    if (!chrome.runtime?.id) return window.removeEventListener('message', onMessage);
    const { type, summary } = ev.data as Record<string, unknown>;
    if (type === 'POOLDECK_REQUEST_EXT_SYNC') {
      sendSaved();
      // Ask all open provider tabs to force-rescan their live DOM (updates flow back via chrome.storage.onChanged)
      chrome.storage.local.set({ [RESCAN_NONCE_KEY]: Date.now() });
    }
    if (type === 'POOLDECK_WEB_SUMMARY_V1' && summary && typeof summary === 'object') {
      chrome.storage.local.set({ [SUM_KEY]: readSummary(summary as Record<string, unknown>) });
    }
  };
  window.addEventListener('message', onMessage);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[OBS_KEY]?.newValue) sendTelemetry(changes[OBS_KEY].newValue as Observations);
  });
}

if (isPoolDeck) connect();
