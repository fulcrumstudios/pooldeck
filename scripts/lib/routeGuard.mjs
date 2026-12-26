/**
 * PreToolUse rules for AI sessions: never generate media with an outdated model, and use open (expiring) Google Flow
 * credits before paid API billing.
 *
 * The guard only sees command text, so it must recognize a call however a shell wraps it (loops, subshells, `bash -c`,
 * background jobs) without tripping over text that merely mentions one (commit messages, prompts, search patterns).
 */
import { daysUntilBillingDay, getFlowCredits, getTierCapabilitySpec, isStateTierConfigured } from './planState.mjs';

const ALLOW_PAID_ENV_RE = /(?:\$env:)?POOLDECK_ALLOW_PAID_MEDIA\s*=\s*['"]?1['"]?/i;
const ALLOW_LEGACY_ENV_RE = /(?:\$env:)?POOLDECK_ALLOW_LEGACY_IMAGE_MODEL\s*=\s*['"]?1['"]?/i;

const SHELL_TOOLS = new Set(['run_command', 'bash', 'powershell']);
const POWERSHELL_SYNTAX_RE = /(?:^|[\s;({|])\$(?:env:)?\w+\s*=|\b[A-Z][a-z]+-[A-Z]\w+/;
const NESTED_SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'pwsh', 'powershell', 'cmd', 'eval', 'iex', 'invoke-expression']);
const API_RUNNER_RE = /^(?:curl|wget|invoke-restmethod|irm|invoke-webrequest|iwr|python[\d.]*|py|node|bun|deno|uvx?|npx|tsx)$/;
/** Programs that only print, search, or store their arguments. */
const MENTION_PROGRAMS = new Set(
  'echo printf write-host write-output grep egrep rg findstr select-string sls git gh cat type get-content sed awk'.split(' ')
);
const MEDIA_SUBCOMMANDS = new Set(['image', 'video', 'music']);
const READ_ONLY_FLAGS = new Set(['--dry-run', '--help', '-h', '--schema', '--usage']);

// Outdated models that must NEVER be a default now that Nano Banana 3 and Lyria 4 are out.
const LEGACY_IMAGE_MODEL_RE =
  /\b(gemini-nano-banana-2(?:\.\d+)?|nano-banana-2(?:\.\d+)?|nano-banana-pro(?:-preview)?|gemini-3\.1-flash(?:-lite)?-image|gemini-3-pro-image|gemini-2\.5-flash-image|imagen-[\w.-]+)\b/i;
const LEGACY_MUSIC_MODEL_RE = /\b(lyria-3(?:\.\d+|-[\w.-]+)?)\b/i;
/** What `gemini-api music` runs when no `-m` is given. */
const CLI_DEFAULT_MUSIC_MODEL = 'lyria-3.5';

const MEDIA_MODEL_RE = /\b(gemini-nano-banana(?:-[\w.]+)?|veo-[\w.-]+|gemini-omni-[\w.-]+)\b/i;
const ANY_MODEL_RE = /\b(?:gemini-(?:\d|nano|omni)|nano-banana|imagen-|veo-|lyria-)/i;
const GENERATIVE_API_RE =
  /(?:generativelanguage|aiplatform)\.googleapis\.com|interactions\.create|generate_?(?:images|videos|content)/i;

const FLOW_BYPASS_RE = /\b(?:skip|bypass|don['’]?t\s+use|do\s+not\s+use|without|instead\s+of|ignore)\s+(?:google\s+)?flow\b/gi;
const PAID_API_APPROVAL_RE =
  /\b(?:use|run|via|with|allow|approve|go\s+ahead\s+with|stick\s+with|keep\s+using|prefer|force)\s+(?:the\s+)?(?:gemini[- ]api|paid\s+api|api\s+credits?|cloud\s+credits?|ai\s+studio\s+api|vertex\s+api|cli\s+for\s+(?:images?|video))\b/gi;
const LEGACY_IMAGE_APPROVAL_RE =
  /\b(?:use|run|via|with|allow|approve|force|stick\s+with)\s+(?:the\s+)?(?:built[- ]?in\s+image(?:-generator)?|image[- ]generator(?:\s+subagent)?|nano[- ]banana[- ]?2(?:\.\d+)?|older\s+nano\s+banana|legacy\s+image\s+model|gemini-3\.1-flash(?:-lite)?-image|gemini-3-pro-image|gemini-2\.5-flash-image)\b/gi;
const LEGACY_MUSIC_APPROVAL_RE = /\b(?:use|run|via|with|allow|approve|force)\s+(?:the\s+)?lyria[- ]?3(?:\.\d+)?\b/gi;
/** A negation earlier in the same clause: "never use nano banana 2" is the opposite of an approval. */
const NEGATED_CLAUSE_RE =
  /\b(?:not|never|no\s+longer|avoid|stop|(?:do|does|did|should|must|ca|wo|could|would)n['’]?t)\b[^.!?;:,\n—–]*$/i;

/**
 * Splits a Bash or PowerShell command line into top-level statements, each a list of commands (every pipeline stage,
 * subshell, and block), each a list of words. Quoted strings, here-strings, and heredoc bodies stay single words.
 */
function parseShell(source, isPowerShell) {
  const statements = [];
  let rest = source;
  let commands = [];
  let words = [];
  let word = null; // null between words
  let depth = 0;

  const append = (text) => {
    word = (word ?? '') + text;
  };
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  const nest = (step) => {
    endCommand();
    depth = Math.max(0, depth + step);
  };
  const endStatement = () => {
    endCommand();
    if (depth > 0) return; // still inside a subshell or block
    if (commands.length > 0) statements.push(commands);
    commands = [];
  };
  const addHeredoc = ([, , delimiter]) => {
    endWord();
    const bodyStart = rest.indexOf('\n') + 1;
    if (bodyStart === 0) return;
    const closing = new RegExp(String.raw`^[ \t]*${delimiter}[ \t]*\r?$`, 'm').exec(rest.slice(bodyStart));
    const bodyEnd = closing ? bodyStart + closing.index : rest.length;
    words.push(rest.slice(bodyStart, bodyEnd));
    rest = rest.slice(0, bodyStart) + rest.slice(bodyEnd + (closing?.[0].length ?? 0));
  };

  const doubleQuoted = isPowerShell ? /^"((?:[^"`]+|`[\s\S]?)*)"?/ : /^"((?:[^"\\`]+|[\\`][\s\S]?)*)"?/;
  const rules = [
    [/^@(['"])\r?\n([\s\S]*?\n)?\1@/, (m) => append(m[2] ?? '')], // PowerShell here-string
    [/^'((?:[^']+|'')*)'?/, (m) => append(m[1])],
    [doubleQuoted, (m) => append(m[1].replace(/[\\`](["$`\\])/g, '$1'))],
    [/^\$\{[^}\n]*\}/, (m) => append(m[0])],
    [/^<<</, endWord],
    [/^<<[-~]?[ \t]*(['"]?)([A-Za-z_]\w*)\1/, addHeredoc],
    [/^(?:&>>?|[<>]+&?)/, endWord], // redirects, so the `&` in `2>&1` never separates commands
    [/^[\\`^]\r?\n/, endWord], // line continuation
    [isPowerShell ? /^`[\s\S]/ : /^\\[\s\S]/, (m) => append(m[0])],
    [/^(?:&&|\|\||[;&\n])/, endStatement],
    [/^[({]/, () => nest(1)],
    [/^[)}]/, () => nest(-1)],
    [/^[|`]/, endCommand],
    [/^[,\s]/, endWord],
    [/^(?:[^\s'"`\\;|&(){}<>,$@^]+|[\s\S])/, (m) => append(m[0])],
  ];

  while (rest) {
    if (word === null && rest.startsWith('#')) {
      rest = rest.slice(rest.search(/\n|$/)); // comment
      continue;
    }
    for (const [pattern, handle] of rules) {
      const match = pattern.exec(rest);
      if (!match) continue;
      rest = rest.slice(match[0].length);
      handle(match);
      break;
    }
  }
  depth = 0;
  endStatement();
  return statements;
}

/** The top-level statements of a command line as plain text without quotes. */
export const splitShellStatements = (cmd) =>
  parseShell(String(cmd || ''), POWERSHELL_SYNTAX_RE.test(cmd)).map((commands) => commands.flat().join(' '));

/** `& "C:\tools\Gemini-API.cmd"` and `$hero=gemini-api` both run `gemini-api`. */
const programName = (word) =>
  word
    .replace(/^\$[\w:]+=/, '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.(?:exe|cmd|bat|ps1)$/i, '')
    .toLowerCase();

const onlyMentions = (words) => MENTION_PROGRAMS.has(programName(words.find((word) => !/^\w+=/.test(word)) ?? ''));
const isReadOnly = (words) => words.some((word) => READ_ONLY_FLAGS.has(word));

function readCliCall(args, allWords) {
  if (isReadOnly(args)) return null;
  // Global flags may come first: `gemini-api -o json image "hero"`
  const subcommand = args
    .find((arg, i) => MEDIA_SUBCOMMANDS.has(arg.toLowerCase()) || !(arg.startsWith('-') || args[i - 1]?.startsWith('-')))
    ?.toLowerCase();
  if (!MEDIA_SUBCOMMANDS.has(subcommand)) return null;
  const call = { via: 'cli', mediaType: subcommand };
  if (subcommand === 'video') return call;

  const modelFlagAt = args.findIndex((arg) => /^(?:-m|--model)(?:=|$)/.test(arg));
  const model = modelFlagAt < 0 ? '' : (args[modelFlagAt].split('=')[1] ?? args[modelFlagAt + 1] ?? '');
  // A variable can hold any model named elsewhere in the command. Prompts may name a model without using it.
  const named = (/[$%]/.test(model) ? allWords : args).filter((word) => !/\s/.test(word) || /^\s*[[{]/.test(word)).join(' ');
  const legacyModel = (subcommand === 'music' ? LEGACY_MUSIC_MODEL_RE : LEGACY_IMAGE_MODEL_RE).exec(named)?.[1];
  if (legacyModel) return { ...call, legacyModel };

  const usesDefault = modelFlagAt < 0 && !ANY_MODEL_RE.test(named) && !args.some((arg) => arg.startsWith('@'));
  return subcommand === 'music' && usesDefault ? { ...call, legacyModel: CLI_DEFAULT_MUSIC_MODEL, isCliDefault: true } : call;
}

function readDirectApiCall(statementText, commandText) {
  if (!GENERATIVE_API_RE.test(statementText)) return null;
  // A call that names no model takes it from a variable set elsewhere in the command.
  const scope = ANY_MODEL_RE.test(statementText) ? statementText : commandText;
  const legacyMusic = LEGACY_MUSIC_MODEL_RE.exec(scope)?.[1];
  if (legacyMusic) return { via: 'direct', mediaType: 'music', legacyModel: legacyMusic };
  const legacyModel = LEGACY_IMAGE_MODEL_RE.exec(scope)?.[1];
  const model = legacyModel ?? MEDIA_MODEL_RE.exec(scope)?.[1];
  if (!model) return null;
  return { via: 'direct', mediaType: /^(?:veo|gemini-omni)-/i.test(model) ? 'video' : 'image', model, legacyModel };
}

/** Every media generation call that running `source` would make. */
function findMediaCalls(source, isPowerShell) {
  const statements = parseShell(source, isPowerShell);
  const allWords = statements.flat(2);
  const calls = [];
  for (const commands of statements) {
    const running = commands.filter((words) => !onlyMentions(words)).map((words) => ({ words, programs: words.map(programName) }));
    for (const { words, programs } of running) {
      const cliAt = programs.indexOf('gemini-api');
      if (cliAt >= 0) calls.push(readCliCall(words.slice(cliAt + 1), allWords));
      const shellAt = programs.findIndex((program) => NESTED_SHELLS.has(program));
      if (shellAt < 0) continue;
      const nestedPowerShell = /^(?:pwsh|powershell|iex|invoke-expression)$/.test(programs[shellAt]);
      for (const script of words.slice(shellAt + 1).filter((word) => /\s/.test(word))) {
        calls.push(...findMediaCalls(script, nestedPowerShell));
      }
    }
    if (running.some(({ words, programs }) => programs.some((program) => API_RUNNER_RE.test(program)) && !isReadOnly(words))) {
      calls.push(readDirectApiCall(commands.flat().join(' '), allWords.join(' ')));
    }
  }
  return calls.filter(Boolean);
}

/**
 * Classifies a PreToolUse tool invocation: `null` when it generates no media, `{ bypass: true }` when paid media was
 * approved inline, otherwise a detection of either an outdated model or a billed image/video call.
 */
export function classifyMediaToolCall(toolName, toolArgs) {
  const tool = String(toolName || '').trim().toLowerCase();
  const args = toolArgs && typeof toolArgs === 'object' ? toolArgs : {};

  // Antigravity's built-in image-generator is hardcoded to Nano Banana 2 and burns Antigravity Gemini quota.
  if (tool === 'invoke_subagent') {
    if (String(args.TypeName ?? args.typeName ?? '').trim().toLowerCase() !== 'image-generator') return null;
    return {
      kind: 'subagent_image_generator',
      mediaType: 'image',
      isLegacyModel: true,
      legacyModelName: 'Nano Banana 2 (built-in image-generator subagent)',
      surfaceLabel: 'built-in `image-generator` subagent (hardcoded to older Nano Banana 2 on Antigravity quota)',
      targetPoolId: 'antigravity',
    };
  }
  if (!SHELL_TOOLS.has(tool)) return null;

  const cmd = String(args.CommandLine ?? args.command ?? '');
  const calls = findMediaCalls(cmd, tool === 'powershell' || (tool === 'run_command' && POWERSHELL_SYNTAX_RE.test(cmd)));

  // An outdated model anywhere in the command wins, so an approved first call never hides it.
  const legacy = ALLOW_LEGACY_ENV_RE.test(cmd) ? undefined : calls.find((call) => call.legacyModel);
  if (legacy) {
    const { via, mediaType, legacyModel, isCliDefault } = legacy;
    return {
      kind: `legacy_${mediaType}_model`,
      mediaType,
      isLegacyModel: true,
      legacyModelName: legacyModel,
      surfaceLabel:
        via === 'cli'
          ? `\`gemini-api ${mediaType}\` with outdated model \`${legacyModel}\`${isCliDefault ? ' (the CLI default without `-m`)' : ''}`
          : `direct API call with outdated ${mediaType} model \`${legacyModel}\``,
      targetPoolId: 'cloud-credits',
    };
  }

  const billed = calls.find((call) => call.mediaType !== 'music');
  if (!billed) return null;
  if (ALLOW_PAID_ENV_RE.test(cmd)) return { bypass: true, reason: 'explicit_env_override' };
  return {
    kind: `${billed.via === 'cli' ? 'cli_gemini_api' : 'direct_api'}_${billed.mediaType}`,
    mediaType: billed.mediaType,
    isLegacyModel: false,
    surfaceLabel:
      billed.via === 'cli'
        ? `\`gemini-api ${billed.mediaType}\` (bills GEMINI_API_KEY / Cloud API credits, NOT Google Flow)`
        : `direct API call to \`${billed.model}\` (bills Cloud/AI Studio API, NOT Google Flow)`,
    targetPoolId: 'cloud-credits',
  };
}

const approves = (text, phrase) => [...text.matchAll(phrase)].some((match) => !NEGATED_CLAUSE_RE.test(text.slice(0, match.index)));

function hasExplicitUserOverride(lastUserInput, detection) {
  const text = String(lastUserInput || '');
  if (detection.kind === 'legacy_music_model') return approves(text, LEGACY_MUSIC_APPROVAL_RE);
  if (detection.isLegacyModel) return approves(text, LEGACY_IMAGE_APPROVAL_RE);
  return approves(text, FLOW_BYPASS_RE) || approves(text, PAID_API_APPROVAL_RE);
}

/**
 * Evaluates a PreToolUse hook payload against PoolDeck's local telemetry and model-quality rules.
 * Accepts either a preloaded telemetry `state` object or a lazy `() => state` loader so ordinary
 * unguarded commands and env/user overrides never touch disk.
 * Returns `{ decision: 'allow' }` or `{ decision: 'deny', reason: '...' }`.
 */
export function evaluateRouteGuard(payload, stateOrLoader, options = {}) {
  const client = options.client === 'claude' ? 'claude' : 'antigravity';
  const now = options.now instanceof Date ? options.now : new Date();
  const env = options.env || process.env;

  const toolName = client === 'claude' ? payload?.tool_name : payload?.toolCall?.name;
  const toolArgs = client === 'claude' ? payload?.tool_input : payload?.toolCall?.args;
  const lastUserInput = client === 'claude' ? '' : payload?.lastUserInput;

  const detection = classifyMediaToolCall(toolName, toolArgs);
  if (!detection || detection.bypass) {
    return { decision: 'allow', skippedReason: detection?.reason || 'not_guarded_media_call' };
  }

  let resolvedState;
  let stateLoaded = false;
  const loadState = () => {
    if (!stateLoaded) {
      resolvedState = typeof stateOrLoader === 'function' ? stateOrLoader() : stateOrLoader;
      stateLoaded = true;
    }
    return resolvedState;
  };
  const formatFlowBalance = (flow, flowRemaining) =>
    `${flowRemaining.toLocaleString()}/${flow.limit.toLocaleString()} monthly Google Flow credits open`;

  // 1. UNCONDITIONAL LEGACY MODEL BAN (Nano Banana 1/2/2.1/Pro, image-generator Nano Banana 2, Lyria 3*)
  // Never silently downgrade to older models even if Flow is empty or paid API is approved.
  if (detection.isLegacyModel) {
    if (
      String(env?.POOLDECK_ALLOW_LEGACY_IMAGE_MODEL || '').trim() === '1' ||
      hasExplicitUserOverride(lastUserInput, detection)
    ) {
      return { decision: 'allow', skippedReason: 'explicit_legacy_override' };
    }

    if (detection.kind === 'legacy_music_model') {
      return {
        decision: 'deny',
        reason: `PoolDeck Quality Guard blocked ${detection.surfaceLabel}. Always use \`lyria-4\` (\`gemini-api music -m lyria-4\` / \`model: "lyria-4"\`) instead of older \`lyria-3*\` models.`,
        detection,
      };
    }

    const flow = getFlowCredits(loadState());
    const flowRemaining = flow.flagged ? 0 : flow.remaining;
    const flowHint =
      flowRemaining > 0
        ? `You have ${formatFlowBalance(flow, flowRemaining)} — route to Google Flow (https://flow.google.com/ via already-signed-in personal Chrome \`browser\` subagent or a ready-to-paste Flow prompt pack) for **Nano Banana 3 Studio** (14 refs, alpha PNG, SVG layers, up to 8K upscale at $0 API/AGY burn).`
        : 'Use **Google Flow** (https://flow.google.com/) or **`gemini-nano-banana-3`** (`gemini-api image -m gemini-nano-banana-3`) instead.';

    return {
      decision: 'deny',
      reason: [
        `PoolDeck Quality Guard blocked ${detection.surfaceLabel} — DO NOT default to Nano Banana 2/2.1 or older image models when **Nano Banana 3** is available.`,
        flowHint,
        'If the user explicitly approves API fallback, use `-m gemini-nano-banana-3` (with `POOLDECK_ALLOW_PAID_MEDIA=1`). Never fall back to `image-generator` (Nano Banana 2) or `gemini-nano-banana-2.1` / `gemini-3.1-flash-image` unless the user explicitly asks for the older model by name.',
      ].join('\n'),
      detection,
      flowRemaining,
      flowLimit: flow.limit,
    };
  }

  // 2. FLOW-FIRST SMART ROUTING (when monthly Google Flow credits are open)
  if (String(env?.POOLDECK_ALLOW_PAID_MEDIA || '').trim() === '1') {
    return { decision: 'allow', skippedReason: 'process_env_override' };
  }
  if (hasExplicitUserOverride(lastUserInput, detection)) {
    return { decision: 'allow', skippedReason: 'explicit_user_override' };
  }

  const state = loadState();
  if (!isStateTierConfigured(state)) {
    return { decision: 'allow', skippedReason: 'tier_not_configured' };
  }
  if (!(getTierCapabilitySpec(state.selectedTier)?.flowMonthlyCredits > 0)) {
    return { decision: 'allow', skippedReason: 'tier_has_no_flow_credits' };
  }

  const flow = getFlowCredits(state);
  const flowRemaining = flow.flagged ? 0 : flow.remaining;
  if (flow.flagged) {
    return { decision: 'allow', skippedReason: 'flow_flagged_depleted' };
  }
  if (flowRemaining <= 0) {
    return { decision: 'allow', skippedReason: 'flow_exhausted' };
  }

  const flowBalance = formatFlowBalance(flow, flowRemaining);

  const daysLeft = daysUntilBillingDay(state.billingDayOfMonth, now);
  const activeUsd = Number(state.creditVault?.activeBalanceUsd || 0);
  const burnContext =
    activeUsd <= 0
      ? ' PoolDeck shows $0 stacked Cloud/AI Studio credits confirmed (likely burning paid billing).'
      : ` Cloud/AI Studio stacked credits ($${activeUsd.toFixed(0)}) roll over 12 months, whereas Flow credits expire monthly.`;
  const mediaFeature =
    detection.mediaType === 'video'
      ? 'Veo 3.1 cinema & 4K upscale'
      : 'Nano Banana 3 Studio (same model + 14 refs, alpha PNG, SVG layers & up to 8K upscale)';

  return {
    decision: 'deny',
    reason: [
      `PoolDeck Smart Route Guard blocked ${detection.surfaceLabel} because you have ${flowBalance} (resets in ${daysLeft}d, no rollover) with ${mediaFeature} at $0 API/Antigravity burn.${burnContext}`,
      'Route via Google Flow FIRST (https://flow.google.com/):',
      '1) Personal Chrome is already signed into the user\'s Google AI Ultra account for Flow — delegate to the built-in `browser` subagent to generate directly in https://flow.google.com/ (or use Studio Chrome :9333 if signed in), download outputs locally, and log usage via `pooldeck_log_usage({ poolId: "google-flow", delta, label })`.',
      '2) If headless/browser automation is not suitable, DO NOT silently fall back to paid `gemini-api` or built-in `image-generator` (Nano Banana 2). Deliver a copy-paste Flow prompt pack for https://flow.google.com/ or ask the user to explicitly approve paid API (`POOLDECK_ALLOW_PAID_MEDIA=1` with `-m gemini-nano-banana-3` only).',
    ].join('\n'),
    detection,
    flowRemaining,
    flowLimit: flow.limit,
    daysUntilReset: daysLeft,
  };
}
