import type { ExtensionPoolId, ExtensionPoolObservation } from './parsers';

const OBS_KEY = 'pooldeck_ext_observations';
const SUM_KEY = 'pooldeck_web_summary';
interface StoredSummary { tierName?: string; agyGemini5h?: number | null; flowRemaining?: number | null; cloudBalanceUsd?: number | null; balanceScore?: number | null; coolestPoolName?: string | null; unverifiedGapCount?: number; }

const SURFACES: Array<{ id: ExtensionPoolId; label: string; url: string }> = [
  { id: 'google-flow', label: 'Google Flow', url: 'https://flow.google.com/' },
  { id: 'cloud-credits', label: 'AI Studio Billing', url: 'https://aistudio.google.com/billing' },
  { id: 'gemini-app', label: 'Gemini App', url: 'https://gemini.google.com/app' },
  { id: 'jules', label: 'Jules Agent', url: 'https://jules.google.com/' },
  { id: 'notebooklm', label: 'NotebookLM', url: 'https://notebooklm.google.com/' },
];

const OPTIONAL: Array<{ id: ExtensionPoolId; label: string; origin: string; url: string }> = [
  { id: 'claude-code', label: 'Claude.ai Usage', origin: 'https://claude.ai/*', url: 'https://claude.ai/settings/usage' },
  { id: 'openai-codex', label: 'ChatGPT / Codex', origin: 'https://chatgpt.com/*', url: 'https://chatgpt.com/codex/settings/usage' },
];

const fmtAge = (iso?: string) => {
  if (!iso) return 'Not visited yet';
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return m < 1 ? 'Captured just now' : m < 60 ? `Captured ${m}m ago` : `Captured ${Math.round(m / 60)}h ago`;
};

const el = (tag: string, cls: string, text?: string) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

function renderPopup(obsMap: Record<string, ExtensionPoolObservation>, s: StoredSummary) {
  const setText = (id: string, val: string, cls?: string) => {
    const n = document.getElementById(id);
    if (!n) return;
    n.textContent = val;
    if (cls) n.className = cls;
  };
  setText('tier-pill', s.tierName || 'Google AI');
  setText('sync-subtitle', typeof s.balanceScore === 'number' ? `Balance ${s.balanceScore}/100 · Coolest: ${s.coolestPoolName || 'Flow'}` : 'Read-only companion · Zero backend');
  if (typeof s.agyGemini5h === 'number') setText('kpi-agy', `${s.agyGemini5h}%`, `kpi-val ${s.agyGemini5h <= 20 ? 'badge-hot' : s.agyGemini5h <= 50 ? 'badge-warn' : 'badge-ok'}`);
  const flowRem = obsMap['google-flow']?.remaining ?? s.flowRemaining;
  setText('kpi-flow', typeof flowRem === 'number' ? flowRem.toLocaleString() : '--');
  const cloud = obsMap['cloud-credits']?.activePromoUsd ?? s.cloudBalanceUsd;
  setText('kpi-cloud', typeof cloud === 'number' ? `$${Math.round(cloud)}` : '--');
  if (typeof s.unverifiedGapCount === 'number' && s.unverifiedGapCount > 0) setText('audit-cta', `Fill ${s.unverifiedGapCount} Gaps`);

  const list = document.getElementById('surface-list');
  if (list) {
    list.replaceChildren(...SURFACES.map((sf) => {
      const o = obsMap[sf.id];
      const row = el('div', 'row');
      const left = el('div', '');
      left.append(el('div', 'row-name', sf.label), el('div', 'row-meta', o ? `${o.summary} · ${fmtAge(o.capturedAt)}` : 'Open tab once to auto-capture'));
      const a = el('a', 'row-link', o ? 'Open ↗' : 'Visit ↗') as HTMLAnchorElement;
      a.href = sf.url; a.target = '_blank'; a.rel = 'noreferrer';
      row.append(left, a);
      return row;
    }));
  }

  const opt = document.getElementById('optional-surface-list');
  if (opt) {
    opt.replaceChildren(...OPTIONAL.map((sf) => {
      const o = obsMap[sf.id];
      const row = el('div', 'row');
      const left = el('div', '');
      const meta = el('div', 'row-meta', o ? `${o.summary} · ${fmtAge(o.capturedAt)}` : 'Disabled · 1-click opt-in');
      left.append(el('div', 'row-name', sf.label), meta);
      const wrap = el('div', 'act-wrap');
      const btn = el('button', 'opt-btn', 'Enable') as HTMLButtonElement;
      btn.type = 'button';
      const syncUi = (on: boolean) => {
        btn.textContent = on ? 'Enabled ✓' : 'Enable';
        btn.classList.toggle('on', on);
        if (!o) meta.textContent = on ? 'Open usage page once to capture %' : 'Disabled · 1-click opt-in';
      };
      chrome.permissions?.contains({ origins: [sf.origin] }, (g) => syncUi(Boolean(g)));
      btn.onclick = () => chrome.permissions?.contains({ origins: [sf.origin] }, (has) =>
        has ? chrome.permissions.remove({ origins: [sf.origin] }, () => syncUi(false)) : chrome.permissions.request({ origins: [sf.origin] }, (g) => syncUi(Boolean(g)))
      );
      const a = el('a', 'row-link', 'Open ↗') as HTMLAnchorElement;
      a.href = sf.url; a.target = '_blank'; a.rel = 'noreferrer';
      wrap.append(btn, a);
      row.append(left, wrap);
      return row;
    }));
  }

  const router = document.getElementById('router-grid');
  if (router) {
    const hasFlow = typeof flowRem !== 'number' || flowRem > 20;
    const agyHot = typeof s.agyGemini5h === 'number' && s.agyGemini5h <= 20;
    const routes = [
      ['Icons / Images', hasFlow ? 'Google Flow' : 'Gemini App', hasFlow ? 'https://labs.google/fx/tools/flow' : 'https://gemini.google.com/app'],
      ['Video / Trailer', hasFlow ? 'Flow (Veo 3.1)' : 'NotebookLM', hasFlow ? 'https://labs.google/fx/tools/flow' : 'https://notebooklm.google.com/'],
      ['Tests & PRs', 'Jules Agent', 'https://jules.google.com/'],
      ['Code Review', agyHot ? 'AGY 3P Partner' : 'Antigravity', 'https://gemini.google.com/app'],
    ];
    router.replaceChildren(...routes.map(([t, sub, url]) => {
      const b = el('button', 'route-btn') as HTMLButtonElement;
      b.type = 'button'; b.onclick = () => window.open(url, '_blank', 'noopener,noreferrer');
      b.append(el('div', 'route-title', t), el('div', 'route-target', `→ ${sub}`));
      return b;
    }));
  }
}

chrome.storage.local.get([OBS_KEY, SUM_KEY], (res) => {
  renderPopup((res?.[OBS_KEY] ?? {}) as Record<string, ExtensionPoolObservation>, (res?.[SUM_KEY] ?? {}) as StoredSummary);
});
