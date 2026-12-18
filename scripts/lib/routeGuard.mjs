import { getTierCapabilitySpec } from './sessionBrief.mjs';

const DAY_MS = 24 * 3600 * 1000;

const ALLOW_PAID_ENV_RE = /(?:\$env:)?POOLDECK_ALLOW_PAID_MEDIA\s*=\s*['"]?1['"]?/i;
const ALLOW_LEGACY_ENV_RE = /(?:\$env:)?POOLDECK_ALLOW_LEGACY_IMAGE_MODEL\s*=\s*['"]?1['"]?/i;
const READ_ONLY_MEDIA_FLAGS_RE = /(?:^|\s)(--dry-run|--help|-h|--schema|--usage)(?=\s|$)/i;

// Leading wrappers that still execute the following command (env assignments, PowerShell/Bash subshells, call operator, DPAPI secret runner).
const LEADING_WRAPPER_RE =
  /^(?:(?:[A-Za-z_][A-Za-z0-9_]*=\$\(\s*)|(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S+)\s+)|(?:env\s+(?:-u\s+\S+\s+)*)|(?:with-agent-env(?:\.ps1)?\s+)|(?:&\s+)|(?:\$\w+\s*=\s*\$\(\s*)|(?:\$\w+\s*=\s*\(\s*)|(?:\$\w+\s*=\s*))+/i;

const GEMINI_API_MEDIA_STMT_RE =
  /^['"]?(?:[\w:\\/.-]*[/\\])?gemini-api(?:\.exe)?['"]?\s+(image|video|music)\b/i;

const DIRECT_API_RUNNER_STMT_RE =
  /^['"]?(?:[\w:\\/.-]*[/\\])?(?:curl(?:\.exe)?|Invoke-RestMethod|irm|python3?(?:\.exe)?|py(?:\.exe)?|node(?:\.exe)?)['"]?\b/i;

// Legacy / inferior image models that must NEVER be defaulted to now that Nano Banana 3 is out.
const LEGACY_IMAGE_MODEL_RE =
  /\b(gemini-nano-banana-2(?:\.\d+)?|nano-banana-2(?:\.\d+)?|nano-banana-pro(?:-preview)?|gemini-3\.1-flash(?:-lite)?-image|gemini-3-pro-image|gemini-2\.5-flash-image|imagen-[\w.-]+)\b/i;

const LEGACY_MUSIC_MODEL_RE = /\b(lyria-3(?:\.\d+|-[\w.-]+)?)\b/i;

const DIRECT_MEDIA_MODEL_RE =
  /\b(gemini-nano-banana(?:-[\w.]+)?|gemini-3\.1-flash(?:-lite)?-image|gemini-3-pro-image|gemini-2\.5-flash-image|nano-banana-pro(?:-preview)?|imagen-[\w.-]+|veo-[\w.-]+|gemini-omni-[\w.-]+)\b/i;
const DIRECT_API_CALL_RE =
  /(generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com|interactions\.create|generate_images|generateImages|generateContent)/i;

const EXPLICIT_FLOW_BYPASS_RE =
  /\b(?:skip|bypass|don'?t\s+use|do\s+not\s+use|without|instead\s+of|ignore)\s+(?:google\s+)?flow\b/i;
const EXPLICIT_API_APPROVAL_RE =
  /\b(?:use|run|via|with|allow|approve|go\s+ahead\s+with|stick\s+with|keep\s+using|prefer|force)\s+(?:the\s+)?(?:gemini[- ]api|paid\s+api|api\s+credits?|cloud\s+credits?|ai\s+studio\s+api|vertex\s+api|cli\s+for\s+(?:images?|video))\b/i;
const EXPLICIT_LEGACY_IMAGE_APPROVAL_RE =
  /\b(?:use|run|via|with|allow|approve|force|stick\s+with)\s+(?:the\s+)?(?:built[- ]?in\s+image(?:-generator)?|image[- ]generator(?:\s+subagent)?|nano[- ]banana[- ]?2(?:\.\d+)?|older\s+nano\s+banana|legacy\s+image\s+model|gemini-3\.1-flash(?:-lite)?-image|gemini-3-pro-image|gemini-2\.5-flash-image)\b/i;
const EXPLICIT_LEGACY_MUSIC_APPROVAL_RE =
  /\b(?:use|run|via|with|allow|approve|force)\s+(?:the\s+)?lyria[- ]?3(?:\.\d+)?\b/i;

function isStateTierConfigured(state) {
  if (!state || typeof state !== 'object') return false;
  if (state.tierConfigured === true) return true;
  if (state.tierConfigured === false) return false;
  const hasPools = Boolean(state.pools && Object.keys(state.pools).length > 0);
  return Boolean((state.updatedAt || hasPools) && getTierCapabilitySpec(state.selectedTier));
}

function daysUntilBillingDay(billingDay, now = new Date()) {
  const candidate = new Date(now.getFullYear(), now.getMonth(), Math.min(28, Math.max(1, billingDay || 15)));
  if (candidate.getTime() <= now.getTime()) candidate.setMonth(candidate.getMonth() + 1);
  return Math.max(0, Math.ceil((candidate.getTime() - now.getTime()) / DAY_MS));
}

/**
 * Splits a shell / PowerShell command line into top-level executable statements,
 * respecting single/double quotes and PowerShell here-strings (@"..."@ / @'...'@)
 * so quoted mentions inside commit messages, prompts, or grep patterns never split.
 */
export function splitShellStatements(cmd) {
  const text = String(cmd || '');
  const statements = [];
  let buf = '';
  let inSingle = false;
  let inDouble = false;
  let hereQuote = null; // '"' or "'"

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1] || '';

    if (hereQuote) {
      buf += ch;
      if (ch === hereQuote && next === '@' && (i === 0 || text[i - 1] === '\n' || text[i - 1] === '\r')) {
        buf += '@';
        i += 1;
        hereQuote = null;
      }
      continue;
    }

    if (!inSingle && !inDouble && ch === '@' && (next === '"' || next === "'")) {
      const after = text[i + 2] || '';
      if (after === '\n' || after === '\r') {
        hereQuote = next;
        buf += ch + next;
        i += 1;
        continue;
      }
    }

    if (inDouble) {
      buf += ch;
      if ((ch === '\\' || ch === '`') && next) {
        buf += next;
        i += 1;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }

    if (inSingle) {
      buf += ch;
      if (ch === "'" && next === "'") {
        buf += next;
        i += 1;
        continue;
      }
      if (ch === "'") inSingle = false;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      buf += ch;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      buf += ch;
      continue;
    }

    // Statement separators outside quotes: ;, \n, \r, &&, ||, |
    if (ch === ';' || ch === '\n' || ch === '\r') {
      if (buf.trim()) statements.push(buf.trim());
      buf = '';
      continue;
    }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (buf.trim()) statements.push(buf.trim());
      buf = '';
      i += 1;
      continue;
    }
    if (ch === '|') {
      if (buf.trim()) statements.push(buf.trim());
      buf = '';
      continue;
    }

    buf += ch;
  }

  if (buf.trim()) statements.push(buf.trim());
  return statements;
}

/**
 * Classifies a PreToolUse tool invocation to determine whether it:
 *  1) uses an outdated/inferior model (built-in Nano Banana 2 `image-generator`,
 *     `gemini-nano-banana-2.1`, `gemini-3.1-flash-image`, `lyria-3*`, etc.), OR
 *  2) attempts paid-API image/video generation when Google Flow credits are open.
 */
export function classifyMediaToolCall(toolName, toolArgs) {
  const lowerTool = String(toolName || '').trim().toLowerCase();
  const args = toolArgs && typeof toolArgs === 'object' ? toolArgs : {};

  // 1. Antigravity built-in image-generator subagent (hardcoded to older Nano Banana 2 + burns AGY Gemini quota)
  if (lowerTool === 'invoke_subagent') {
    const typeName = String(args.TypeName ?? args.typeName ?? '').trim().toLowerCase();
    if (typeName === 'image-generator') {
      return {
        kind: 'subagent_image_generator',
        mediaType: 'image',
        isLegacyModel: true,
        legacyModelName: 'Nano Banana 2 (built-in image-generator subagent)',
        surfaceLabel: 'built-in `image-generator` subagent (hardcoded to older Nano Banana 2 on Antigravity quota)',
        targetPoolId: 'antigravity',
      };
    }
    return null;
  }

  // 2. Shell command invocations (Antigravity `run_command` or Claude Code `Bash`)
  if (lowerTool === 'run_command' || lowerTool === 'bash') {
    const cmd = String(args.CommandLine ?? args.command ?? '').trim();
    if (!cmd) return null;

    const allowPaidMedia = ALLOW_PAID_ENV_RE.test(cmd);
    const allowLegacyModel = ALLOW_LEGACY_ENV_RE.test(cmd);

    const statements = splitShellStatements(cmd);
    for (const rawStmt of statements) {
      const stmt = rawStmt.replace(LEADING_WRAPPER_RE, '').trim();
      if (!stmt) continue;
      if (READ_ONLY_MEDIA_FLAGS_RE.test(stmt)) continue;

      const cliMatch = GEMINI_API_MEDIA_STMT_RE.exec(stmt);
      if (cliMatch) {
        const subcmd = cliMatch[1].toLowerCase();

        // Check legacy music model (lyria-3 / lyria-3.5) explicitly passed
        if (subcmd === 'music') {
          const legacyMusic = LEGACY_MUSIC_MODEL_RE.exec(stmt);
          if (legacyMusic && !allowLegacyModel) {
            return {
              kind: 'legacy_music_model',
              mediaType: 'music',
              isLegacyModel: true,
              legacyModelName: legacyMusic[1],
              surfaceLabel: `\`gemini-api music\` with outdated model \`${legacyMusic[1]}\``,
              targetPoolId: 'cloud-credits',
              allowPaidMedia,
            };
          }
          continue;
        }

        // Check legacy image model (Nano Banana 1/2/2.1/Pro / Imagen) even if paid API was approved!
        const legacyImg = subcmd === 'image' ? LEGACY_IMAGE_MODEL_RE.exec(stmt) : null;
        if (legacyImg && !allowLegacyModel) {
          return {
            kind: 'legacy_image_model',
            mediaType: 'image',
            isLegacyModel: true,
            legacyModelName: legacyImg[1],
            surfaceLabel: `\`gemini-api image\` with outdated model \`${legacyImg[1]}\``,
            targetPoolId: 'cloud-credits',
            allowPaidMedia,
          };
        }

        if (allowPaidMedia) {
          return { bypass: true, reason: 'explicit_env_override' };
        }

        return {
          kind: subcmd === 'video' ? 'cli_gemini_api_video' : 'cli_gemini_api_image',
          mediaType: subcmd,
          isLegacyModel: false,
          surfaceLabel: `\`gemini-api ${subcmd}\` (bills GEMINI_API_KEY / Cloud API credits, NOT Google Flow)`,
          targetPoolId: 'cloud-credits',
        };
      }

      if (DIRECT_API_RUNNER_STMT_RE.test(stmt) && DIRECT_API_CALL_RE.test(stmt)) {
        const legacyMusic = LEGACY_MUSIC_MODEL_RE.exec(stmt);
        if (legacyMusic && !allowLegacyModel) {
          return {
            kind: 'legacy_music_model',
            mediaType: 'music',
            isLegacyModel: true,
            legacyModelName: legacyMusic[1],
            surfaceLabel: `direct API call with outdated music model \`${legacyMusic[1]}\``,
            targetPoolId: 'cloud-credits',
            allowPaidMedia,
          };
        }

        const legacyImg = LEGACY_IMAGE_MODEL_RE.exec(stmt);
        if (legacyImg && !allowLegacyModel) {
          return {
            kind: 'legacy_image_model',
            mediaType: 'image',
            isLegacyModel: true,
            legacyModelName: legacyImg[1],
            surfaceLabel: `direct API call with outdated image model \`${legacyImg[1]}\``,
            targetPoolId: 'cloud-credits',
            allowPaidMedia,
          };
        }

        if (DIRECT_MEDIA_MODEL_RE.test(stmt)) {
          if (allowPaidMedia) {
            return { bypass: true, reason: 'explicit_env_override' };
          }
          const modelMatch = DIRECT_MEDIA_MODEL_RE.exec(stmt);
          const modelName = modelMatch ? modelMatch[1] : 'media model';
          const isVideo = /^(veo-|gemini-omni-)/i.test(modelName);
          return {
            kind: isVideo ? 'direct_api_video' : 'direct_api_image',
            mediaType: isVideo ? 'video' : 'image',
            isLegacyModel: false,
            surfaceLabel: `direct API call to \`${modelName}\` (bills Cloud/AI Studio API, NOT Google Flow)`,
            targetPoolId: 'cloud-credits',
          };
        }
      }
    }
  }

  return null;
}

export function hasExplicitUserOverride(lastUserInput, detection) {
  const text = String(lastUserInput || '').trim();
  if (!text) return false;
  if (detection?.kind === 'legacy_music_model') {
    return EXPLICIT_LEGACY_MUSIC_APPROVAL_RE.test(text);
  }
  if (detection?.isLegacyModel) {
    return EXPLICIT_LEGACY_IMAGE_APPROVAL_RE.test(text);
  }
  if (EXPLICIT_FLOW_BYPASS_RE.test(text)) return true;
  return EXPLICIT_API_APPROVAL_RE.test(text);
}

/**
 * Evaluates a PreToolUse hook payload against PoolDeck local telemetry & model-quality invariants.
 * Returns `{ decision: 'allow' }` or `{ decision: 'deny', reason: '...' }`.
 */
export function evaluateRouteGuard(payload, state, options = {}) {
  const client = options.client === 'claude' ? 'claude' : 'antigravity';
  const now = options.now instanceof Date ? options.now : new Date();
  const env = options.env || process.env;

  const toolName = client === 'claude' ? payload?.tool_name : payload?.toolCall?.name;
  const toolArgs = client === 'claude' ? payload?.tool_input : payload?.toolCall?.args;
  const lastUserInput = client === 'claude' ? '' : payload?.lastUserInput || '';

  const detection = classifyMediaToolCall(toolName, toolArgs);
  if (!detection || detection.bypass) {
    return { decision: 'allow', skippedReason: detection?.reason || 'not_guarded_media_call' };
  }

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

    const tier = isStateTierConfigured(state) ? getTierCapabilitySpec(state?.selectedTier) : null;
    const flowPool = state?.pools?.['google-flow'] || {};
    const flowLimit =
      typeof flowPool.limit === 'number' && flowPool.limit > 0
        ? flowPool.limit
        : tier?.flowMonthlyCredits || 0;
    const flowRem =
      flowLimit > 0 && !state?.poolFlags?.['google-flow']?.depleted
        ? Math.max(0, Math.round(flowLimit - Number(flowPool.used || 0)))
        : 0;
    const flowHint =
      flowRem > 0
        ? `You have ${flowRem.toLocaleString()}/${flowLimit.toLocaleString()} monthly Google Flow credits open — route to Google Flow (https://flow.google.com/ via already-signed-in personal Chrome \`browser\` subagent or a ready-to-paste Flow prompt pack) for **Nano Banana 3 Studio** (14 refs, alpha PNG, SVG layers, up to 8K upscale at $0 API/AGY burn).`
        : 'Use **Google Flow** (https://flow.google.com/) or **`gemini-nano-banana-3`** (`gemini-api image -m gemini-nano-banana-3`) instead.';

    return {
      decision: 'deny',
      reason: [
        `PoolDeck Quality Guard blocked ${detection.surfaceLabel} — DO NOT default to Nano Banana 2/2.1 or older image models when **Nano Banana 3** is available.`,
        flowHint,
        'If the user explicitly approves API fallback, use `-m gemini-nano-banana-3` (with `POOLDECK_ALLOW_PAID_MEDIA=1`). Never fall back to `image-generator` (Nano Banana 2) or `gemini-nano-banana-2.1` / `gemini-3.1-flash-image` unless the user explicitly asks for the older model by name.',
      ].join('\n'),
      detection,
      flowRemaining: flowRem,
      flowLimit,
    };
  }

  // 2. FLOW-FIRST SMART ROUTING (when monthly Google Flow credits are open)
  if (String(env?.POOLDECK_ALLOW_PAID_MEDIA || '').trim() === '1') {
    return { decision: 'allow', skippedReason: 'process_env_override' };
  }

  if (hasExplicitUserOverride(lastUserInput, detection)) {
    return { decision: 'allow', skippedReason: 'explicit_user_override' };
  }

  if (!isStateTierConfigured(state)) {
    return { decision: 'allow', skippedReason: 'tier_not_configured' };
  }

  const tier = getTierCapabilitySpec(state?.selectedTier);
  if (!tier || tier.flowMonthlyCredits <= 0) {
    return { decision: 'allow', skippedReason: 'tier_has_no_flow_credits' };
  }

  if (state?.poolFlags?.['google-flow']?.depleted) {
    return { decision: 'allow', skippedReason: 'flow_flagged_depleted' };
  }

  const flowPool = state?.pools?.['google-flow'] || {};
  const limit = typeof flowPool.limit === 'number' && flowPool.limit > 0 ? flowPool.limit : tier.flowMonthlyCredits;
  const used = typeof flowPool.used === 'number' && flowPool.used >= 0 ? flowPool.used : 0;
  const remaining = Math.max(0, Math.round(limit - used));

  if (remaining <= 0) {
    return { decision: 'allow', skippedReason: 'flow_exhausted' };
  }

  const daysLeft = daysUntilBillingDay(state?.billingDayOfMonth, now);
  const flowHeadline = `${remaining.toLocaleString()}/${limit.toLocaleString()} monthly Google Flow credits open (resets in ${daysLeft}d, no rollover)`;

  const activeUsd = Number(state?.creditVault?.activeBalanceUsd || 0);
  const burnContext =
    activeUsd <= 0
      ? ' PoolDeck shows $0 stacked Cloud/AI Studio credits confirmed (likely burning paid billing).'
      : ` Cloud/AI Studio stacked credits ($${activeUsd.toFixed(0)}) roll over 12 months, whereas Flow credits expire monthly.`;

  const mediaFeature =
    detection.mediaType === 'video'
      ? 'Veo 3.1 cinema & 4K upscale'
      : 'Nano Banana 3 Studio (same model + 14 refs, alpha PNG, SVG layers & up to 8K upscale)';

  const reason = [
    `PoolDeck Smart Route Guard blocked ${detection.surfaceLabel} because you have ${flowHeadline} with ${mediaFeature} at $0 API/Antigravity burn.${burnContext}`,
    'Route via Google Flow FIRST (https://flow.google.com/):',
    '1) Personal Chrome is already signed into the user\'s Google AI Ultra account for Flow — delegate to the built-in `browser` subagent to generate directly in https://flow.google.com/ (or use Studio Chrome :9333 if signed in), download outputs locally, and log usage via `pooldeck_log_usage({ poolId: "google-flow", delta, label })`.',
    '2) If headless/browser automation is not suitable, DO NOT silently fall back to paid `gemini-api` or built-in `image-generator` (Nano Banana 2). Deliver a copy-paste Flow prompt pack for https://flow.google.com/ or ask the user to explicitly approve paid API (`POOLDECK_ALLOW_PAID_MEDIA=1` with `-m gemini-nano-banana-3` only).',
  ].join('\n');

  return {
    decision: 'deny',
    reason,
    detection,
    flowRemaining: remaining,
    flowLimit: limit,
    daysUntilReset: daysLeft,
  };
}
