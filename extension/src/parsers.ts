export type ExtensionPoolId = 'google-flow' | 'gemini-app' | 'jules' | 'notebooklm' | 'cloud-credits' | 'claude-code' | 'openai-codex' | 'xai-grok';

export interface ExtensionPoolObservation {
  poolId: ExtensionPoolId;
  capturedAt: string;
  surfaceHost: string;
  confidence: 'high' | 'medium';
  remaining?: number;
  used?: number;
  limit?: number;
  primaryRemainingPct?: number;
  weeklyRemainingPct?: number;
  secondaryUsed?: number;
  resetHintText?: string;
  exactPrimaryResetAt?: string | null;
  exactWeeklyResetAt?: string | null;
  tierHint?: string;
  activePromoUsd?: number;
  prepayBalanceUsd?: number | null;
  apiBillingMode?: 'prepay_ai_studio' | 'postpay_gcp';
  summary: string;
}

const parseIntFmt = (raw: string): number | null => (/^\d+$/.test(raw.replace(/,/g, '').trim()) ? Number.parseInt(raw.replace(/,/g, '').trim(), 10) : null);
const parseUsd = (raw: string): number | null => {
  const n = raw.replace(/−/g, '-').replace(/[$,\s]/g, '').trim();
  return /^-?\d+(?:\.\d{1,2})?$/.test(n) ? Math.round(Number.parseFloat(n) * 100) / 100 : null;
};
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

function parseRelativeResetIso(text: string, now: Date): string | null {
  const m = text.match(/(?:resets?|refreshes?|available again|try again)\s+(?:in\s+)?(?:(\d{1,2})\s*(?:hours?|hrs?|h)\b)?\s*(?:and\s+)?(?:(\d{1,2})\s*(?:minutes?|mins?|m)\b)?/i);
  if (!m || (!m[1] && !m[2])) return null;
  const mins = (m[1] ? Number.parseInt(m[1], 10) : 0) * 60 + (m[2] ? Number.parseInt(m[2], 10) : 0);
  return mins > 0 && mins <= 1440 ? new Date(now.getTime() + mins * 60_000).toISOString() : null;
}

/** "until 3:45 PM", read as the next time the clock shows that. Half a day ahead or more means the notice is an old one. */
function parseClockResetIso(text: string, now: Date): string | null {
  const m = text.match(/(?:until|resets?\s+at|again\s+at)\s+(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\b/i);
  if (!m) return null;
  const at = new Date(now);
  at.setHours((Number(m[1]) % 12) + (m[3].toUpperCase() === 'PM' ? 12 : 0), Number(m[2] ?? 0), 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at.getTime() - now.getTime() < 12 * 3600_000 ? at.toISOString() : null;
}

interface QuotaWindow { remainingPct?: number; resetAt?: string | null; idle?: boolean; }

const IDLE_WINDOW_RE = /(?:starts?\s+when\s+(?:you\s+send|a\s+message)|not\s+started|ready\s+to\s+use)/i;

/** Reads what the page says under a window's heading, up to the heading of the other window. */
function readWindow(text: string, heading: string, otherHeading: string, now: Date): QuotaWindow {
  for (const found of text.matchAll(new RegExp(heading, 'gi'))) {
    const start = found.index + found[0].length;
    const [section] = text.slice(start, start + 220).split(new RegExp(otherHeading, 'i'));
    const pct = section.match(/(\d{1,3})\s*%\s*(used|remaining|left)\b/i);
    if (pct) {
      const shown = clamp(Number.parseInt(pct[1], 10), 0, 100);
      return { remainingPct: pct[2].toLowerCase() === 'used' ? 100 - shown : shown, resetAt: parseRelativeResetIso(section, now) };
    }
    if (IDLE_WINDOW_RE.test(section)) {
      return { idle: true };
    }
  }
  return {};
}

const FLOW_CREDITS = '(?:google\\s+flow|flow|ai)\\s+credits?';
/** Only numbers the page calls Flow or AI credits, or says are left. A bare "100 credits" is the price of a clip. */
const FLOW_BALANCES = [
  new RegExp(`(?<![\\d.,])([\\d,]{1,7})\\s*${FLOW_CREDITS}\\b`, 'gi'),
  /(?<![\d.,])([\d,]{1,7})\s*credits?\s+(?:remaining|left|available)\b/gi,
  /\b(?:have|balance(?:\s+of)?|remaining|left|available)\s*:?\s*([\d,]{1,7})\s*credits?\b/gi,
  new RegExp(`\\b(?:${FLOW_CREDITS}|credits?)(?:\\s+(?:remaining|left|available|balance))?\\s*[:\\-]\\s*([\\d,]{1,7})\\b`, 'gi'),
];
const PRICE_OR_OFFER_BEFORE = /\b(?:costs?|us(?:e|es|ing)|spends?|needs?|requires?|get|buy|add|top\s*-?\s*up|up\s+to|includes?|upgrade\b[^·|\n]*)\s*[:+]?\s*$/i;
const PRICE_OR_OFFER_AFTER = /^\s*(?:\/|per\b|each\b|every\b|an?\s+month|monthly|for\s+[$€£])/i;

function readFlowBalance(text: string): number | null {
  for (const re of FLOW_BALANCES) {
    for (const m of text.matchAll(re)) {
      const isPriceOrOffer = PRICE_OR_OFFER_BEFORE.test(text.slice(Math.max(0, m.index - 60), m.index)) || PRICE_OR_OFFER_AFTER.test(text.slice(m.index + m[0].length));
      const credits = parseIntFmt(m[1]);
      if (!isPriceOrOffer && credits !== null && credits <= 250_000) return credits;
    }
  }
  return null;
}

export function parseFlowPageText(rawText: string, now: Date = new Date(), surfaceHost = 'flow.google.com'): ExtensionPoolObservation | null {
  const text = rawText.slice(0, 40_000);
  if (!text.trim()) return null;
  const renew = text.match(/(?:renews?|resets?)\s+(?:on\s+)?([A-Z][a-z]{2,8}\s+\d{1,2}(?:\s+at\s+\d{1,2}:\d{2}\s*(?:AM|PM))?)/i);
  const resetHintText = renew ? `Resets ${renew[1]}` : undefined;
  const ratio = text.match(/(?<![\d.,])([\d,]{1,7})\s*(?:\/|of)\s*([\d,]{2,7})\s*(?:google\s+flow\s+|flow\s+|ai\s+)?credits?(\s+(?:used|spent))?\b/i);
  if (ratio) {
    const first = parseIntFmt(ratio[1]), limit = parseIntFmt(ratio[2]);
    if (first !== null && limit !== null && limit >= 100 && limit <= 250_000 && first <= limit) {
      const remaining = ratio[3] ? limit - first : first;
      return { poolId: 'google-flow', capturedAt: now.toISOString(), surfaceHost, confidence: 'high', remaining, limit, used: limit - remaining, resetHintText, summary: `${remaining.toLocaleString()} / ${limit.toLocaleString()} Flow credits left` };
    }
  }
  const remaining = readFlowBalance(text);
  if (remaining === null) return null;
  return { poolId: 'google-flow', capturedAt: now.toISOString(), surfaceHost, confidence: 'high', remaining, resetHintText, summary: `${remaining.toLocaleString()} Flow credits remaining` };
}

export function parseAiStudioBillingPageText(rawText: string, now: Date = new Date()): ExtensionPoolObservation | null {
  const text = rawText.slice(0, 40_000);
  if (!/(?:eligible\s+gcp\s+credits|credit\s+balance|prepay|buy\s+credits|CREDIT_TYPE_MONTHLY|auto-reload|available\s+credits)/i.test(text)) return null;
  let activePromoUsd: number | undefined, limitUsd: number | undefined, prepayBalanceUsd: number | undefined;
  const ratio = text.match(/\$(\d{1,4}(?:,\d{3})*(?:\.\d{2})?)\s+of\s+\$(\d{1,4}(?:,\d{3})*(?:\.\d{2})?)\s+available/i);
  if (ratio) {
    const rem = parseUsd(ratio[1]), lim = parseUsd(ratio[2]);
    if (rem !== null && lim !== null && lim > 0 && lim <= 2000 && rem >= 0 && rem <= lim) { activePromoUsd = rem; limitUsd = lim; }
  }
  if (activePromoUsd === undefined) {
    const elig = text.match(/\$(\d{1,5}(?:,\d{3})*(?:\.\d{2})?)\s+eligible\s+(?:gcp|cloud)\s+credits?/i);
    const rem = elig ? parseUsd(elig[1]) : null;
    if (rem !== null && rem >= 0 && rem <= 10_000) activePromoUsd = rem;
  }
  for (const re of [/(?:prepay(?:\s+credit)?\s+balance|credit\s+balance|available\s+prepay(?:\s+credits?)?)\s*[:\n\s]*([−-]?\$?\d{1,5}(?:,\d{3})*(?:\.\d{2})?)/i, /([−-]\$\d{1,4}(?:\.\d{2})?)\s*(?:prepay|to\s+keep\s+your\s+services\s+running)/i]) {
    const m = text.match(re);
    const v = m ? parseUsd(m[1]) : null;
    if (v !== null && v >= -500 && v <= 10_000) { prepayBalanceUsd = v; break; }
  }
  if (activePromoUsd === undefined && prepayBalanceUsd === undefined) return null;
  const apiBillingMode = /(?:buy\s+credits|prepay|auto-reload|manual\s+payments)/i.test(text) ? 'prepay_ai_studio' : 'postpay_gcp';
  const parts = [activePromoUsd !== undefined ? `$${activePromoUsd.toFixed(2)} promo credits` : '', prepayBalanceUsd !== undefined ? `Prepay ${prepayBalanceUsd < 0 ? '-' : ''}$${Math.abs(prepayBalanceUsd).toFixed(2)}` : ''].filter(Boolean);
  return {
    poolId: 'cloud-credits', capturedAt: now.toISOString(), surfaceHost: 'aistudio.google.com', confidence: 'high',
    activePromoUsd, limit: limitUsd, used: activePromoUsd !== undefined && limitUsd !== undefined ? Math.max(0, Math.round((limitUsd - activePromoUsd) * 100) / 100) : undefined,
    prepayBalanceUsd, apiBillingMode, summary: `AI Studio Billing: ${parts.join(' · ')}`,
  };
}

export function parseGeminiAppPageText(rawText: string, now: Date = new Date()): ExtensionPoolObservation | null {
  const text = rawText.slice(0, 40_000);
  if (!text.trim()) return null;
  const tierMatch = text.match(/\bGoogle\s+AI\s+(Ultra|Pro|Plus)\b/i);
  const tierHint = tierMatch ? `Google AI ${tierMatch[1]}` : undefined;
  if (/(?:you(?:'|’)ve\s+reached\s+(?:your\s+)?(?:usage\s+)?limit|limit\s+reached\s+until|temporarily\s+limited|switch\s+to\s+another\s+model\s+until)/i.test(text)) {
    const hint = text.match(/(?:until|resets?\s+(?:at|in))\s+([0-9]{1,2}(?::[0-9]{2})?\s*(?:AM|PM|h|hr|min)[^\n.]{0,18})/i)?.[0].trim();
    return { poolId: 'gemini-app', capturedAt: now.toISOString(), surfaceHost: 'gemini.google.com', confidence: 'high', primaryRemainingPct: 0, exactPrimaryResetAt: parseRelativeResetIso(text, now) ?? parseClockResetIso(text, now), resetHintText: hint ?? 'Cooldown active', tierHint, summary: hint ? `Gemini App 5h limit reached (${hint})` : 'Gemini App 5h limit reached' };
  }
  const pctMatch = text.match(/(?:five\s*hour|5\s*-?\s*hour|daily|usage)\s+limit\s+remaining[^\d]{0,20}(\d{1,3})%/i);
  const fiveHrRem = text.match(/(?:five\s*hour|5\s*-?\s*hour|daily|usage)\s+limit[\s\S]{0,80}?(\d{1,3})\s*%\s*(?:remaining|left)\b/i);
  const fiveHrUsed = text.match(/(?:five\s*hour|5\s*-?\s*hour|daily|usage)\s+limit[\s\S]{0,80}?(\d{1,3})\s*%\s*used\b/i);
  const weeklyRem = text.match(/(?:weekly(?:\s+usage)?(?:\s+limit)?|7\s*-?\s*day(?:\s+limit)?)[\s\S]{0,80}?(\d{1,3})\s*%\s*(?:remaining|left)\b/i);
  const weeklyUsed = text.match(/(?:weekly(?:\s+usage)?(?:\s+limit)?|7\s*-?\s*day(?:\s+limit)?)[\s\S]{0,80}?(\d{1,3})\s*%\s*used\b/i);

  let primaryRemainingPct: number | undefined;
  let weeklyRemainingPct: number | undefined;
  if (pctMatch) primaryRemainingPct = clamp(Number.parseInt(pctMatch[1], 10), 0, 100);
  else if (fiveHrRem) primaryRemainingPct = clamp(Number.parseInt(fiveHrRem[1], 10), 0, 100);
  else if (fiveHrUsed) primaryRemainingPct = clamp(100 - Number.parseInt(fiveHrUsed[1], 10), 0, 100);

  if (weeklyRem) weeklyRemainingPct = clamp(Number.parseInt(weeklyRem[1], 10), 0, 100);
  else if (weeklyUsed) weeklyRemainingPct = clamp(100 - Number.parseInt(weeklyUsed[1], 10), 0, 100);

  if (primaryRemainingPct === undefined && weeklyRemainingPct === undefined) return null;
  const resolvedPrimary = primaryRemainingPct ?? weeklyRemainingPct!;
  return {
    poolId: 'gemini-app',
    capturedAt: now.toISOString(),
    surfaceHost: 'gemini.google.com',
    confidence: 'high',
    primaryRemainingPct: resolvedPrimary,
    weeklyRemainingPct,
    exactPrimaryResetAt: parseRelativeResetIso(text, now),
    tierHint,
    summary:
      weeklyRemainingPct !== undefined
        ? `Gemini App ${resolvedPrimary}% 5h · ${weeklyRemainingPct}% wk`
        : `Gemini App ${resolvedPrimary}% remaining`,
  };
}

export function parseJulesPageText(rawText: string, now: Date = new Date()): ExtensionPoolObservation | null {
  const text = rawText.slice(0, 40_000);
  if (!text.trim()) return null;
  const conc = text.match(/\b(\d{1,2})\s+(?:active|running|in\s+progress)\s+tasks?\b/i);
  const secondaryUsed = conc ? clamp(Number.parseInt(conc[1], 10), 0, 60) : undefined;
  const ratio = text.match(/daily\s+(?:session|task)\s+limit\s*(?:\(|:|\s)\s*(\d{1,4})\s*(?:\/|of)\s*(\d{1,4})\s*\)?/i) ?? text.match(/\b(\d{1,4})\s*(?:\/|of)\s*(\d{1,4})\s*(?:daily\s+)?(?:tasks?|sessions?)\b/i);
  if (ratio) {
    const first = Number.parseInt(ratio[1], 10), limit = Number.parseInt(ratio[2], 10);
    if (limit >= 5 && limit <= 1000 && first >= 0 && first <= limit) {
      const isRem = !/daily\s+(?:session|task)\s+limit/i.test(ratio[0]) && /remaining|left/i.test(text.slice(ratio.index ?? 0, (ratio.index ?? 0) + ratio[0].length + 24));
      const used = isRem ? limit - first : first;
      return { poolId: 'jules', capturedAt: now.toISOString(), surfaceHost: 'jules.google.com', confidence: 'high', used, limit, remaining: limit - used, secondaryUsed, summary: `${limit - used} / ${limit} Jules daily tasks left` };
    }
  }
  const remOnly = text.match(/\b(\d{1,4})\s*(?:daily\s+)?(?:tasks?|sessions?)\s+(?:remaining|left)(?:\s+today)?\b/i);
  if (remOnly) {
    const remaining = Number.parseInt(remOnly[1], 10);
    if (remaining >= 0 && remaining <= 1000) return { poolId: 'jules', capturedAt: now.toISOString(), surfaceHost: 'jules.google.com', confidence: 'medium', remaining, secondaryUsed, summary: `${remaining} Jules daily tasks left` };
  }
  return null;
}

export function parseNotebookLmPageText(rawText: string, now: Date = new Date()): ExtensionPoolObservation | null {
  const text = rawText.slice(0, 40_000);
  if (!text.trim()) return null;
  const tierMatch = text.match(/\bNotebookLM\s+(Plus|Ultra|Pro)\b/i);
  const tierHint = tierMatch ? `NotebookLM ${tierMatch[1]}` : undefined;
  const ratio = text.match(/\b(\d{1,3})\s*(?:\/|of)\s*(\d{1,3})\s*(?:daily\s+)?(?:audio|video)?\s*overviews?\b/i);
  if (ratio) {
    const first = Number.parseInt(ratio[1], 10), limit = Number.parseInt(ratio[2], 10);
    if (limit >= 3 && limit <= 200 && first >= 0 && first <= limit) {
      const isRem = /remaining|left/i.test(text.slice(ratio.index ?? 0, (ratio.index ?? 0) + ratio[0].length + 24));
      const used = isRem ? limit - first : first;
      return { poolId: 'notebooklm', capturedAt: now.toISOString(), surfaceHost: 'notebooklm.google.com', confidence: 'high', used, limit, remaining: limit - used, tierHint, summary: `${limit - used} / ${limit} NotebookLM overviews left` };
    }
  }
  const remOnly = text.match(/\b(\d{1,3})\s*(?:audio|video)?\s*overviews?\s+(?:remaining|left)(?:\s+today)?\b/i);
  if (remOnly) {
    const remaining = Number.parseInt(remOnly[1], 10);
    if (remaining >= 0 && remaining <= 200) return { poolId: 'notebooklm', capturedAt: now.toISOString(), surfaceHost: 'notebooklm.google.com', confidence: 'medium', remaining, tierHint, summary: `${remaining} NotebookLM overviews left today` };
  }
  return null;
}

/** Both windows of a usage page. One the page does not show stays unknown; reaching the limit empties the 5-hour one. */
function readUsagePage(text: string, fiveHourHeading: string, weeklyHeading: string, hitWall: boolean, now: Date) {
  const fiveHour = readWindow(text, fiveHourHeading, weeklyHeading, now);
  const weekly = readWindow(text, weeklyHeading, fiveHourHeading, now).remainingPct;
  const isEmpty = fiveHour.remainingPct === undefined && hitWall;
  // Post-reset idle wording ("Starts when you send a message") means 100% 5h when weekly headroom is also full (or unspecified).
  const isIdleFull = fiveHour.remainingPct === undefined && !hitWall && Boolean(fiveHour.idle) && (weekly === undefined || weekly === 100);
  return {
    primary: isEmpty ? 0 : isIdleFull ? 100 : fiveHour.remainingPct,
    weekly,
    exactPrimaryResetAt: isEmpty ? parseRelativeResetIso(text, now) : isIdleFull ? null : fiveHour.resetAt,
  };
}

export function parseClaudeUsagePageText(rawText: string, now: Date = new Date()): ExtensionPoolObservation | null {
  const text = rawText.slice(0, 40_000);
  if (!text.trim()) return null;
  const tierMatch = text.match(/\bClaude\s+(Max\s*(?:20x|5x)|Pro|Ultra)\b/i);
  const tierHint = tierMatch ? `Claude ${tierMatch[1].replace(/\s+/g, ' ')}` : undefined;
  const hitWall = /(?:you(?:'|’)ve\s+reached\s+your\s+(?:session|usage|claude)\s+limit|message\s+limit\s+reached|usage\s+limit\s+reached)/i.test(text);
  const session = 'current\\s+session|5\\s*-?\\s*hour(?:\\s+limit)?|session\\s+limit';
  const week = 'weekly\\s+(?:limits?|usage)|all\\s+models|7\\s*-?\\s*day(?:\\s+limit)?';
  const { primary, weekly, exactPrimaryResetAt } = readUsagePage(text, session, week, hitWall, now);
  if (primary === undefined && weekly === undefined) return null;
  const resetHint = text.match(/resets?\s+(?:in\s+\d+\s*(?:hr|h|hour|min|m)[^\n.]{0,20}|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[^\n.]{0,24}|\d{1,2}:\d{2}\s*(?:AM|PM))/i)?.[0].trim();
  const parts = [primary !== undefined ? `${primary}% 5h left` : '', weekly !== undefined ? `${weekly}% wk left` : ''].filter(Boolean);
  return { poolId: 'claude-code', capturedAt: now.toISOString(), surfaceHost: 'claude.ai', confidence: 'high', primaryRemainingPct: primary, weeklyRemainingPct: weekly, exactPrimaryResetAt, resetHintText: resetHint, tierHint, summary: `Claude.ai: ${parts.join(' · ')}` };
}

export function parseChatGptUsagePageText(rawText: string, now: Date = new Date()): ExtensionPoolObservation | null {
  const text = rawText.slice(0, 40_000);
  if (!/(?:codex|usage\s+limits?|5\s*-?\s*hour|weekly\s+usage|rate\s+limit|plan\s+usage)/i.test(text)) return null;
  const tierMatch = text.match(/\bChatGPT\s+(Pro|Plus|Team)\b/i);
  const tierHint = tierMatch ? `ChatGPT ${tierMatch[1]}` : undefined;
  const hitWall = /(?:you(?:'|’)ve\s+reached\s+(?:your\s+)?(?:codex|usage|message)\s+limit|usage\s+limit\s+reached)/i.test(text);
  const fiveHours = '5\\s*-?\\s*hour(?:\\s+usage)?(?:\\s+limit)?|session\\s+limit';
  const week = 'weekly(?:\\s+usage)?(?:\\s+limit)?|7\\s*-?\\s*day(?:\\s+limit)?';
  const { primary, weekly, exactPrimaryResetAt } = readUsagePage(text, fiveHours, week, hitWall, now);
  if (primary === undefined && weekly === undefined) return null;
  const resetHint = text.match(/resets?\s+(?:in\s+\d+\s*(?:hr|h|hour|min|m)[^\n.]{0,20}|on\s+[A-Z][a-z]{2,8}\s+\d{1,2})/i)?.[0].trim();
  const parts = [primary !== undefined ? `${primary}% 5h left` : '', weekly !== undefined ? `${weekly}% wk left` : ''].filter(Boolean);
  return { poolId: 'openai-codex', capturedAt: now.toISOString(), surfaceHost: 'chatgpt.com', confidence: 'high', primaryRemainingPct: primary, weeklyRemainingPct: weekly, exactPrimaryResetAt, resetHintText: resetHint, tierHint, summary: `ChatGPT / Codex: ${parts.join(' · ')}` };
}

export function parseGrokUsagePageText(rawText: string, now: Date = new Date()): ExtensionPoolObservation | null {
  const text = rawText.slice(0, 40_000);
  if (!/(?:weekly\s+(?:usage|limit|pool)|shared\s+(?:weekly\s+)?pool|included\s+usage|usage\s+limits?|rate\s+limit)/i.test(text)) return null;
  const tierMatch = text.match(/\bGrok\s+(Ultra|Super|Premium|Plus)\b/i);
  const tierHint = tierMatch ? `Grok ${tierMatch[1]}` : undefined;
  const hitWall = /(?:you(?:'|’)ve\s+reached\s+(?:your\s+)?(?:weekly|usage|grok)\s+limit|usage\s+limit\s+reached|weekly\s+pool\s+(?:exhausted|reached))/i.test(text);
  const weeklyRem = text.match(/(?:weekly(?:\s+(?:usage|pool|limit))?|shared\s+(?:weekly\s+)?pool|included\s+usage|7\s*-?\s*day(?:\s+limit)?)[\s\S]{0,120}?(\d{1,3})\s*%\s*(?:remaining|left)\b/i);
  const weeklyUsed = text.match(/(?:weekly(?:\s+(?:usage|pool|limit))?|shared\s+(?:weekly\s+)?pool|included\s+usage|7\s*-?\s*day(?:\s+limit)?)[\s\S]{0,120}?(\d{1,3})\s*%\s*used\b/i);
  let weekly: number | undefined;
  if (weeklyRem) weekly = clamp(Number.parseInt(weeklyRem[1], 10), 0, 100);
  else if (weeklyUsed) weekly = clamp(100 - Number.parseInt(weeklyUsed[1], 10), 0, 100);
  else if (hitWall) weekly = 0;
  if (weekly === undefined) return null;
  const resetHint = text.match(/resets?\s+(?:in\s+\d+\s*(?:d|days?|hr|h|hours?|min|m)[^\n.]{0,20}|on\s+[A-Z][a-z]{2,8}\s+\d{1,2}|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[^\n.]{0,24})/i)?.[0].trim();
  return {
    poolId: 'xai-grok',
    capturedAt: now.toISOString(),
    surfaceHost: 'grok.com',
    confidence: 'high',
    primaryRemainingPct: weekly,
    weeklyRemainingPct: weekly,
    resetHintText: resetHint,
    tierHint,
    summary: `Grok: ${weekly}% wk left`,
  };
}

export function parseSurfaceText(hostname: string, rawText: string, now: Date = new Date()): ExtensionPoolObservation | null {
  const host = hostname.toLowerCase();
  if (host === 'flow.google.com' || host === 'labs.google' || host.endsWith('.labs.google')) return parseFlowPageText(rawText, now, host);
  if (host === 'aistudio.google.com') return parseAiStudioBillingPageText(rawText, now);
  if (host === 'gemini.google.com') return parseGeminiAppPageText(rawText, now);
  if (host === 'jules.google.com' || host === 'jules.google') return parseJulesPageText(rawText, now);
  if (host === 'notebooklm.google.com') return parseNotebookLmPageText(rawText, now);
  if (host === 'claude.ai' || host.endsWith('.claude.ai')) return parseClaudeUsagePageText(rawText, now);
  if (host === 'chatgpt.com' || host.endsWith('.chatgpt.com')) return parseChatGptUsagePageText(rawText, now);
  if (host === 'grok.com' || host.endsWith('.grok.com')) return parseGrokUsagePageText(rawText, now);
  return null;
}
