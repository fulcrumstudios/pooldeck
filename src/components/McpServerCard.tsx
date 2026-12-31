import { useEffect, useMemo, useState, type ReactNode } from 'react';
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
  type LucideIcon,
} from 'lucide-react';
import { PLAN_TIERS } from '../data/plans';
import { useNow } from '../hooks/useNow';
import type { SessionAwareness } from '../hooks/useSessionAwareness';
import { pushToBridge } from '../store/bridgeSync';
import { useDashboardFields } from '../store/useDashboardStore';
import { copyText } from '../utils/clipboard';
import type { SessionClientId, SessionClientStatus } from '../utils/sessionAwarenessBridge';
import { buildClientSideSessionBriefPreview, buildOneLineSetupCommand } from '../utils/sessionSetup';
import type { Notify } from './ui/Toast';

type ClientInfo = Pick<SessionClientStatus, 'id' | 'name' | 'mechanisms'> & Partial<SessionClientStatus>;

/** Shown while the bridge is offline. Online, it knows which of them are on this PC. */
const CLIENTS: ClientInfo[] = [
  { id: 'antigravity', name: 'Antigravity', mechanisms: ['MCP Server', 'SessionStart Hook', '3 Skills'] },
  { id: 'claude', name: 'Claude Code', mechanisms: ['MCP Server', 'SessionStart Hook', '3 Skills'] },
  { id: 'cursor', name: 'Cursor', mechanisms: ['MCP Server + Instructions'] },
  { id: 'gemini-cli', name: 'Gemini CLI', mechanisms: ['MCP Server + Instructions'] },
  { id: 'codex', name: 'OpenAI Codex', mechanisms: ['MCP Server + Instructions'] },
  { id: 'grok', name: 'Grok Build', mechanisms: ['MCP Server + Instructions'] },
];

const MCP_TOOLS = [
  { name: 'pooldeck_status', desc: 'Live AGY + Flow/Colab/Cloud balances & brief' },
  { name: 'pooldeck_route_task', desc: 'Best open pool (Google + Codex + Claude + Grok)' },
  { name: 'pooldeck_log_usage', desc: 'Log spend or 402/429 depletion flag' },
  { name: 'pooldeck_workflow_recipe', desc: 'Auto-adapted multi-pool workflow' },
  { name: 'pooldeck_claim_reminders', desc: 'Unclaimed & expiring credits check' },
];

const MCP_CONFIG = JSON.stringify({ mcpServers: { pooldeck: { command: 'node', args: ['<path-to-repo>/scripts/pooldeck-mcp.mjs'] } } }, null, 2);
const GROK_TOML_CONFIG = `[mcp_servers.pooldeck]
command = "node"
args = ["<path-to-repo>/scripts/pooldeck-mcp.mjs"]

# Or register in one line with the Grok Build CLI:
# grok mcp add pooldeck -- node <path-to-repo>/scripts/pooldeck-mcp.mjs`;

const SKILL_URL = 'https://raw.githubusercontent.com/fulcrumstudios/pooldeck/main/skills/pooldeck-router/SKILL.md';
const SKILL_COMMANDS = `# Install the closed-loop auto-routing skill (macOS/Linux)
mkdir -p ~/.gemini/config/skills/pooldeck-router
curl -fsSL ${SKILL_URL} \\
  -o ~/.gemini/config/skills/pooldeck-router/SKILL.md

# Windows PowerShell:
New-Item -ItemType Directory -Force "$HOME\\.gemini\\config\\skills\\pooldeck-router" | Out-Null
irm ${SKILL_URL} -OutFile "$HOME\\.gemini\\config\\skills\\pooldeck-router\\SKILL.md"`;

const MANUAL_SETUPS = [
  { id: 'antigravity', label: 'Antigravity', configPath: '~/.gemini/config/mcp_config.json', snippet: MCP_CONFIG },
  { id: 'claude', label: 'Claude Code', configPath: '~/.claude.json + ~/.claude/settings.json', snippet: MCP_CONFIG },
  { id: 'cursor', label: 'Cursor', configPath: '~/.cursor/mcp.json', snippet: MCP_CONFIG },
  { id: 'grok', label: 'Grok Build', configPath: '~/.grok/config.toml', snippet: GROK_TOML_CONFIG },
  { id: 'skill', label: 'Auto-Router Skill', configPath: '~/.gemini/config/skills/pooldeck-router/SKILL.md', snippet: SKILL_COMMANDS },
];

interface CopyButtonProps {
  text: string;
  label: string;
  copiedLabel?: string;
  /** What the user is told once the text is on the clipboard. */
  message: string;
  icon?: LucideIcon;
  className: string;
  onNotify: Notify;
}

function CopyButton({ text, label, copiedLabel = 'Copied', message, icon: Icon = Copy, className, onNotify }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  const Shown = copied ? Check : Icon;
  return (
    <button type="button" onClick={async () => setCopied(await copyText(text, onNotify, message))} className={`inline-flex items-center gap-1.5 cursor-pointer ${className}`}>
      <Shown className="h-3 w-3" /> {copied ? copiedLabel : label}
    </button>
  );
}

const PILL_TONES = {
  emerald: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-600 dark:text-emerald-300',
  amber: 'bg-amber-500/15 border-amber-500/30 text-amber-700 dark:text-amber-300',
  violet: 'bg-violet-500/12 border-violet-500/25 text-violet-600 dark:text-violet-300',
};

const Pill = ({ tone, children }: { tone: keyof typeof PILL_TONES; children: ReactNode }) => (
  <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${PILL_TONES[tone]}`}>{children}</span>
);

/** One AI tool. With the bridge online, a click picks whether it gets connected. */
function ClientTile({ client, checked, onToggle }: { client: ClientInfo; checked: boolean; onToggle: (() => void) | null }) {
  const look = client.aware
    ? 'border-emerald-500/40 bg-emerald-500/8'
    : onToggle && checked
      ? 'border-violet-500/45 bg-violet-500/8'
      : 'border-hairline surface-elevated';
  const [state, stateLook] = client.aware
    ? ['Aware ✓', 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300']
    : client.detected
      ? ['Detected', 'bg-amber-500/20 text-amber-700 dark:text-amber-300']
      : ['Not found', 'surface-card text-ink-muted'];

  return (
    <label className={`block rounded-xl border p-3 space-y-1.5 transition ${onToggle ? 'cursor-pointer' : ''} ${look}`}>
      <span className="flex items-center justify-between gap-1.5">
        <span className="flex items-center gap-1.5 min-w-0">
          {onToggle && <input type="checkbox" aria-label={`Include ${client.name}`} checked={checked} onChange={onToggle} className="rounded accent-violet-600 shrink-0" />}
          <span className="text-xs font-bold text-ink truncate">{client.name}</span>
        </span>
        {onToggle && <span className={`rounded-full px-1.5 py-0.5 text-[9px] font-bold shrink-0 ${stateLook}`}>{state}</span>}
      </span>
      <span className="flex flex-wrap gap-1">
        {client.mechanisms.map((mechanism) => (
          <span key={mechanism} className="rounded-md surface-card border border-hairline px-1.5 py-0.5 text-[9px] font-semibold text-ink-secondary">{mechanism}</span>
        ))}
      </span>
    </label>
  );
}

function ManualSetup({ onNotify }: { onNotify: Notify }) {
  const [open, setOpen] = useState(false);
  const [setup, setSetup] = useState(MANUAL_SETUPS[0]);
  const Chevron = open ? ChevronUp : ChevronDown;

  return (
    <div className="rounded-xl border border-hairline surface-elevated p-3.5 space-y-3">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="w-full flex items-center justify-between gap-2 text-xs font-semibold text-ink-secondary hover:text-ink cursor-pointer">
        <span className="inline-flex items-center gap-1.5">
          <Cpu className="h-3.5 w-3.5 text-violet-500" /> Advanced: Manual MCP JSON Config &amp; Tool Reference (11 tools)
        </span>
        <Chevron className="h-3.5 w-3.5" />
      </button>

      {open && (
        <div className="space-y-3 pt-1">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 text-[11px]">
            {MCP_TOOLS.map((tool) => (
              <div key={tool.name} className="rounded-xl surface-card px-3 py-2 space-y-0.5">
                <div className="font-mono-tabular font-bold text-ink truncate">{tool.name}</div>
                <div className="text-[10px] text-ink-muted leading-snug">{tool.desc}</div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {MANUAL_SETUPS.map((s) => (
                <button key={s.id} type="button" aria-pressed={setup === s} onClick={() => setSetup(s)} className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${setup === s ? 'bg-violet-600 text-white' : 'surface-card text-ink-secondary hover:text-ink'}`}>
                  {s.label}
                </button>
              ))}
            </div>
            <span className="text-[10px] font-mono-tabular text-ink-muted">Add to {setup.configPath}</span>
          </div>

          <div className="relative">
            <pre className="rounded-xl bg-slate-950/90 text-slate-200 p-3 text-[11px] font-mono-tabular overflow-x-auto border border-slate-800">{setup.snippet}</pre>
            <CopyButton
              key={setup.id}
              text={setup.snippet}
              label={setup.id === 'skill' ? 'Copy Commands' : setup.id === 'grok' ? 'Copy TOML' : 'Copy JSON'}
              message={`Copied ${setup.label} MCP config snippet.`}
              className="absolute top-2 right-2 rounded-lg bg-slate-800/90 px-2.5 py-1 text-[10px] font-semibold text-slate-200 hover:bg-slate-700"
              onNotify={onNotify}
            />
          </div>
        </div>
      )}
    </div>
  );
}

export function McpServerCard({ sessions, onNotify }: { sessions: SessionAwareness; onNotify: Notify }) {
  const data = useDashboardFields('selectedTier', 'billingDayOfMonth', 'externalSubscriptions', 'creditTranches', 'pools', 'poolFlags');
  const { selectedTier, billingDayOfMonth, externalSubscriptions, poolFlags } = data;
  const now = useNow();
  const { status, busy } = sessions;
  const [checking, setChecking] = useState(false);
  const [showBrief, setShowBrief] = useState(true);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  /** What the user ticked or unticked. For the rest, the tools found on this PC are picked. */
  const [picked, setPicked] = useState<Partial<Record<SessionClientId, boolean>>>({});

  const tierName = PLAN_TIERS[selectedTier].shortName;
  const clients: ClientInfo[] = status?.clients ?? CLIENTS;
  const isPicked = (client: ClientInfo) => picked[client.id] ?? (status?.detectedCount ? client.detected === true : client.id === 'antigravity');
  const chosen = clients.filter(isPicked).map((c) => c.id);
  const allAware = status?.allDetectedAware === true;
  const flagCount = Object.values(poolFlags).filter((f) => f.depleted).length;

  /** The bridge reads the brief from the numbers on disk. Until the plan is saved there, this dashboard's own numbers have to do. */
  const preview = useMemo(() => buildClientSideSessionBriefPreview(data, now), [data, now]);
  const brief = status?.tierConfigured
    ? { text: status.briefPreview, tokens: status.briefTokensEstimate, source: 'live from ~/.pooldeck/live-state.json' }
    : { text: preview.text, tokens: preview.tokensEstimate, source: 'preview from this dashboard' };

  const powershellSetup = buildOneLineSetupCommand('powershell', selectedTier, billingDayOfMonth, externalSubscriptions);
  const unixSetup = buildOneLineSetupCommand('unix', selectedTier, billingDayOfMonth, externalSubscriptions);
  const BriefChevron = showBrief ? ChevronUp : ChevronDown;

  const checkBridge = async () => {
    setChecking(true);
    const online = await pushToBridge();
    await sessions.refresh();
    setChecking(false);
    if (!online) onNotify('Local bridge offline — copy the 1-line setup command or start `npm run agy-bridge`.');
  };
  const disconnect = async () => {
    await sessions.uninstall();
    setConfirmDisconnect(false);
  };

  return (
    <section id="session-awareness-card" className="surface-card rounded-2xl p-5 space-y-4 border border-violet-500/25" aria-label="One-Click Session Awareness">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 max-w-2xl">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-500/15 border border-violet-500/30 text-violet-500 shrink-0">
              <Sparkles className="h-4 w-4" />
            </div>
            <h2 className="text-base font-bold text-ink">
              One-Click Session Awareness <span className="text-xs font-semibold text-ink-muted">(Local MCP Server &amp; SessionStart Hook)</span>
            </h2>
            {!status ? (
              <Pill tone="violet">MCP + SessionStart Hook</Pill>
            ) : allAware ? (
              <Pill tone="emerald"><CheckCircle2 className="h-3 w-3" /> {status.awareCount} Client{status.awareCount === 1 ? '' : 's'} Aware</Pill>
            ) : (
              <Pill tone="amber"><Zap className="h-3 w-3" /> {status.detectedCount} Detected · Ready for 1-Click Setup</Pill>
            )}
          </div>
          <p className="text-xs text-ink-secondary leading-relaxed">
            Automatically tell every new <strong>Antigravity, Claude Code, Cursor, Gemini CLI, Codex,</strong> and <strong>Grok Build</strong> session about the
            higher-capability tools already included in your <strong className="text-ink">{tierName}</strong> plan (Google Flow, Colab GPU, stacked AI
            Studio credits, NotebookLM, and partner pools) right at Turn 0 — so sessions stop settling for sub-par defaults.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {status && (
            <button
              type="button"
              disabled={busy || chosen.length === 0}
              onClick={() => void sessions.install(chosen)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white shadow-sm transition disabled:opacity-50 cursor-pointer ${allAware ? 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-600/20' : 'bg-violet-600 hover:bg-violet-500 shadow-violet-600/25'}`}
            >
              {busy ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : allAware ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Zap className="h-3.5 w-3.5" />}
              {busy ? 'Wiring Sessions...' : allAware ? 'Re-Sync Session Brief' : 'Make Sessions Aware (1 Click)'}
            </button>
          )}
          <button type="button" disabled={checking} onClick={() => void checkBridge()} className="inline-flex items-center gap-1.5 rounded-xl border border-hairline surface-elevated px-3 py-2 text-xs font-semibold text-ink hover:border-strong disabled:opacity-50 cursor-pointer">
            <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
            {checking ? 'Checking...' : status ? 'Refresh Status' : 'Detect Local Bridge'}
          </button>
          {status && status.awareCount > 0 && !confirmDisconnect && (
            <button type="button" onClick={() => setConfirmDisconnect(true)} title="Cleanly remove PoolDeck MCP, SessionStart hooks, and skills" className="inline-flex items-center gap-1 rounded-xl border border-rose-500/25 bg-rose-500/8 px-2.5 py-2 text-[11px] font-semibold text-rose-500 hover:bg-rose-500/15 cursor-pointer">
              <Trash2 className="h-3.5 w-3.5" /> Disconnect
            </button>
          )}
        </div>
      </div>

      {confirmDisconnect && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-ink">
            Remove PoolDeck&apos;s MCP entry, <code className="font-mono-tabular">SessionStart</code> hook, and skills? All your other MCP servers, hooks,
            and <code className="font-mono-tabular">live-state.json</code> stay untouched.
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button type="button" onClick={() => setConfirmDisconnect(false)} className="rounded-lg border border-hairline surface-card px-2.5 py-1 text-[11px] font-semibold text-ink cursor-pointer">Cancel</button>
            <button type="button" disabled={busy} onClick={() => void disconnect()} className="rounded-lg bg-rose-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-rose-500 disabled:opacity-50 cursor-pointer">
              Remove PoolDeck Hooks &amp; MCP
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
        {clients.map((client) => (
          <ClientTile
            key={client.id}
            client={client}
            checked={isPicked(client)}
            onToggle={status ? () => setPicked({ ...picked, [client.id]: !isPicked(client) }) : null}
          />
        ))}
      </div>

      {!status && (
        <div className="rounded-xl border border-violet-500/30 bg-violet-500/6 p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="text-xs font-bold text-ink flex items-center gap-1.5">
                <Terminal className="h-3.5 w-3.5 text-violet-500" /> Zero-Clone 1-Line Setup (Pre-filled for {tierName})
              </div>
              <p className="text-[11px] text-ink-secondary">
                No repo clone required — paste once to wire MCP + <code className="font-mono-tabular">SessionStart</code> hook + skills across your
                installed AI tools, or start <code className="font-mono-tabular">npm run agy-bridge</code> for 1-click setup right inside this browser tab.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <CopyButton
                text={powershellSetup}
                label="Copy PowerShell"
                copiedLabel="Copied PowerShell"
                message={`Copied Windows PowerShell 1-line setup (${tierName}). Paste in PowerShell to make sessions aware!`}
                className="rounded-lg bg-violet-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-violet-500"
                onNotify={onNotify}
              />
              <CopyButton
                text={unixSetup}
                label="Copy macOS / Linux"
                copiedLabel="Copied macOS/Linux"
                message={`Copied macOS/Linux 1-line setup (${tierName}). Paste in Terminal to make sessions aware!`}
                className="rounded-lg border border-violet-500/35 surface-card px-3 py-1.5 text-[11px] font-bold text-ink hover:border-violet-500"
                onNotify={onNotify}
              />
              <CopyButton
                text="npm run setup-sessions"
                label="Repo CLI"
                message="Copied `npm run setup-sessions` (for cloned PoolDeck repos)."
                icon={Terminal}
                className="rounded-lg border border-hairline surface-card px-2.5 py-1.5 text-[11px] font-semibold text-ink-secondary hover:text-ink"
                onNotify={onNotify}
              />
            </div>
          </div>
          <pre className="rounded-lg bg-slate-950/90 text-slate-200 px-3 py-2 text-[10px] font-mono-tabular overflow-x-auto border border-slate-800">{powershellSetup}</pre>
        </div>
      )}

      <div className="rounded-xl surface-elevated p-3.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" aria-expanded={showBrief} onClick={() => setShowBrief(!showBrief)} className="inline-flex items-center gap-1.5 text-xs font-bold text-ink cursor-pointer">
            <Eye className="h-3.5 w-3.5 text-emerald-500" /> What Every New Session Sees at Turn 0 <BriefChevron className="h-3.5 w-3.5 text-ink-muted" />
          </button>
          <span className="rounded-full bg-emerald-500/12 border border-emerald-500/25 px-2 py-0.5 text-[10px] font-mono-tabular font-bold text-emerald-700 dark:text-emerald-300">
            ~{brief.tokens} tokens · {brief.source}
          </span>
        </div>
        {showBrief && (
          <pre className="rounded-xl bg-slate-950/92 text-emerald-100/95 p-3 text-[11px] font-mono-tabular whitespace-pre-wrap leading-relaxed border border-slate-800">{brief.text}</pre>
        )}
      </div>

      <ManualSetup onNotify={onNotify} />

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
        <div className="inline-flex items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
          <span>
            Atomic merge with <code className="font-mono-tabular text-ink">.bak-pooldeck</code> backup · zero credential reads · secret-free state at{' '}
            <code className="font-mono-tabular text-ink">~/.pooldeck/live-state.json</code>.
          </span>
        </div>
        <div className="inline-flex items-center gap-2">
          {flagCount > 0 && <Pill tone="amber"><Radio className="h-2.5 w-2.5" /> {flagCount} active agent flag(s)</Pill>}
          <CopyButton
            text="npm run agy-bridge"
            label="Copy bridge cmd"
            copiedLabel="Copied command"
            message="Copied `npm run agy-bridge` to run the local telemetry & 1-click setup bridge."
            icon={Terminal}
            className="font-semibold text-violet-500 hover:underline"
            onNotify={onNotify}
          />
        </div>
      </div>
    </section>
  );
}
