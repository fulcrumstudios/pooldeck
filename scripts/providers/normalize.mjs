/**
 * Shared multi-provider telemetry normalizer used by `agy-bridge.mjs`, `pooldeck-mcp.mjs`, and Home service.
 * Adds TTL + in-flight deduplication + Stale-While-Revalidate caching around `agy usage --json`.
 */
import { extractAgyUsageGroups } from '../../src/shared/agyUsageCore.mjs';
import { AGY_BIN, spawnStaticCli } from '../lib/subprocess.mjs';
import { mergeTelemetryPatch, readTelemetryState } from '../lib/telemetryStore.mjs';
import { readCodexTelemetry } from './codex.mjs';
import { readClaudeTelemetry } from './claude.mjs';

const AGY_TIMEOUT_MS = 10_000;
const AGY_SOFT_TTL_MS = 25_000;
const AGY_SWR_TTL_MS = 120_000;

let agyCache = null;
let agyInFlight = null;

export function parseAgyUsageJson(rawJson, now = new Date()) {
  const groups = extractAgyUsageGroups(JSON.parse(rawJson)) ?? [];
  const nowIso = now.toISOString();
  return Object.fromEntries(
    groups.map((grp) => [
      grp.poolId,
      {
        primaryRemainingPct: grp.fiveHourRemainingPct,
        weeklyRemainingPct: grp.weeklyRemainingPct,
        exactPrimaryResetAt: grp.fiveHourResetAt,
        exactWeeklyResetAt: grp.weeklyResetAt,
        verifiedSource: 'agy_cli_live',
        freshnessState: 'live',
        lastVerifiedAt: nowIso,
        lastUpdatedAt: nowIso,
      },
    ])
  );
}

const notLive = (note) => ({ live: false, rawJson: null, poolsPatch: null, note });

/** Never rejects: a missing, slow, or unreadable CLI just means there is no live reading. */
async function queryAgyUsage() {
  let rawJson;
  try {
    rawJson = await spawnStaticCli(AGY_BIN, ['usage', '--json'], { timeoutMs: AGY_TIMEOUT_MS });
  } catch {
    return notLive('agy CLI unavailable; using cached state');
  }
  try {
    const poolsPatch = parseAgyUsageJson(rawJson);
    if (Object.keys(poolsPatch).length === 0) return notLive('No groups in agy output');
    const res = { live: true, rawJson, poolsPatch, note: 'Live agy usage --json' };
    agyCache = { at: Date.now(), res };
    return res;
  } catch {
    return notLive('Could not parse agy output');
  }
}

function runAgyUsageLive() {
  agyInFlight ??= queryAgyUsage().finally(() => {
    agyInFlight = null;
  });
  return agyInFlight;
}

export async function tryFetchLiveAgyPools({ force = false } = {}) {
  if (process.env.POOLDECK_DISABLE_LIVE_AGY === '1') return notLive('Disabled via POOLDECK_DISABLE_LIVE_AGY=1');
  const age = agyCache ? Date.now() - agyCache.at : Infinity;
  if (force || age >= AGY_SWR_TTL_MS) return runAgyUsageLive();
  if (age < AGY_SOFT_TTL_MS) return { ...agyCache.res, cached: true };
  void runAgyUsageLive();
  return { ...agyCache.res, cached: true, revalidating: true };
}

export async function collectMultiProviderTelemetry({
  refreshAgy = true,
  forceAgy = false,
  persist = true,
  codexHome,
  claudeHome,
} = {}) {
  const skipLocalProviders = process.env.POOLDECK_DISABLE_LOCAL_PROVIDERS === '1';
  const [agyRes, codex, claude, existingState] = await Promise.all([
    refreshAgy ? tryFetchLiveAgyPools({ force: forceAgy }) : notLive('cached'),
    skipLocalProviders ? null : readCodexTelemetry({ codexHome }),
    skipLocalProviders ? null : readClaudeTelemetry({ claudeHome }),
    readTelemetryState(),
  ]);

  const poolsPatch = { ...agyRes.poolsPatch };
  const nowIso = new Date().toISOString();

  if (codex?.available) {
    poolsPatch['openai-codex'] = {
      name: 'OpenAI Codex · GPT-6.3-Astra',
      shortName: 'Codex Astra',
      metering: 'dual_percent',
      primaryRemainingPct: codex.primaryRemainingPct,
      weeklyRemainingPct: codex.weeklyRemainingPct,
      exactPrimaryResetAt: codex.exactPrimaryResetAt,
      exactWeeklyResetAt: codex.exactWeeklyResetAt,
      verifiedSource: 'codex_local_live',
      freshnessState: codex.freshnessState,
      subscriptionLabel: codex.subscriptionLabel,
      lastVerifiedAt: codex.observedAt,
      lastUpdatedAt: nowIso,
    };
  }

  if (claude?.available) {
    const existingClaude = existingState?.pools?.['claude-code'];
    const keepExtensionSource = existingClaude?.verifiedSource === 'extension_live';
    poolsPatch['claude-code'] = {
      name: 'Claude Code · Anthropic Direct',
      shortName: 'Claude Code',
      metering: 'dual_percent',
      observedApiActivityUsd5h: claude.observedApiActivityUsd5h,
      observedApiActivityUsd7d: claude.observedApiActivityUsd7d,
      recentSessions24h: claude.recentSessions24h,
      estimatedPrimaryResetAt: claude.estimatedPrimaryResetAt,
      estimatedWeeklyResetAt: claude.estimatedWeeklyResetAt,
      ...(keepExtensionSource ? {} : { verifiedSource: 'claude_local_activity', lastVerifiedAt: claude.lastActivityAt }),
      lastUpdatedAt: nowIso,
    };
  }

  const state = persist && Object.keys(poolsPatch).length > 0 ? await mergeTelemetryPatch({ pools: poolsPatch }) : existingState;
  return { collectedAt: nowIso, agyStatus: agyRes.live ? 'live_agy_cli' : agyRes.note, agyRawJson: agyRes.rawJson, codex, claude, poolsPatch, state };
}
