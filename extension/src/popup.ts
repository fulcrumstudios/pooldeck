import type { ExtensionPoolId } from './parsers';
import { currentNumbers, readSaved, type Observations, type WebSummary } from './saved';

/** Google shuts Jules down at the end of 2026 (see `JULES_SUNSET_ISO` in the app). */
const hasJules = Date.now() < Date.parse('2026-12-31T23:59:59Z');

const SURFACES: Array<{ id: ExtensionPoolId; label: string; url: string }> = [
  { id: 'google-flow', label: 'Google Flow', url: 'https://flow.google.com/' },
  { id: 'cloud-credits', label: 'AI Studio Billing', url: 'https://aistudio.google.com/billing' },
  { id: 'gemini-app', label: 'Gemini App', url: 'https://gemini.google.com/app' },
  ...(hasJules ? [{ id: 'jules', label: 'Jules Agent', url: 'https://jules.google.com/' } as const] : []),
  { id: 'notebooklm', label: 'NotebookLM', url: 'https://notebooklm.google.com/' },
];

const OPTIONAL: Array<{ id: ExtensionPoolId; label: string; origin: string; url: string }> = [
  { id: 'claude-code', label: 'Claude.ai Usage', origin: 'https://claude.ai/*', url: 'https://claude.ai/settings/usage' },
  { id: 'openai-codex', label: 'ChatGPT / Codex', origin: 'https://chatgpt.com/*', url: 'https://chatgpt.com/codex/settings/usage' },
  { id: 'xai-grok', label: 'Grok / Grok Build', origin: 'https://grok.com/*', url: 'https://grok.com/' },
];

const fmtAge = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (m < 1) return 'just now';
  return m < 60 ? `${m}m ago` : m < 48 * 60 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

const el = (tag: string, cls: string, text?: string) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

const link = (text: string, href: string) => {
  const a = el('a', 'row-link', text) as HTMLAnchorElement;
  a.href = href; a.target = '_blank'; a.rel = 'noreferrer';
  return a;
};

const setText = (id: string, val: string, cls?: string) => {
  const n = document.getElementById(id);
  if (!n) return;
  n.textContent = val;
  if (cls) n.className = cls;
};

/** One line of a list: what was read last from this page, or `hint` when nothing was. */
function surfaceRow(label: string, observations: Observations, id: ExtensionPoolId, hint: string, action: HTMLElement) {
  const o = observations[id];
  const row = el('div', 'row');
  const left = el('div', '');
  const meta = el('div', 'row-meta', o ? `${o.summary} · Captured ${fmtAge(o.capturedAt)}` : hint);
  left.append(el('div', 'row-name', label), meta);
  row.append(left, action);
  return { row, setHint: (text: string) => { if (!o) meta.textContent = text; } };
}

function optionalRow(sf: (typeof OPTIONAL)[number], observations: Observations) {
  const btn = el('button', 'opt-btn', 'Enable') as HTMLButtonElement;
  const actions = el('div', 'act-wrap');
  actions.append(btn, link('Open ↗', sf.url));
  const { row, setHint } = surfaceRow(sf.label, observations, sf.id, 'Disabled · 1-click opt-in', actions);

  let enabled = false;
  const show = (on: boolean) => {
    enabled = on;
    btn.textContent = on ? 'Enabled ✓' : 'Enable';
    btn.classList.toggle('on', on);
    setHint(on ? 'Open usage page once to capture %' : 'Disabled · 1-click opt-in');
  };
  btn.type = 'button';
  // Chrome only shows its permission prompt right after a click, so nothing may come before the request.
  btn.onclick = async () => {
    const origins = [sf.origin];
    if (!enabled) show(await chrome.permissions.request({ origins }));
    else if (await chrome.permissions.remove({ origins })) show(false);
  };
  void chrome.permissions.contains({ origins: [sf.origin] }).then(show);
  return row;
}

function routeButton([task, target, url]: [string, string, string]) {
  const b = el('button', 'route-btn') as HTMLButtonElement;
  b.type = 'button'; b.onclick = () => window.open(url, '_blank', 'noopener,noreferrer');
  b.append(el('div', 'route-title', task), el('div', 'route-target', `→ ${target}`));
  return b;
}

function renderPopup(observations: Observations, s: WebSummary) {
  const { agyPct, flowCredits, cloudUsd } = currentNumbers(observations, s);
  setText('tier-pill', s.tierName || 'Google AI');
  setText('sync-subtitle', typeof s.balanceScore === 'number' ? `Balance ${s.balanceScore}/100 · Coolest: ${s.coolestPoolName || 'Flow'}` : 'Read-only companion · Zero backend');
  if (agyPct !== null) setText('kpi-agy', `${agyPct}%`, `kpi-val ${agyPct <= 20 ? 'badge-hot' : agyPct <= 50 ? 'badge-warn' : 'badge-ok'}`);
  setText('kpi-flow', flowCredits === null ? '--' : flowCredits.toLocaleString());
  setText('kpi-cloud', cloudUsd === null ? '--' : `$${Math.round(cloudUsd)}`);
  if (typeof s.unverifiedGapCount === 'number' && s.unverifiedGapCount > 0) setText('audit-cta', `Fill ${s.unverifiedGapCount} Gaps`);

  document.getElementById('surface-list')?.replaceChildren(
    ...SURFACES.map((sf) => surfaceRow(sf.label, observations, sf.id, 'Open tab once to auto-capture', link(observations[sf.id] ? 'Open ↗' : 'Visit ↗', sf.url)).row)
  );
  document.getElementById('optional-surface-list')?.replaceChildren(...OPTIONAL.map((sf) => optionalRow(sf, observations)));

  const hasFlow = flowCredits === null || flowCredits > 20;
  const agyHot = agyPct !== null && agyPct <= 20;
  const routes: Array<[string, string, string]> = [
    ['Icons / Images', hasFlow ? 'Google Flow' : 'Gemini App', hasFlow ? 'https://labs.google/fx/tools/flow' : 'https://gemini.google.com/app'],
    ['Video / Trailer', hasFlow ? 'Flow (Veo 3.1)' : 'NotebookLM', hasFlow ? 'https://labs.google/fx/tools/flow' : 'https://notebooklm.google.com/'],
    ['Tests & PRs', hasJules ? 'Jules Agent' : 'Gemini CLI', hasJules ? 'https://jules.google.com/' : 'https://github.com/google-gemini/gemini-cli'],
    ['Code Review', agyHot ? 'AGY 3P Partner' : 'Antigravity', 'https://antigravity.google/'],
  ];
  document.getElementById('router-grid')?.replaceChildren(...routes.map(routeButton));
}

readSaved(renderPopup);
