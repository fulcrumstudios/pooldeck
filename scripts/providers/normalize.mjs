/**
 * Shared multi-provider telemetry normalizer used by `agy-bridge.mjs`, `pooldeck-mcp.mjs`, and Home service.
 * Adds TTL + in-flight deduplication + Stale-While-Revalidate caching around `agy usage --json`.
 */
import os from 'node:os';
import { execFile } from 'node:child_process';
import { extractAgyUsageGroups } from '../../src/shared/agyUsageCore.mjs';
import { mergeTelemetryPatch, readTelemetryState } from '../lib/telemetryStore.mjs';
import { readCodexTelemetry } from './codex.mjs';
import { readClaudeTelemetry } from './claude.mjs';

const AGY_BIN = process.platform === 'win32' ? 'agy.exe' : 'agy';
const AGY_SOFT_TTL_MS = 25_000;
const AGY_SWR_TTL_MS = 120_000;

let agyCache = null;
let agyInFlight = null;

export function clearAgyUsageCache() {
  agyCache = null;
  agyInFlight = null;
}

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

function runAgyUsageLive() {
  if (agyInFlight) return agyInFlight;
  agyInFlight = new Promise((resolve) => {
    execFile(AGY_BIN, ['usage', '--json'], { timeout: 10_000, windowsHide: true, maxBuffer: 512 * 1024, cwd: os.tmpdir() }, (err, stdout) => {
      if (err || !stdout) {
        resolve({ live: false, rawJson: null, poolsPatch: null, note: 'agy CLI unavailable; using cached state' });
        return;
      }
      try {
        const rawJson = stdout.trim();
        const poolsPatch = parseAgyUsageJson(rawJson);
        const live = Object.keys(poolsPatch).length > 0;
        const res = { live, rawJson, poolsPatch, note: live ? 'Live agy usage --json' : 'No groups in agy output' };
        if (live) agyCache = { at: Date.now(), res };
        resolve(res);
      } catch {
        resolve({ live: false, rawJson: null, poolsPatch: null, note: 'Could not parse agy output' });
      }
    });
  }).finally(() => {
    agyInFlight = null;
  });
  return agyInFlight;
}

export function tryFetchLiveAgyPools({ force = false, staleWhileRevalidate = true } = {}) {
  if (process.env.POOLDECK_DISABLE_LIVE_AGY === '1') {
    return Promise.resolve({ live: false, rawJson: null, poolsPatch: null, note: 'Disabled via POOLDECK_DISABLE_LIVE_AGY=1' });
  }
  const age = agyCache ? Date.now() - agyCache.at : Infinity;
  if (!force && agyCache && age < AGY_SOFT_TTL_MS) {
    return Promise.resolve({ ...agyCache.res, cached: true });
  }
  if (!force && staleWhileRevalidate && agyCache && age < AGY_SWR_TTL_MS) {
    void runAgyUsageLive();
    return Promise.resolve({ ...agyCache.res, cached: true, revalidating: true });
  }
  return runAgyUsageLive();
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
    refreshAgy
      ? tryFetchLiveAgyPools({ force: forceAgy })
      : Promise.resolve({ live: false, rawJson: null, poolsPatch: null, note: 'cached' }),
    skipLocalProviders ? Promise.resolve(null) : readCodexTelemetry({ codexHome }),
    skipLocalProviders ? Promise.resolve(null) : readClaudeTelemetry({ claudeHome }),
    readTelemetryState(),
  ]);

  const poolsPatch = { ...(agyRes.live && agyRes.poolsPatch ? agyRes.poolsPatch : {}) };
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
  return { collectedAt: nowIso, agyStatus: agyRes.live ? 'live_agy_cli' : agyRes.note, agyRawJson: agyRes.rawJson ?? null, codex, claude, poolsPatch, state };
}
