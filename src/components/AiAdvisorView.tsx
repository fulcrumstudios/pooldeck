import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Link2, Plus, Send, Sparkles, Trash2, X } from 'lucide-react';
import { useNow } from '../hooks/useNow';
import { useDashboardStore } from '../store/useDashboardStore';
import type { AdvisorModelId, AgyAdvisorModelId, AttachedProjectLink, OptimizerPresetId } from '../types/dashboard';
import {
  ADVISOR_MODELS,
  AGY_ADVISOR_MODELS,
  OPTIMIZER_PRESETS,
  buildAdvisorSystemContext,
  buildSmartPromptSuggestions,
  runAdvisorChatTurn,
  runStructuredOptimizerPreset,
} from '../utils/aiAdvisor';
import { copyText } from '../utils/clipboard';
import { getSessionGeminiApiKey, setSessionGeminiApiKey } from '../utils/geminiClient';
import { analyzePoolBalance, buildWorkflowSplitBlueprints } from '../utils/loadBalancer';
import { fetchGitHubRepos, resolveProjectLink } from '../utils/projectsContext';
import { SimpleMarkdown } from './SimpleMarkdown';
import type { Notify } from './ui/Toast';

interface ChatMsg { id: string; role: 'user' | 'assistant'; text: string; model?: string; }

const FIELD = 'rounded-lg border border-hairline surface-elevated px-2.5 py-1 text-ink';
const SELECT = 'rounded-lg border border-hairline surface-elevated px-2 py-1 font-semibold text-ink';

export function AiAdvisorView({ onNotify }: { onNotify: Notify }) {
  const state = useDashboardStore();
  const now = useNow();
  const config = state.advisorConfig;
  const [apiKey, setApiKey] = useState(() => getSessionGeminiApiKey() || config.savedApiKey);
  const [draft, setDraft] = useState('');
  const [linkInput, setLinkInput] = useState('');
  const [links, setLinks] = useState<AttachedProjectLink[]>([]);
  const [ghUser, setGhUser] = useState(state.githubContext.username);
  const [ghLoading, setGhLoading] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [runningPreset, setRunningPreset] = useState<OptimizerPresetId | null>(null);
  const [lastInteractionId, setLastInteractionId] = useState<string | null>(null);
  const [agyConvId, setAgyConvId] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const chat = useRef<HTMLDivElement>(null);

  const balance = useMemo(() => analyzePoolBalance(state, now), [state, now]);
  const blueprints = useMemo(() => buildWorkflowSplitBlueprints(state, now), [state, now]);
  const smartPrompts = useMemo(() => buildSmartPromptSuggestions(state, now), [state, now]);

  // A new question goes to the end of the chat, which may be out of sight.
  useEffect(() => {
    if (chat.current) chat.current.scrollTop = chat.current.scrollHeight;
  }, [messages.length]);

  const notifyError = (e: unknown, otherwise: string) => onNotify(e instanceof Error ? e.message : otherwise);

  const changeKey = (key: string) => {
    setApiKey(key);
    setSessionGeminiApiKey(key);
    if (config.rememberApiKeyLocally) state.updateAdvisorConfig({ savedApiKey: key.trim() });
  };
  const rememberKey = (remember: boolean) => {
    state.updateAdvisorConfig({ rememberApiKeyLocally: remember, savedApiKey: remember ? apiKey.trim() : '' });
    onNotify(remember ? 'The key stays in this browser until you untick this.' : 'The key is gone from this browser once you reload.');
  };

  const loadGitHub = async () => {
    const username = ghUser.trim();
    if (!username) return;
    setGhLoading(true);
    try {
      const repos = await fetchGitHubRepos({ username });
      state.saveGitHubContext(username, repos);
      onNotify(`Loaded ${repos.length} GitHub repos for ${username}.`);
    } catch (e) {
      notifyError(e, 'GitHub fetch failed.');
    } finally {
      setGhLoading(false);
    }
  };

  const attachLink = async () => {
    if (!linkInput.trim()) return;
    try {
      const link = await resolveProjectLink(linkInput);
      setLinks((prev) => [...prev, link]);
      setLinkInput('');
    } catch {
      onNotify('Enter a valid http(s) project URL.');
    }
  };

  const runPreset = async (presetId: OptimizerPresetId) => {
    setRunningPreset(presetId);
    try {
      const report = await runStructuredOptimizerPreset({ presetId, state, attachedLinks: links, apiKey });
      state.saveOptimizationReport(report);
      onNotify(`Saved ${report.presetTitle} report.`);
    } catch (e) {
      notifyError(e, 'Optimization preset failed.');
    } finally {
      setRunningPreset(null);
    }
  };

  const ask = async (question: string) => {
    const userMessage = question.trim();
    if (!userMessage || streaming) return;
    setChatError(null);
    const answerId = `a-${Date.now()}`;
    const updateAnswer = (change: (answer: ChatMsg) => ChatMsg) => setMessages((prev) => prev.map((m) => (m.id === answerId ? change(m) : m)));
    setMessages((prev) => [...prev, { id: `u-${Date.now()}`, role: 'user', text: userMessage }, { id: answerId, role: 'assistant', text: '' }]);
    setStreaming(true);
    try {
      const res = await runAdvisorChatTurn({
        engine: config.engine, apiKey, bridgeUrl: state.agySyncConfig.bridgeUrl,
        model: config.model, agyModel: config.agyModel, userMessage, systemInstruction: buildAdvisorSystemContext(state, now, links),
        previousInteractionId: lastInteractionId, agyConversationId: agyConvId, enableUrlContext: links.length > 0,
        onDelta: (chunk) => updateAnswer((m) => ({ ...m, text: m.text + chunk })),
      });
      if (res.interactionId) setLastInteractionId(res.interactionId);
      if (res.conversationId) setAgyConvId(res.conversationId);
      updateAnswer((m) => ({ ...m, text: res.fullText || m.text, model: res.modelLabel }));
    } catch (e) {
      setChatError(e instanceof Error ? e.message : 'Advisor request failed.');
      setMessages((prev) => prev.filter((m) => m.id !== answerId || m.text.length > 0));
    } finally {
      setStreaming(false);
    }
  };

  const copyForGemini = () =>
    copyText(`${buildAdvisorSystemContext(state, now, links)}\n\n### Question\n${draft || smartPrompts[0].prompt}`, onNotify, 'Copied full context prompt for gemini.google.com!');

  return (
    <div className="space-y-4 text-xs">
      <section className="surface-card rounded-2xl p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl surface-elevated p-0.5 gap-0.5">
              {([['gemini_api', 'Gemini API'], ['antigravity_cli', 'Antigravity CLI']] as const).map(([engine, label]) => (
                <button key={engine} type="button" aria-pressed={config.engine === engine} onClick={() => state.updateAdvisorConfig({ engine })} className={`rounded-lg px-2.5 py-1 font-bold cursor-pointer ${config.engine === engine ? 'bg-blue-600 text-white' : 'text-ink-secondary hover:text-ink'}`}>
                  {label}
                </button>
              ))}
            </div>
            {config.engine === 'gemini_api' ? (
              <>
                <select value={config.model} onChange={(e) => state.updateAdvisorConfig({ model: e.target.value as AdvisorModelId })} aria-label="Gemini model" className={SELECT}>
                  {ADVISOR_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
                <input type="password" autoComplete="off" value={apiKey} onChange={(e) => changeKey(e.target.value)} placeholder="AI Studio Gemini API Key..." className={`w-48 ${FIELD}`} />
                <label title="Keeps the key in this browser's localStorage. Without this, it is gone after a reload." className="inline-flex items-center gap-1 text-ink-secondary cursor-pointer">
                  <input type="checkbox" checked={config.rememberApiKeyLocally} onChange={(e) => rememberKey(e.target.checked)} /> Remember
                </label>
              </>
            ) : (
              <select value={config.agyModel} onChange={(e) => state.updateAdvisorConfig({ agyModel: e.target.value as AgyAdvisorModelId })} aria-label="Antigravity model" className={SELECT}>
                {AGY_ADVISOR_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            )}
          </div>
          <button type="button" onClick={() => void copyForGemini()} className="inline-flex items-center gap-1 rounded-lg border border-hairline surface-elevated px-2.5 py-1 font-semibold text-ink hover:border-strong cursor-pointer">
            <Copy className="h-3.5 w-3.5" /> Copy for Gemini App
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-hairline">
          <input value={ghUser} onChange={(e) => setGhUser(e.target.value)} placeholder="GitHub username..." className={`w-40 ${FIELD}`} />
          <button type="button" onClick={() => void loadGitHub()} disabled={ghLoading} className="rounded-lg surface-elevated border border-hairline px-2.5 py-1 font-semibold text-ink hover:border-strong cursor-pointer">
            {ghLoading ? 'Loading...' : `Sync Repos (${state.githubContext.repos.length})`}
          </button>
          <form onSubmit={(e) => { e.preventDefault(); void attachLink(); }} className="flex items-center gap-1 flex-1 min-w-48">
            <Link2 className="h-3.5 w-3.5 text-ink-muted shrink-0" />
            <input value={linkInput} onChange={(e) => setLinkInput(e.target.value)} placeholder="Drop a project/repo URL..." className={`flex-1 min-w-0 ${FIELD}`} />
            <button type="submit" aria-label="Attach link" className="rounded-lg bg-blue-600 px-2 py-1 font-bold text-white cursor-pointer"><Plus className="h-3.5 w-3.5" /></button>
          </form>
          {links.map((link) => (
            <span key={link.id} className="inline-flex items-center gap-1 rounded-full bg-blue-500/12 px-2 py-0.5 text-[11px] text-blue-500">
              {link.title}
              <button type="button" aria-label={`Remove ${link.title}`} onClick={() => setLinks((prev) => prev.filter((l) => l.id !== link.id))} className="cursor-pointer"><X className="h-3 w-3" /></button>
            </span>
          ))}
        </div>
      </section>

      <section className="surface-card rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-ink">Subscription Load Balance · <span className="font-mono-tabular text-emerald-500">{balance.balanceScore}/100</span> ({balance.scoreLabel})</h3>
            <p className="text-ink-secondary">{balance.offloadRecommendations[0]?.title || 'Pools are balanced across your subscriptions.'}</p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {OPTIMIZER_PRESETS.map((preset) => (
              <button key={preset.id} type="button" title={preset.tagline} disabled={runningPreset !== null} onClick={() => void runPreset(preset.id)} className="inline-flex items-center gap-1 rounded-lg surface-elevated border border-hairline px-2.5 py-1 font-semibold text-ink hover:border-blue-500 disabled:opacity-50 cursor-pointer">
                <Sparkles className="h-3 w-3 text-blue-500" /> {runningPreset === preset.id ? 'Running...' : preset.shortLabel}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {blueprints.map((blueprint) => (
            <div key={blueprint.id} className="rounded-xl surface-elevated p-3 space-y-1.5">
              <div className="font-bold text-ink">{blueprint.title}</div>
              {blueprint.steps.map((step) => (
                <div key={`${step.poolId}-${step.phase}`} className="flex justify-between text-[11px]">
                  <span className="text-ink-secondary"><strong>{step.phase}:</strong> {step.poolName}</span>
                  <span className="font-mono-tabular text-emerald-500">{step.remainingPct}% open</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </section>

      {state.savedOptimizationReports.map((report) => (
        <section key={report.id} className="surface-card rounded-2xl p-4 space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h4 className="text-sm font-bold text-ink">{report.presetTitle}</h4>
              <p className="text-ink-secondary">{report.headlineDiagnosis}</p>
            </div>
            <button type="button" aria-label={`Delete the ${report.presetTitle} report`} onClick={() => state.deleteOptimizationReport(report.id)} className="text-ink-muted hover:text-rose-500 cursor-pointer"><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
          <div className="space-y-1">
            {report.weeklyActionPlan.map((action) => (
              <button key={action.id} type="button" role="checkbox" aria-checked={action.completed} onClick={() => state.toggleReportActionItem(report.id, action.id)} className="w-full text-left flex items-center gap-2 rounded-lg surface-elevated px-2.5 py-1.5 cursor-pointer">
                <span className={`h-4 w-4 rounded flex items-center justify-center border shrink-0 ${action.completed ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-strong'}`}>{action.completed && <Check className="h-3 w-3" />}</span>
                <span className={action.completed ? 'line-through text-ink-muted' : 'text-ink'}>{action.text}</span>
              </button>
            ))}
          </div>
        </section>
      ))}

      <section className="surface-card rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap gap-1.5">
          {smartPrompts.map(({ id, label, prompt }) => (
            <button key={id} type="button" disabled={streaming} onClick={() => void ask(prompt)} className="rounded-lg bg-blue-500/10 border border-blue-500/25 px-2.5 py-1 font-semibold text-blue-600 dark:text-blue-300 hover:bg-blue-500/20 disabled:opacity-50 cursor-pointer">
              {label}
            </button>
          ))}
        </div>
        {chatError && <div role="alert" className="rounded-xl bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-rose-500">{chatError}</div>}
        {messages.length > 0 && (
          <div ref={chat} className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
            {messages.map((m) => (
              <div key={m.id} className={`rounded-xl p-3 ${m.role === 'user' ? 'bg-blue-600/12 border border-blue-500/25 ml-8' : 'surface-elevated mr-4'}`}>
                <div className="text-[10px] font-bold uppercase text-ink-muted mb-1">{m.role === 'user' ? 'You' : m.model || 'PoolDeck Advisor'}</div>
                {m.role === 'assistant' ? <SimpleMarkdown content={m.text || '...'} /> : <div className="text-ink whitespace-pre-line">{m.text}</div>}
              </div>
            ))}
          </div>
        )}
        <form onSubmit={(e) => { e.preventDefault(); setDraft(''); void ask(draft); }} className="flex gap-2">
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Ask how to utilize your unused pools or drop a project link..." className="flex-1 min-w-0 rounded-xl border border-hairline surface-elevated px-3 py-2 text-ink" />
          <button type="submit" disabled={streaming || !draft.trim()} className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 font-bold text-white hover:bg-blue-500 disabled:opacity-50 cursor-pointer">
            <Send className="h-3.5 w-3.5" /> {streaming ? '...' : 'Ask'}
          </button>
        </form>
      </section>
    </div>
  );
}
