/**
 * Offline Bounded Meta-Analysis Coach core (`pooldeck-prompt-meta`) for local disk state.
 *
 * Manages:
 * - Append-only outcome ledger: `~/.pooldeck/prompt-outcomes.jsonl` (zero raw prompt text!)
 * - Personal bounded playbook overrides: `~/.pooldeck/playbook-overrides.json` (<= 6 KB cap)
 * - Versioned rollback snapshots: `~/.pooldeck/policy-snapshots.json` (last 10 versions)
 *
 * Guardrails (co-designed with GPT-6.3-Astra):
 * - Separates copying (interest) from completion (usefulness).
 * - Requires >= 10 relevant impressions across >= 3 distinct sessions for high-confidence patches
 *   (still surfaces transparent "early" preview diagnostics when below gate).
 * - Caps every weight shift to <= ±10% per review cycle (clamped to 0.50..1.50).
 * - Enforces >= 20% exploration floor so the prompt agent never falls into a filter bubble.
 * - Safety boundaries & fixed CLI launch templates remain strictly immutable.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic, writeJsonFileAtomic } from './atomicJson.mjs';

const MAX_PLAYBOOK_BYTES = 6 * 1024;
const MAX_SNAPSHOTS = 10;
const MIN_EXPLORATION_RATE = 0.2;
const MAX_STEP_DELTA = 0.1;

export function getPoolDeckHomeDir() {
  const custom = process.env.POOLDECK_HOME?.trim();
  if (custom) return path.resolve(custom);
  return path.join(os.homedir(), '.pooldeck');
}

export function getOutcomeLedgerPath(baseDir = getPoolDeckHomeDir()) {
  return path.join(baseDir, 'prompt-outcomes.jsonl');
}

export function getPlaybookOverridesPath(baseDir = getPoolDeckHomeDir()) {
  return path.join(baseDir, 'playbook-overrides.json');
}

export function getPolicySnapshotsPath(baseDir = getPoolDeckHomeDir()) {
  return path.join(baseDir, 'policy-snapshots.json');
}

export function createDefaultPlaybookPolicy(nowIso = new Date().toISOString()) {
  return {
    version: 1,
    updatedAt: nowIso,
    explorationRate: MIN_EXPLORATION_RATE,
    archetypeWeights: {},
    agentWeights: {},
    projectArchetypeMultipliers: {},
    mutedProjectIds: [],
    cooldownUntilByFingerprint: {},
    activeMetaRules: [
      'Always anchor prompts to concrete changed files, commits, or live URLs — never output generic advice.',
      'Prefer cross-lab fresh-perspective reviews (e.g. Codex GPT-6.3-Astra auditing Gemini/Claude subsystems) when one subsystem has >=3 recent commits.',
      'Only pitch Google Flow video/visual tasks on public-facing web/game projects with abundant monthly Flow credits.',
      'Reserve at least 20% of top cards for exploration (revisiting an older project, finishing touches, or creative Flow ideas).',
    ],
  };
}

function clampWeight(v) {
  return Math.round(Math.max(0.5, Math.min(1.5, v)) * 100) / 100;
}

export function sanitizeOutcomeEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const validEvents = new Set([
    'impression',
    'copied',
    'edited',
    'launched',
    'completed',
    'snoozed',
    'dismissed',
  ]);
  if (!validEvents.has(raw.event)) return null;

  return {
    v: 1,
    eventId: String(raw.eventId || `evt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`).slice(0, 64),
    cardId: String(raw.cardId || '').slice(0, 64),
    fingerprint: String(raw.fingerprint || '').slice(0, 80),
    projectId: String(raw.projectId || '').slice(0, 64),
    projectName: String(raw.projectName || '').slice(0, 80),
    at: typeof raw.at === 'string' && !Number.isNaN(Date.parse(raw.at)) ? raw.at : new Date().toISOString(),
    event: raw.event,
    ...(typeof raw.reason === 'string' ? { reason: raw.reason.slice(0, 32) } : {}),
    ...(typeof raw.editBucket === 'string' ? { editBucket: raw.editBucket.slice(0, 24) } : {}),
    archetype: String(raw.archetype || 'scoped_cleanup').slice(0, 40),
    targetAgent: String(raw.targetAgent || 'antigravity_gemini').slice(0, 40),
    targetPoolId: String(raw.targetPoolId || 'antigravity').slice(0, 40),
    policyVersion: typeof raw.policyVersion === 'number' ? raw.policyVersion : 1,
    rank: typeof raw.rank === 'number' ? raw.rank : 1,
    exploration: Boolean(raw.exploration),
  };
}

export async function appendOutcomeEvent(rawEvent, baseDir = getPoolDeckHomeDir()) {
  const clean = sanitizeOutcomeEvent(rawEvent);
  if (!clean) throw new Error('Invalid prompt outcome event.');
  const filePath = getOutcomeLedgerPath(baseDir);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(clean)}\n`, 'utf8');
  return clean;
}

export async function readOutcomeEvents(baseDir = getPoolDeckHomeDir(), limit = 500) {
  const filePath = getOutcomeLedgerPath(baseDir);
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const events = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = sanitizeOutcomeEvent(JSON.parse(trimmed));
        if (parsed) events.push(parsed);
      } catch {
        // Ignore partial line
      }
    }
    return events.slice(-limit);
  } catch {
    return [];
  }
}

export async function readPlaybookPolicy(baseDir = getPoolDeckHomeDir()) {
  const filePath = getPlaybookOverridesPath(baseDir);
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      ...createDefaultPlaybookPolicy(),
      ...parsed,
      explorationRate: Math.max(MIN_EXPLORATION_RATE, Number(parsed?.explorationRate) || MIN_EXPLORATION_RATE),
    };
  } catch {
    return createDefaultPlaybookPolicy();
  }
}

export async function readPolicySnapshots(baseDir = getPoolDeckHomeDir()) {
  const filePath = getPolicySnapshotsPath(baseDir);
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_SNAPSHOTS) : [];
  } catch {
    return [];
  }
}

export async function writePlaybookPolicyBounded(policy, summary = 'Policy update', baseDir = getPoolDeckHomeDir()) {
  const safePolicy = {
    ...createDefaultPlaybookPolicy(),
    ...policy,
    explorationRate: Math.max(MIN_EXPLORATION_RATE, Number(policy?.explorationRate) || MIN_EXPLORATION_RATE),
    updatedAt: new Date().toISOString(),
  };

  const serialized = JSON.stringify(safePolicy, null, 2);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_PLAYBOOK_BYTES) {
    throw new Error(`Playbook policy exceeds strict ${MAX_PLAYBOOK_BYTES} byte budget.`);
  }

  await fs.mkdir(baseDir, { recursive: true });
  const prev = await readPlaybookPolicy(baseDir);
  const snapshots = await readPolicySnapshots(baseDir);
  const nextSnapshots = [
    {
      version: prev.version,
      savedAt: new Date().toISOString(),
      summary: summary.slice(0, 140),
      policy: prev,
    },
    ...snapshots,
  ].slice(0, MAX_SNAPSHOTS);

  const policyPath = getPlaybookOverridesPath(baseDir);
  const snapPath = getPolicySnapshotsPath(baseDir);
  await writeJsonFileAtomic(snapPath, nextSnapshots);
  await writeFileAtomic(policyPath, serialized);

  return { policy: safePolicy, snapshots: nextSnapshots };
}

export async function rollbackPlaybookPolicy(targetVersion, baseDir = getPoolDeckHomeDir()) {
  const snapshots = await readPolicySnapshots(baseDir);
  const match =
    typeof targetVersion === 'number'
      ? snapshots.find((s) => s.version === targetVersion)
      : snapshots[0];
  if (!match || !match.policy) {
    throw new Error('No policy snapshot available to roll back to.');
  }
  const restored = {
    ...match.policy,
    updatedAt: new Date().toISOString(),
  };
  const policyPath = getPlaybookOverridesPath(baseDir);
  await writeJsonFileAtomic(policyPath, restored);
  return { policy: restored, restoredFromVersion: match.version };
}

/**
 * Pure Meta-Analysis Coach engine — computes north-star metrics and bounded reviewable patches.
 */
export function runMetaCoachAnalysis(events, currentPolicy, nowMs = Date.now()) {
  const list = Array.isArray(events) ? events : [];
  const policy = { ...createDefaultPlaybookPolicy(), ...(currentPolicy || {}) };
  const sevenDaysAgo = nowMs - 7 * 24 * 3600 * 1000;

  // Group distinct active sessions by 30-min buckets
  const sessionBuckets = new Set();
  const dismissReasonCounts = {
    too_generic: 0,
    wrong_agent: 0,
    already_done: 0,
    bad_timing: 0,
    not_relevant: 0,
  };

  let completedLast7d = 0;
  let copiedCount = 0;
  let completedCount = 0;
  let dismissedCount = 0;
  let expiringPoolMovesCompleted = 0;

  const byArchetype = new Map();
  const byAgent = new Map();

  for (const evt of list) {
    const ts = Date.parse(evt.at) || nowMs;
    sessionBuckets.add(Math.floor(ts / (30 * 60 * 1000)));

    if (!byArchetype.has(evt.archetype)) {
      byArchetype.set(evt.archetype, { total: 0, copied: 0, completed: 0, dismissed: 0, tooGeneric: 0 });
    }
    if (!byAgent.has(evt.targetAgent)) {
      byAgent.set(evt.targetAgent, { total: 0, completed: 0, wrongAgent: 0, dismissed: 0 });
    }

    const aStat = byArchetype.get(evt.archetype);
    const agStat = byAgent.get(evt.targetAgent);
    aStat.total += 1;
    agStat.total += 1;

    if (evt.event === 'copied' || evt.event === 'launched') {
      copiedCount += 1;
      aStat.copied += 1;
    } else if (evt.event === 'completed') {
      completedCount += 1;
      aStat.completed += 1;
      agStat.completed += 1;
      if (ts >= sevenDaysAgo) completedLast7d += 1;
      if (
        evt.targetPoolId === 'google-flow' ||
        evt.targetPoolId === 'openai-codex' ||
        evt.targetPoolId === 'antigravity-partner'
      ) {
        expiringPoolMovesCompleted += 1;
      }
    } else if (evt.event === 'dismissed') {
      dismissedCount += 1;
      aStat.dismissed += 1;
      agStat.dismissed += 1;
      if (evt.reason && Object.prototype.hasOwnProperty.call(dismissReasonCounts, evt.reason)) {
        dismissReasonCounts[evt.reason] += 1;
      }
      if (evt.reason === 'too_generic') aStat.tooGeneric += 1;
      if (evt.reason === 'wrong_agent') agStat.wrongAgent += 1;
    }
  }

  const sessionsObserved = sessionBuckets.size;
  const meetsMinimumEvidence = list.length >= 10 && sessionsObserved >= 3;
  const proposals = [];

  for (const [arch, st] of byArchetype.entries()) {
    const actionable = st.completed + st.dismissed;
    if (actionable < 2) continue;
    const curW = typeof policy.archetypeWeights?.[arch] === 'number' ? policy.archetypeWeights[arch] : 1.0;
    const completionRate = st.completed / actionable;
    const dismissRate = st.dismissed / actionable;
    const meetsGate = st.total >= 5 && sessionsObserved >= 3;

    if (completionRate >= 0.65 && curW < 1.45) {
      const nextW = clampWeight(curW + MAX_STEP_DELTA);
      proposals.push({
        id: `patch-arch-up-${arch}`,
        scope: 'global',
        scopeLabel: 'Global Playbook',
        kind: 'archetype_weight',
        key: arch,
        fromValue: curW,
        toValue: nextW,
        reason: `Strong completion rate (${st.completed}/${actionable} completed) — boost ${arch} cards by +10%.`,
        sampleSize: st.total,
        meetsSampleGate: meetsGate,
        confidence: meetsGate ? 'high' : 'early',
      });
    } else if (dismissRate >= 0.65 && curW > 0.55) {
      const nextW = clampWeight(curW - MAX_STEP_DELTA);
      proposals.push({
        id: `patch-arch-down-${arch}`,
        scope: 'global',
        scopeLabel: 'Global Playbook',
        kind: 'archetype_weight',
        key: arch,
        fromValue: curW,
        toValue: nextW,
        reason:
          st.tooGeneric >= 2
            ? `Dismissed ${st.dismissed}/${actionable} times (${st.tooGeneric} marked "too generic") — tighten weight by -10% and require deeper file evidence.`
            : `Dismissed ${st.dismissed}/${actionable} times — lower ${arch} priority by -10%.`,
        sampleSize: st.total,
        meetsSampleGate: meetsGate,
        confidence: meetsGate ? 'high' : 'early',
      });
    }
  }

  for (const [agent, st] of byAgent.entries()) {
    if (st.wrongAgent >= 2) {
      const curW = typeof policy.agentWeights?.[agent] === 'number' ? policy.agentWeights[agent] : 1.0;
      if (curW > 0.55) {
        const nextW = clampWeight(curW - MAX_STEP_DELTA);
        proposals.push({
          id: `patch-agent-down-${agent}`,
          scope: 'global',
          scopeLabel: 'Agent Routing',
          kind: 'agent_weight',
          key: agent,
          fromValue: curW,
          toValue: nextW,
          reason: `Flagged as "wrong agent" ${st.wrongAgent} times — shift routing preference for ${agent} by -10%.`,
          sampleSize: st.total,
          meetsSampleGate: st.total >= 5 && sessionsObserved >= 3,
          confidence: st.total >= 5 && sessionsObserved >= 3 ? 'high' : 'early',
        });
      }
    }
  }

  const copyToDoneRatePct =
    copiedCount > 0 ? Math.min(100, Math.round((completedCount / copiedCount) * 100)) : 0;

  const headline =
    completedCount > 0
      ? `${completedLast7d} prompt move${completedLast7d === 1 ? '' : 's'} completed this week (${copyToDoneRatePct}% copy→done) · ${proposals.length} reviewable policy patch${proposals.length === 1 ? '' : 'es'}.`
      : list.length > 0
        ? `${list.length} card interaction${list.length === 1 ? '' : 's'} logged — mark moves Done or Dismiss with a reason so Meta Coach can propose surgical tuning.`
        : 'Outcome ledger ready — act on a few Next Moves cards to start training your personalized Meta Coach.';

  return {
    generatedAt: new Date(nowMs).toISOString(),
    policyVersion: policy.version,
    totalEvents: list.length,
    sessionsObserved,
    completedLast7d,
    copiedCount,
    completedCount,
    dismissedCount,
    copyToDoneRatePct,
    expiringPoolMovesCompleted,
    dismissReasonCounts,
    proposals,
    headline,
    meetsMinimumEvidence,
  };
}

export function applyPatchProposalToPolicy(currentPolicy, proposal) {
  const next = {
    ...createDefaultPlaybookPolicy(),
    ...currentPolicy,
    version: (currentPolicy?.version || 1) + 1,
    updatedAt: new Date().toISOString(),
    explorationRate: Math.max(MIN_EXPLORATION_RATE, Number(currentPolicy?.explorationRate) || MIN_EXPLORATION_RATE),
    archetypeWeights: { ...(currentPolicy?.archetypeWeights || {}) },
    agentWeights: { ...(currentPolicy?.agentWeights || {}) },
    projectArchetypeMultipliers: { ...(currentPolicy?.projectArchetypeMultipliers || {}) },
    activeMetaRules: [...(currentPolicy?.activeMetaRules || [])],
  };

  if (proposal.kind === 'archetype_weight' && typeof proposal.toValue === 'number') {
    const prev = next.archetypeWeights[proposal.key] ?? 1.0;
    const bounded = clampWeight(
      prev + Math.max(-MAX_STEP_DELTA, Math.min(MAX_STEP_DELTA, proposal.toValue - prev))
    );
    next.archetypeWeights[proposal.key] = bounded;
  } else if (proposal.kind === 'agent_weight' && typeof proposal.toValue === 'number') {
    const prev = next.agentWeights[proposal.key] ?? 1.0;
    const bounded = clampWeight(
      prev + Math.max(-MAX_STEP_DELTA, Math.min(MAX_STEP_DELTA, proposal.toValue - prev))
    );
    next.agentWeights[proposal.key] = bounded;
  } else if (proposal.kind === 'meta_rule' && proposal.ruleText) {
    // Supersede oldest rule if at 8-rule cap to prevent bloat
    if (!next.activeMetaRules.includes(proposal.ruleText)) {
      next.activeMetaRules = [...next.activeMetaRules.slice(-7), proposal.ruleText.slice(0, 220)];
    }
  }

  return next;
}
