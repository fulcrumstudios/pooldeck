export type ExtensionPoolId = 'google-flow' | 'gemini-app' | 'jules' | 'notebooklm' | 'cloud-credits' | 'claude-code' | 'openai-codex';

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

function matchPctWindow(text: string, prefixRe: string, preferRemFirst: boolean): number | undefined {
  const remRe = new RegExp(`(?:${prefixRe})[\\s\\S]{0,140}?(\\d{1,3})\\s*%\\s*(?:remaining|left)\\b`, 'i');
  const usedRe = new RegExp(`(?:${prefixRe})[\\s\\S]{0,140}?(\\d{1,3})\\s*%\\s*used\\b`, 'i');
  const order = preferRemFirst ? [[remRe, false], [usedRe, true]] as const : [[usedRe, true], [remRe, false]] as const;
  for (const [re, isUsed] of order) {
    const m = text.match(re);
    if (m) return clamp(isUsed ? 100 - Number.parseInt(m[1], 10) : Number.parseInt(m[1], 10), 0, 100);
  }
  return undefined;
}

export function parseFlowPageText(rawText: string, now: Date = new Date(), surfaceHost = 'flow.google.com'): ExtensionPoolObservation | null {
  const text = rawText.slice(0, 40_000);
  if (!text.trim()) return null;
  const renew = text.match(/(?:renews?|resets?)\s+(?:on\s+)?([A-Z][a-z]{2,8}\s+\d{1,2}(?:\s+at\s+\d{1,2}:\d{2}\s*(?:AM|PM))?)/i);
  const ratio = text.match(/\b([\d,]{1,7})\s*(?:\/|of)\s*([\d,]{2,7})\s*(?:google\s+flow\s+|flow\s+|ai\s+)?credits?\b/i);
  if (ratio) {
    const remaining = parseIntFmt(ratio[1]), limit = parseIntFmt(ratio[2]);
    if (remaining !== null && limit !== null && limit >= 100 && limit <= 250_000 && remaining >= 0 && remaining <= limit) {
      return { poolId: 'google-flow', capturedAt: now.toISOString(), surfaceHost, confidence: 'high', remaining, limit, used: Math.max(0, limit - remaining), resetHintText: renew ? `Resets ${renew[1]}` : undefined, summary: `${remaining.toLocaleString()} / ${limit.toLocaleString()} Flow credits left` };
    }
  }
  for (const re of [/\b([\d,]{2,7})\s*(?:google\s+flow\s+|flow\s+|ai\s+)?credits?(?:\s+(?:remaining|left|available))?\b/i, /\b(?:google\s+flow\s+|flow\s+|ai\s+)?credits?\s*[:\-]\s*([\d,]{2,7})\b/i]) {
    const m = text.match(re);
    const remaining = m ? parseIntFmt(m[1]) : null;
    if (remaining !== null && remaining >= 0 && remaining <= 250_000) {
      return { poolId: 'google-flow', capturedAt: now.toISOString(), surfaceHost, confidence: 'high', remaining, resetHintText: renew ? `Resets ${renew[1]}` : undefined, summary: `${remaining.toLocaleString()} Flow credits remaining` };
    }
  }
  return null;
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
    return { poolId: 'gemini-app', capturedAt: now.toISOString(), surfaceHost: 'gemini.google.com', confidence: 'high', primaryRemainingPct: 0, exactPrimaryResetAt: parseRelativeResetIso(text, now), resetHintText: hint ?? 'Cooldown active', tierHint, summary: hint ? `Gemini App 5h limit reached (${hint})` : 'Gemini App 5h limit reached' };
  }
  const pctMatch = text.match(/(?:five\s*hour|5\s*-?\s*hour|daily|usage)\s+limit\s+remaining[^\d]{0,20}(\d{1,3})%/i);
  if (!pctMatch) return null;
  const pct = clamp(Number.parseInt(pctMatch[1], 10), 0, 100);
  return { poolId: 'gemini-app', capturedAt: now.toISOString(), surfaceHost: 'gemini.google.com', confidence: 'high', primaryRemainingPct: pct, exactPrimaryResetAt: parseRelativeResetIso(text, now), tierHint, summary: `Gemini App ${pct}% remaining` };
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

export function parseClaudeUsagePageText(rawText: string, now: Date = new Date()): ExtensionPoolObservation | null {
  const text = rawText.slice(0, 40_000);
  if (!text.trim()) return null;
  const tierMatch = text.match(/\bClaude\s+(Max\s*(?:20x|5x)|Pro|Ultra)\b/i);
  const tierHint = tierMatch ? `Claude ${tierMatch[1].replace(/\s+/g, ' ')}` : undefined;
  const hitWall = /(?:you(?:'|’)ve\s+reached\s+your\s+(?:session|usage|claude)\s+limit|message\s+limit\s+reached|usage\s+limit\s+reached)/i.test(text);
  const primary = matchPctWindow(text, 'current\\s+session|5\\s*-?\\s*hour(?:\\s+limit)?|session\\s+limit', false) ?? (hitWall ? 0 : undefined);
  const weekly = matchPctWindow(text, 'weekly\\s+(?:limits?|usage)|all\\s+models|7\\s*-?\\s*day(?:\\s+limit)?', false);
  if (primary === undefined && weekly === undefined) return null;
  const resetHint = text.match(/resets?\s+(?:in\s+\d+\s*(?:hr|h|hour|min|m)[^\n.]{0,20}|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[^\n.]{0,24}|\d{1,2}:\d{2}\s*(?:AM|PM))/i)?.[0].trim();
  const parts = [primary !== undefined ? `${primary}% 5h left` : '', weekly !== undefined ? `${weekly}% wk left` : ''].filter(Boolean);
  return { poolId: 'claude-code', capturedAt: now.toISOString(), surfaceHost: 'claude.ai', confidence: 'high', primaryRemainingPct: primary ?? weekly, weeklyRemainingPct: weekly, exactPrimaryResetAt: parseRelativeResetIso(text, now), resetHintText: resetHint, tierHint, summary: `Claude.ai: ${parts.join(' · ')}` };
}

export function parseChatGptUsagePageText(rawText: string, now: Date = new Date()): ExtensionPoolObservation | null {
  const text = rawText.slice(0, 40_000);
  if (!/(?:codex|usage\s+limits?|5\s*-?\s*hour|weekly\s+usage|rate\s+limit|plan\s+usage)/i.test(text)) return null;
  const tierMatch = text.match(/\bChatGPT\s+(Pro|Plus|Team)\b/i);
  const tierHint = tierMatch ? `ChatGPT ${tierMatch[1]}` : undefined;
  const hitWall = /(?:you(?:'|’)ve\s+reached\s+(?:your\s+)?(?:codex|usage|message)\s+limit|usage\s+limit\s+reached)/i.test(text);
  const primary = matchPctWindow(text, '5\\s*-?\\s*hour(?:\\s+usage)?(?:\\s+limit)?|session\\s+limit', true) ?? (hitWall ? 0 : undefined);
  const weekly = matchPctWindow(text, 'weekly(?:\\s+usage)?(?:\\s+limit)?|7\\s*-?\\s*day(?:\\s+limit)?', true);
  if (primary === undefined && weekly === undefined) return null;
  const resetHint = text.match(/resets?\s+(?:in\s+\d+\s*(?:hr|h|hour|min|m)[^\n.]{0,20}|on\s+[A-Z][a-z]{2,8}\s+\d{1,2})/i)?.[0].trim();
  const parts = [primary !== undefined ? `${primary}% 5h left` : '', weekly !== undefined ? `${weekly}% wk left` : ''].filter(Boolean);
  return { poolId: 'openai-codex', capturedAt: now.toISOString(), surfaceHost: 'chatgpt.com', confidence: 'high', primaryRemainingPct: primary ?? weekly, weeklyRemainingPct: weekly, exactPrimaryResetAt: parseRelativeResetIso(text, now), resetHintText: resetHint, tierHint, summary: `ChatGPT / Codex: ${parts.join(' · ')}` };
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
  return null;
}
