import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Eye,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import { PLAN_TIERS } from '../data/plans';
import type { DashboardState } from '../types/dashboard';
import {
  buildClientSideSessionBriefPreview,
  buildOneLineSetupCommand,
  type SessionAwarenessStatus,
  type SessionClientId,
} from '../utils/sessionAwarenessBridge';

type McpClientTab = 'antigravity' | 'claude' | 'cursor' | 'skill';

interface McpServerCardProps {
  state: DashboardState;
  now: Date;
  activeFlagCount: number;
  sessionAwarenessStatus: SessionAwarenessStatus | null;
  installingSessionAwareness: boolean;
  onRefreshSessionAwareness: () => Promise<void>;
  onInstallSessionAwareness: (clients?: SessionClientId[]) => Promise<void>;
  onUninstallSessionAwareness: (clients?: SessionClientId[]) => Promise<void>;
  onSyncNow: () => Promise<void>;
  onNotify: (msg: string) => void;
}

const DEFAULT_CLIENT_CATALOG: Array<{
  id: SessionClientId;
  name: string;
  mechanisms: string[];
  detail: string;
}> = [
  {
    id: 'antigravity',
    name: 'Antigravity',
    mechanisms: ['MCP Server', 'SessionStart Hook', '3 Skills'],
    detail: 'Injects your live plan brief at Turn 0 + wires pooldeck-mcp and routing skills.',
  },
  {
    id: 'claude',
    name: 'Claude Code',
    mechanisms: ['MCP Server', 'SessionStart Hook', '3 Skills'],
    detail: 'Injects your live plan brief on startup & compact + wires pooldeck-mcp.',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    mechanisms: ['MCP Server + Instructions'],
    detail: 'Connects pooldeck-mcp with plan-aware initialize instructions.',
  },
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    mechanisms: ['MCP Server + Instructions'],
    detail: 'Connects pooldeck-mcp to ~/.gemini/settings.json.',
  },
  {
    id: 'codex',
    name: 'OpenAI Codex',
    mechanisms: ['MCP Server + Instructions'],
    detail: 'Adds [mcp_servers.pooldeck] to ~/.codex/config.toml.',
  },
];

const CLIENT_LABELS: Record<McpClientTab, { label: string; configPath: string }> = {
  antigravity: {
    label: 'Antigravity',
    configPath: '~/.gemini/config/mcp_config.json',
  },
  claude: {
    label: 'Claude Code',
    configPath: '~/.claude.json + ~/.claude/settings.json',
  },
  cursor: {
    label: 'Cursor',
    configPath: '~/.cursor/mcp.json',
  },
  skill: {
    label: 'Auto-Router Skill',
    configPath: '~/.gemini/config/skills/pooldeck-router/SKILL.md',
  },
};

function buildMcpSnippet(client: McpClientTab): string {
  if (client === 'skill') {
    return `# Install the closed-loop auto-routing skill (macOS/Linux)\nmkdir -p ~/.gemini/config/skills/pooldeck-router\ncurl -fsSL https://raw.githubusercontent.com/fulcrumstudios/pooldeck/main/skills/pooldeck-router/SKILL.md \\\n  -o ~/.gemini/config/skills/pooldeck-router/SKILL.md\n\n# Windows PowerShell:\nNew-Item -ItemType Directory -Force "$HOME\\.gemini\\config\\skills\\pooldeck-router" | Out-Null\nirm https://raw.githubusercontent.com/fulcrumstudios/pooldeck/main/skills/pooldeck-router/SKILL.md -OutFile "$HOME\\.gemini\\config\\skills\\pooldeck-router\\SKILL.md"`;
  }
  const entry = {
    command: 'node',
    args: ['<path-to-repo>/scripts/pooldeck-mcp.mjs'],
  };
  return JSON.stringify({ mcpServers: { pooldeck: entry } }, null, 2);
}

export function McpServerCard({
  state,
  now,
  activeFlagCount,
  sessionAwarenessStatus,
  installingSessionAwareness,
  onRefreshSessionAwareness,
  onInstallSessionAwareness,
  onUninstallSessionAwareness,
  onSyncNow,
  onNotify,
}: McpServerCardProps) {
  const [tab, setTab] = useState<McpClientTab>('antigravity');
  const [copied, setCopied] = useState<'config' | 'cmd' | 'ps' | 'unix' | 'repo' | null>(null);
  const [probing, setProbing] = useState(false);
  const [showBriefPreview, setShowBriefPreview] = useState(true);
  const [showManual, setShowManual] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [selectedClients, setSelectedClients] = useState<SessionClientId[]>(['antigravity']);

  // Keep selected client checkboxes synced to detected clients when live bridge status arrives
  useEffect(() => {
    if (!sessionAwarenessStatus) return;
    const detected = sessionAwarenessStatus.clients
      .filter((c) => c.detected)
      .map((c) => c.id);
    if (detected.length > 0) {
      setSelectedClients(detected);
    }
  }, [sessionAwarenessStatus]);

  // Silent initial probe on mount when card is viewed
  useEffect(() => {
    void onRefreshSessionAwareness();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const bridgeOnline = Boolean(sessionAwarenessStatus?.ok);
  const tierName = PLAN_TIERS[state.selectedTier]?.shortName ?? state.selectedTier;

  const clientSideBrief = useMemo(
    () => buildClientSideSessionBriefPreview(state, now),
    [state, now]
  );

  // Show exact live bridge brief when tier is synced on disk; otherwise show dashboard preview
  const briefText =
    bridgeOnline && sessionAwarenessStatus?.tierConfigured
      ? sessionAwarenessStatus.briefPreview
      : clientSideBrief.text;
  const briefTokens =
    bridgeOnline && sessionAwarenessStatus?.tierConfigured
      ? sessionAwarenessStatus.briefTokensEstimate
      : clientSideBrief.tokensEstimate;

  const psSetupCmd = useMemo(
    () =>
      buildOneLineSetupCommand(
        'powershell',
        state.selectedTier,
        state.billingDayOfMonth,
        state.externalSubscriptions
      ),
    [state.selectedTier, state.billingDayOfMonth, state.externalSubscriptions]
  );

  const unixSetupCmd = useMemo(
    () =>
      buildOneLineSetupCommand(
        'unix',
        state.selectedTier,
        state.billingDayOfMonth,
        state.externalSubscriptions
      ),
    [state.selectedTier, state.billingDayOfMonth, state.externalSubscriptions]
  );

  const snippet = buildMcpSnippet(tab);

  const copyText = (
    value: string,
    kind: 'config' | 'cmd' | 'ps' | 'unix' | 'repo',
    toastMsg: string
  ) => {
    navigator.clipboard?.writeText(value);
    setCopied(kind);
    onNotify(toastMsg);
    window.setTimeout(() => setCopied(null), 1800);
  };

  const handleRefreshAndSync = async () => {
    setProbing(true);
    try {
      await onSyncNow();
      await onRefreshSessionAwareness();
    } finally {
      setProbing(false);
    }
  };

  const toggleClient = (id: SessionClientId) => {
    setSelectedClients((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const allDetectedAware = Boolean(sessionAwarenessStatus?.allDetectedAware);
  const anyAware = (sessionAwarenessStatus?.awareCount ?? 0) > 0;

  return (
    <section
      id="session-awareness-card"
      className="surface-card rounded-2xl p-5 space-y-4 border border-violet-500/25"
      aria-label="One-Click Session Awareness"
    >
      {/* Header + 1-Click Primary Action */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 max-w-2xl">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-500/15 border border-violet-500/30 text-violet-500 shrink-0">
              <Sparkles className="h-4 w-4" />
            </div>
            <h2 className="text-base font-bold text-ink">
              One-Click Session Awareness{' '}
              <span className="text-xs font-semibold text-ink-muted">
                (Local MCP Server &amp; SessionStart Hook)
              </span>
            </h2>
            {bridgeOnline ? (
              allDetectedAware ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-300">
                  <CheckCircle2 className="h-3 w-3" />
                  {sessionAwarenessStatus?.awareCount} Client
                  {sessionAwarenessStatus?.awareCount === 1 ? '' : 's'} Aware
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/30 px-2.5 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                  <Zap className="h-3 w-3" />
                  {sessionAwarenessStatus?.detectedCount ?? 0} Detected · Ready for 1-Click Setup
                </span>
              )
            ) : (
              <span className="rounded-full bg-violet-500/12 border border-violet-500/25 px-2.5 py-0.5 text-[10px] font-bold text-violet-600 dark:text-violet-300">
                MCP + SessionStart Hook
              </span>
            )}
          </div>
          <p className="text-xs text-ink-secondary leading-relaxed">
            Automatically tell every new <strong>Antigravity, Claude Code, Cursor, Gemini CLI,</strong>{' '}
            and <strong>Codex</strong> session about the higher-capability tools already included in your{' '}
            <strong className="text-ink">{tierName}</strong> plan (Google Flow, Colab GPU, stacked AI
            Studio credits, NotebookLM, and partner pools) right at Turn 0 — so sessions stop settling
            for sub-par defaults.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {bridgeOnline && (
            <button
              type="button"
              disabled={installingSessionAwareness || selectedClients.length === 0}
              onClick={() => void onInstallSessionAwareness(selectedClients)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white shadow-sm transition disabled:opacity-50 cursor-pointer ${
                allDetectedAware
                  ? 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-600/20'
                  : 'bg-violet-600 hover:bg-violet-500 shadow-violet-600/25'
              }`}
            >
              {installingSessionAwareness ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  Wiring Sessions...
                </>
              ) : allDetectedAware ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Re-Sync Session Brief
                </>
              ) : (
                <>
                  <Zap className="h-3.5 w-3.5" />
                  Make Sessions Aware (1 Click)
                </>
              )}
            </button>
          )}

          <button
            type="button"
            disabled={probing}
            onClick={() => void handleRefreshAndSync()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-hairline surface-elevated px-3 py-2 text-xs font-semibold text-ink hover:border-strong disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${probing ? 'animate-spin' : ''}`} />
            {probing ? 'Checking...' : bridgeOnline ? 'Refresh Status' : 'Detect Local Bridge'}
          </button>

          {bridgeOnline && anyAware && !confirmDisconnect && (
            <button
              type="button"
              onClick={() => setConfirmDisconnect(true)}
              className="inline-flex items-center gap-1 rounded-xl border border-rose-500/25 bg-rose-500/8 px-2.5 py-2 text-[11px] font-semibold text-rose-500 hover:bg-rose-500/15 cursor-pointer"
              title="Cleanly remove PoolDeck MCP, SessionStart hooks, and skills"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Disconnect
            </button>
          )}
        </div>
      </div>

      {confirmDisconnect && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-ink">
            Remove PoolDeck&apos;s MCP entry, <code className="font-mono-tabular">SessionStart</code>{' '}
            hook, and skills? All your other MCP servers, hooks, and{' '}
            <code className="font-mono-tabular">live-state.json</code> stay untouched.
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmDisconnect(false)}
              className="rounded-lg border border-hairline surface-card px-2.5 py-1 text-[11px] font-semibold text-ink cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={installingSessionAwareness}
              onClick={async () => {
                await onUninstallSessionAwareness();
                setConfirmDisconnect(false);
              }}
              className="rounded-lg bg-rose-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-rose-500 disabled:opacity-50 cursor-pointer"
            >
              Remove PoolDeck Hooks &amp; MCP
            </button>
          </div>
        </div>
      )}

      {/* Client Detection & Selection Matrix */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
        {(sessionAwarenessStatus?.clients ?? DEFAULT_CLIENT_CATALOG.map((c) => ({
          ...c,
          detected: false,
          mcpConfigured: false,
          hookConfigured: false,
          skillsInstalled: false,
          aware: false,
        }))).map((client) => {
          const checked = selectedClients.includes(client.id);
          return (
            <div
              key={client.id}
              onClick={() => bridgeOnline && toggleClient(client.id)}
              className={`rounded-xl border p-3 space-y-1.5 transition ${
                bridgeOnline ? 'cursor-pointer' : ''
              } ${
                client.aware
                  ? 'border-emerald-500/40 bg-emerald-500/8'
                  : bridgeOnline && checked
                    ? 'border-violet-500/45 bg-violet-500/8'
                    : 'border-hairline surface-elevated'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  {bridgeOnline && (
                    <input
                      type="checkbox"
                      aria-label={`Include ${client.name}`}
                      checked={checked}
                      onChange={() => toggleClient(client.id)}
                      onClick={(e) => e.stopPropagation()}
                      className="rounded accent-violet-600 shrink-0"
                    />
                  )}
                  <span className="text-xs font-bold text-ink truncate">{client.name}</span>
                </div>
                {bridgeOnline && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[9px] font-bold shrink-0 ${
                      client.aware
                        ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                        : client.detected
                          ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                          : 'surface-card text-ink-muted'
                    }`}
                  >
                    {client.aware ? 'Aware ✓' : client.detected ? 'Detected' : 'Not found'}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap gap-1">
                {client.mechanisms.map((mech) => (
                  <span
                    key={mech}
                    className="rounded-md surface-card border border-hairline px-1.5 py-0.5 text-[9px] font-semibold text-ink-secondary"
                  >
                    {mech}
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {/* Zero-Bridge 1-Command Setup (shown prominently when local bridge isn't running yet) */}
      {!bridgeOnline && (
        <div className="rounded-xl border border-violet-500/30 bg-violet-500/6 p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="text-xs font-bold text-ink flex items-center gap-1.5">
                <Terminal className="h-3.5 w-3.5 text-violet-500" />
                Zero-Clone 1-Line Setup (Pre-filled for {tierName})
              </div>
              <p className="text-[11px] text-ink-secondary">
                No repo clone required — paste once to wire MCP +{' '}
                <code className="font-mono-tabular">SessionStart</code> hook + skills across your
                installed AI tools, or start <code className="font-mono-tabular">npm run agy-bridge</code>{' '}
                for 1-click setup right inside this browser tab.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() =>
                  copyText(
                    psSetupCmd,
                    'ps',
                    `Copied Windows PowerShell 1-line setup (${tierName}). Paste in PowerShell to make sessions aware!`
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-violet-500 cursor-pointer"
              >
                {copied === 'ps' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {copied === 'ps' ? 'Copied PowerShell' : 'Copy PowerShell'}
              </button>
              <button
                type="button"
                onClick={() =>
                  copyText(
                    unixSetupCmd,
                    'unix',
                    `Copied macOS/Linux 1-line setup (${tierName}). Paste in Terminal to make sessions aware!`
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/35 surface-card px-3 py-1.5 text-[11px] font-bold text-ink hover:border-violet-500 cursor-pointer"
              >
                {copied === 'unix' ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                {copied === 'unix' ? 'Copied macOS/Linux' : 'Copy macOS / Linux'}
              </button>
              <button
                type="button"
                onClick={() =>
                  copyText(
                    'npm run setup-sessions',
                    'repo',
                    'Copied `npm run setup-sessions` (for cloned PoolDeck repos).'
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg border border-hairline surface-card px-2.5 py-1.5 text-[11px] font-semibold text-ink-secondary hover:text-ink cursor-pointer"
              >
                {copied === 'repo' ? <Check className="h-3 w-3 text-emerald-500" /> : <Terminal className="h-3 w-3" />}
                {copied === 'repo' ? 'Copied' : 'Repo CLI'}
              </button>
            </div>
          </div>
          <pre className="rounded-lg bg-slate-950/90 text-slate-200 px-3 py-2 text-[10px] font-mono-tabular overflow-x-auto border border-slate-800">
            {psSetupCmd}
          </pre>
        </div>
      )}

      {/* Live Preview of the Turn-0 Capability Brief */}
      <div className="rounded-xl surface-elevated p-3.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowBriefPreview((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-ink cursor-pointer"
          >
            <Eye className="h-3.5 w-3.5 text-emerald-500" />
            What Every New Session Sees at Turn 0
            {showBriefPreview ? (
              <ChevronUp className="h-3.5 w-3.5 text-ink-muted" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-ink-muted" />
            )}
          </button>
          <div className="flex items-center gap-2 text-[10px]">
            <span className="rounded-full bg-emerald-500/12 border border-emerald-500/25 px-2 py-0.5 font-mono-tabular font-bold text-emerald-700 dark:text-emerald-300">
              ~{briefTokens} tokens · live from ~/.pooldeck/live-state.json
            </span>
          </div>
        </div>

        {showBriefPreview && (
          <pre className="rounded-xl bg-slate-950/92 text-emerald-100/95 p-3 text-[11px] font-mono-tabular whitespace-pre-wrap leading-relaxed border border-slate-800">
            {briefText}
          </pre>
        )}
      </div>

      {/* Collapsible Advanced / Manual MCP JSON & Tools Reference */}
      <div className="rounded-xl border border-hairline surface-elevated p-3.5 space-y-3">
        <button
          type="button"
          onClick={() => setShowManual((v) => !v)}
          className="w-full flex items-center justify-between gap-2 text-xs font-semibold text-ink-secondary hover:text-ink cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5">
            <Cpu className="h-3.5 w-3.5 text-violet-500" />
            Advanced: Manual MCP JSON Config &amp; Tool Reference (11 tools)
          </span>
          {showManual ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>

        {showManual && (
          <div className="space-y-3 pt-1">
            {/* Tools Overview */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 text-[11px]">
              {[
                { name: 'pooldeck_status', desc: 'Live AGY + Flow/Colab/Cloud balances & brief' },
                { name: 'pooldeck_route_task', desc: 'Best open pool (Google + Codex + Claude)' },
                { name: 'pooldeck_log_usage', desc: 'Log spend or 402/429 depletion flag' },
                { name: 'pooldeck_workflow_recipe', desc: 'Auto-adapted multi-pool workflow' },
                { name: 'pooldeck_claim_reminders', desc: 'Unclaimed & expiring credits check' },
              ].map((tool) => (
                <div key={tool.name} className="rounded-xl surface-card px-3 py-2 space-y-0.5">
                  <div className="font-mono-tabular font-bold text-ink truncate">{tool.name}</div>
                  <div className="text-[10px] text-ink-muted leading-snug">{tool.desc}</div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {(['antigravity', 'claude', 'cursor', 'skill'] as McpClientTab[]).map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTab(id)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                      tab === id
                        ? 'bg-violet-600 text-white'
                        : 'surface-card text-ink-secondary hover:text-ink'
                    }`}
                  >
                    {CLIENT_LABELS[id].label}
                  </button>
                ))}
              </div>
              <span className="text-[10px] font-mono-tabular text-ink-muted">
                Add to {CLIENT_LABELS[tab].configPath}
              </span>
            </div>

            <div className="relative">
              <pre className="rounded-xl bg-slate-950/90 text-slate-200 p-3 text-[11px] font-mono-tabular overflow-x-auto border border-slate-800">
                {snippet}
              </pre>
              <button
                type="button"
                onClick={() =>
                  copyText(
                    snippet,
                    'config',
                    `Copied ${CLIENT_LABELS[tab].label} MCP config snippet.`
                  )
                }
                className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-lg bg-slate-800/90 px-2.5 py-1 text-[10px] font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer"
              >
                {copied === 'config' ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" /> {tab === 'skill' ? 'Copy Commands' : 'Copy JSON'}
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Security & Bridge Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
        <div className="inline-flex items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
          <span>
            Atomic merge with <code className="font-mono-tabular text-ink">.bak-pooldeck</code>{' '}
            backup · zero credential reads · secret-free state at{' '}
            <code className="font-mono-tabular text-ink">~/.pooldeck/live-state.json</code>.
          </span>
        </div>
        <div className="inline-flex items-center gap-2">
          {activeFlagCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[10px] font-bold text-amber-600 dark:text-amber-300">
              <Radio className="h-2.5 w-2.5" /> {activeFlagCount} active agent flag(s)
            </span>
          )}
          <button
            type="button"
            onClick={() =>
              copyText(
                'npm run agy-bridge',
                'cmd',
                'Copied `npm run agy-bridge` to run the local telemetry & 1-click setup bridge.'
              )
            }
            className="inline-flex items-center gap-1 font-semibold text-violet-500 hover:underline cursor-pointer"
          >
            <Terminal className="h-3 w-3" />
            {copied === 'cmd' ? 'Copied command' : 'Copy bridge cmd'}
          </button>
        </div>
      </div>
    </section>
  );
}
