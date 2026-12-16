import { useMemo, useState } from 'react';
import { Check, Copy, Link2, Plus, Send, Sparkles, Trash2 } from 'lucide-react';
import { useDashboardStore } from '../store/useDashboardStore';
import type { AdvisorConfig, AttachedProjectLink, GitHubRepoSummary, OptimizerPresetId, StructuredOptimizationReport } from '../types/dashboard';
import {
  ADVISOR_MODELS,
  AGY_ADVISOR_MODELS,
  OPTIMIZER_PRESETS,
  buildAdvisorSystemContext,
  buildSmartPromptSuggestions,
  runAdvisorChatTurn,
  runStructuredOptimizerPreset,
} from '../utils/aiAdvisor';
import { getSessionGeminiApiKey, setSessionGeminiApiKey } from '../utils/geminiClient';
import { analyzePoolBalance, buildWorkflowSplitBlueprints } from '../utils/loadBalancer';
import { fetchGitHubRepos, resolveProjectLink } from '../utils/projectsContext';
import { SimpleMarkdown } from './SimpleMarkdown';

interface AiAdvisorViewProps {
  now: Date;
  onUpdateAdvisorConfig: (patch: Partial<AdvisorConfig>) => void;
  onSaveGitHubContext: (username: string, repos: GitHubRepoSummary[]) => void;
  onSaveReport: (report: StructuredOptimizationReport) => void;
  onToggleReportAction: (reportId: string, actionId: string) => void;
  onDeleteReport: (reportId: string) => void;
  onNotify: (msg: string) => void;
}

interface ChatMsg { id: string; role: 'user' | 'assistant'; text: string; model?: string; }

export function AiAdvisorView(props: AiAdvisorViewProps) {
  const state = useDashboardStore();
  const { now } = props;
  const adv = state.advisorConfig;
  const [apiKey, setApiKey] = useState(() => getSessionGeminiApiKey() || adv.savedApiKey || '');
  const [draft, setDraft] = useState('');
  const [linkInput, setLinkInput] = useState('');
  const [attachedLinks, setAttachedLinks] = useState<AttachedProjectLink[]>([]);
  const [ghUser, setGhUser] = useState(state.githubContext.username || '');
  const [ghLoading, setGhLoading] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [runningPreset, setRunningPreset] = useState<OptimizerPresetId | null>(null);
  const [lastInteractionId, setLastInteractionId] = useState<string | null>(null);
  const [agyConvId, setAgyConvId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const balance = useMemo(() => analyzePoolBalance(state, now), [state, now]);
  const blueprints = useMemo(() => buildWorkflowSplitBlueprints(state, now), [state, now]);
  const smartPrompts = useMemo(() => buildSmartPromptSuggestions(state, now), [state, now]);

  const handleKeyChange = (val: string) => {
    setApiKey(val);
    setSessionGeminiApiKey(val);
    if (adv.rememberApiKeyLocally) props.onUpdateAdvisorConfig({ savedApiKey: val.trim() });
  };

  const handleLoadGitHub = async () => {
    if (!ghUser.trim()) return;
    setGhLoading(true);
    setError(null);
    try {
      const repos = await fetchGitHubRepos({ username: ghUser });
      props.onSaveGitHubContext(ghUser.trim(), repos);
      props.onNotify(`Loaded ${repos.length} GitHub repos for ${ghUser}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'GitHub fetch failed.');
    } finally {
      setGhLoading(false);
    }
  };

  const handleAttachLink = async () => {
    if (!linkInput.trim()) return;
    try {
      const resolved = await resolveProjectLink(linkInput);
      setAttachedLinks((prev) => [...prev, resolved]);
      setLinkInput('');
    } catch {
      setError('Enter a valid http(s) project URL.');
    }
  };

  const handleRunPreset = async (presetId: OptimizerPresetId) => {
    setRunningPreset(presetId);
    setError(null);
    try {
      const report = await runStructuredOptimizerPreset({ presetId, state, attachedLinks, apiKey });
      props.onSaveReport(report);
      props.onNotify(`Saved ${report.presetTitle} report.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Optimization preset failed.');
    } finally {
      setRunningPreset(null);
    }
  };

  const handleSend = async (override?: string) => {
    const text = (override ?? draft).trim();
    if (!text || streaming) return;
    setError(null);
    if (!override) setDraft('');
    const asstId = `a-${Date.now()}`;
    setMessages((prev) => [...prev, { id: `u-${Date.now()}`, role: 'user', text }, { id: asstId, role: 'assistant', text: '' }]);
    setStreaming(true);
    try {
      const sys = buildAdvisorSystemContext(state, now, attachedLinks);
      const res = await runAdvisorChatTurn({
        engine: adv.engine, apiKey, bridgeUrl: state.agySyncConfig.bridgeUrl,
        model: adv.model, agyModel: adv.agyModel, userMessage: text, systemInstruction: sys,
        previousInteractionId: lastInteractionId, agyConversationId: agyConvId, enableUrlContext: attachedLinks.length > 0,
        onDelta: (chunk) => setMessages((prev) => prev.map((m) => (m.id === asstId ? { ...m, text: m.text + chunk } : m))),
      });
      if (res.interactionId) setLastInteractionId(res.interactionId);
      if (res.conversationId) setAgyConvId(res.conversationId);
      setMessages((prev) => prev.map((m) => (m.id === asstId ? { ...m, text: res.fullText || m.text, model: res.modelLabel } : m)));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Advisor request failed.');
      setMessages((prev) => prev.filter((m) => m.id !== asstId || m.text.length > 0));
    } finally {
      setStreaming(false);
    }
  };

  return (
    <div className="space-y-4 text-xs">
      {/* Slim Engine & Context Bar */}
      <section className="surface-card rounded-2xl p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl surface-elevated p-0.5 gap-0.5">
              {([['gemini_api', 'Gemini API'], ['antigravity_cli', 'Antigravity CLI']] as const).map(([eng, lbl]) => (
                <button key={eng} type="button" onClick={() => props.onUpdateAdvisorConfig({ engine: eng })} className={`rounded-lg px-2.5 py-1 font-bold cursor-pointer ${adv.engine === eng ? 'bg-blue-600 text-white' : 'text-ink-secondary hover:text-ink'}`}>
                  {lbl}
                </button>
              ))}
            </div>
            {adv.engine === 'gemini_api' ? (
              <>
                <select value={adv.model} onChange={(e) => props.onUpdateAdvisorConfig({ model: e.target.value as AdvisorConfig['model'] })} className="rounded-lg border border-hairline surface-elevated px-2 py-1 font-semibold text-ink">
                  {ADVISOR_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
                <input type="password" value={apiKey} onChange={(e) => handleKeyChange(e.target.value)} placeholder="AI Studio Gemini API Key..." className="w-48 rounded-lg border border-hairline surface-elevated px-2.5 py-1 text-ink" />
              </>
            ) : (
              <select value={adv.agyModel} onChange={(e) => props.onUpdateAdvisorConfig({ agyModel: e.target.value as AdvisorConfig['agyModel'] })} className="rounded-lg border border-hairline surface-elevated px-2 py-1 font-semibold text-ink">
                {AGY_ADVISOR_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            )}
          </div>
          <button
            type="button"
            onClick={() => { navigator.clipboard?.writeText(`${buildAdvisorSystemContext(state, now, attachedLinks)}\n\n### Question\n${draft || smartPrompts[0].prompt}`); props.onNotify('Copied full context prompt for gemini.google.com!'); }}
            className="inline-flex items-center gap-1 rounded-lg border border-hairline surface-elevated px-2.5 py-1 font-semibold text-ink hover:border-strong cursor-pointer"
          >
            <Copy className="h-3.5 w-3.5" /> Copy for Gemini App
          </button>
        </div>

        {/* GitHub & Project Link Bar */}
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-hairline">
          <input value={ghUser} onChange={(e) => setGhUser(e.target.value)} placeholder="GitHub username..." className="w-40 rounded-lg border border-hairline surface-elevated px-2.5 py-1 text-ink" />
          <button type="button" onClick={() => void handleLoadGitHub()} disabled={ghLoading} className="rounded-lg surface-elevated border border-hairline px-2.5 py-1 font-semibold text-ink hover:border-strong cursor-pointer">
            {ghLoading ? 'Loading...' : `Sync Repos (${state.githubContext.repos.length})`}
          </button>
          <div className="flex items-center gap-1 flex-1 min-w-48">
            <Link2 className="h-3.5 w-3.5 text-ink-muted shrink-0" />
            <input value={linkInput} onChange={(e) => setLinkInput(e.target.value)} placeholder="Drop a project/repo URL..." className="flex-1 rounded-lg border border-hairline surface-elevated px-2.5 py-1 text-ink" />
            <button type="button" onClick={() => void handleAttachLink()} className="rounded-lg bg-blue-600 px-2 py-1 font-bold text-white cursor-pointer"><Plus className="h-3.5 w-3.5" /></button>
          </div>
          {attachedLinks.map((l) => (
            <span key={l.id} className="inline-flex items-center gap-1 rounded-full bg-blue-500/12 px-2 py-0.5 text-[11px] text-blue-500">
              {l.title}
              <button type="button" onClick={() => setAttachedLinks((p) => p.filter((x) => x.id !== l.id))} className="cursor-pointer">×</button>
            </span>
          ))}
        </div>
      </section>

      {/* Deterministic Balance Score & Split Blueprint */}
      <section className="surface-card rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-ink">Subscription Load Balance · <span className="font-mono-tabular text-emerald-500">{balance.balanceScore}/100</span> ({balance.scoreLabel})</h3>
            <p className="text-ink-secondary">{balance.offloadRecommendations[0]?.title || 'Pools are balanced across your subscriptions.'}</p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {OPTIMIZER_PRESETS.map((p) => (
              <button key={p.id} type="button" disabled={runningPreset !== null} onClick={() => void handleRunPreset(p.id)} className="inline-flex items-center gap-1 rounded-lg surface-elevated border border-hairline px-2.5 py-1 font-semibold text-ink hover:border-blue-500 cursor-pointer">
                <Sparkles className="h-3 w-3 text-blue-500" /> {runningPreset === p.id ? 'Running...' : p.shortLabel}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {blueprints.map((bp) => (
            <div key={bp.id} className="rounded-xl surface-elevated p-3 space-y-1.5">
              <div className="font-bold text-ink">{bp.title}</div>
              {bp.steps.map((s) => (
                <div key={`${bp.id}-${s.poolId}-${s.phase}`} className="flex justify-between text-[11px]">
                  <span className="text-ink-secondary"><strong>{s.phase}:</strong> {s.poolName}</span>
                  <span className="font-mono-tabular text-emerald-500">{s.remainingPct}% open</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </section>

      {/* Saved Structured Reports */}
      {state.savedOptimizationReports.map((rep) => (
        <section key={rep.id} className="surface-card rounded-2xl p-4 space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h4 className="text-sm font-bold text-ink">{rep.presetTitle}</h4>
              <p className="text-ink-secondary">{rep.headlineDiagnosis}</p>
            </div>
            <button type="button" onClick={() => props.onDeleteReport(rep.id)} className="text-ink-muted hover:text-rose-500 cursor-pointer"><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
          <div className="space-y-1">
            {rep.weeklyActionPlan.map((a) => (
              <button key={a.id} type="button" onClick={() => props.onToggleReportAction(rep.id, a.id)} className="w-full text-left flex items-center gap-2 rounded-lg surface-elevated px-2.5 py-1.5 cursor-pointer">
                <span className={`h-4 w-4 rounded flex items-center justify-center border ${a.completed ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-strong'}`}>{a.completed && <Check className="h-3 w-3" />}</span>
                <span className={a.completed ? 'line-through text-ink-muted' : 'text-ink'}>{a.text}</span>
              </button>
            ))}
          </div>
        </section>
      ))}

      {/* Advisor Chat */}
      <section className="surface-card rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap gap-1.5">
          {smartPrompts.map((sp) => (
            <button key={sp.id} type="button" onClick={() => void handleSend(sp.prompt)} className="rounded-lg bg-blue-500/10 border border-blue-500/25 px-2.5 py-1 font-semibold text-blue-600 dark:text-blue-300 hover:bg-blue-500/20 cursor-pointer">
              {sp.label}
            </button>
          ))}
        </div>
        {error && <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-rose-500">{error}</div>}
        {messages.length > 0 && (
          <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
            {messages.map((m) => (
              <div key={m.id} className={`rounded-xl p-3 ${m.role === 'user' ? 'bg-blue-600/12 border border-blue-500/25 ml-8' : 'surface-elevated mr-4'}`}>
                <div className="text-[10px] font-bold uppercase text-ink-muted mb-1">{m.role === 'user' ? 'You' : m.model || 'PoolDeck Advisor'}</div>
                {m.role === 'assistant' ? <SimpleMarkdown content={m.text || '...'} /> : <div className="text-ink">{m.text}</div>}
              </div>
            ))}
          </div>
        )}
        <form onSubmit={(e) => { e.preventDefault(); void handleSend(); }} className="flex gap-2">
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Ask how to utilize your unused pools or drop a project link..." className="flex-1 rounded-xl border border-hairline surface-elevated px-3 py-2 text-ink" />
          <button type="submit" disabled={streaming || !draft.trim()} className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 font-bold text-white hover:bg-blue-500 cursor-pointer">
            <Send className="h-3.5 w-3.5" /> {streaming ? '...' : 'Ask'}
          </button>
        </form>
      </section>
    </div>
  );
}
