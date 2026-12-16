/**
 * Offline Bounded Meta-Analysis Coach core (`pooldeck-prompt-meta`) for local disk state.
 * Guardrails: 6 KB policy cap, <= +-10% weight step (0.50..1.50), >=20% exploration floor, 10 rollback snapshots.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic, writeJsonFileAtomic } from './atomicJson.mjs';

const MAX_PLAYBOOK_BYTES = 6 * 1024;
const MAX_SNAPSHOTS = 10;
const MIN_EXPLORATION_RATE = 0.2;
const MAX_STEP_DELTA = 0.1;
const VALID_EVENTS = new Set(['impression', 'copied', 'edited', 'launched', 'completed', 'snoozed', 'dismissed']);

export const getPoolDeckHomeDir = () => (process.env.POOLDECK_HOME?.trim() ? path.resolve(process.env.POOLDECK_HOME.trim()) : path.join(os.homedir(), '.pooldeck'));
export const getOutcomeLedgerPath = (baseDir = getPoolDeckHomeDir()) => path.join(baseDir, 'prompt-outcomes.jsonl');
export const getPlaybookOverridesPath = (baseDir = getPoolDeckHomeDir()) => path.join(baseDir, 'playbook-overrides.json');
export const getPolicySnapshotsPath = (baseDir = getPoolDeckHomeDir()) => path.join(baseDir, 'policy-snapshots.json');

const clampWeight = (v) => Math.round(Math.max(0.5, Math.min(1.5, v)) * 100) / 100;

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
      'Prefer cross-lab fresh-perspective reviews when one subsystem has >=3 recent commits.',
      'Only pitch Google Flow video/visual tasks on public-facing web/game projects with abundant Flow credits.',
      'Reserve at least 20% of top cards for exploration (older projects, finishing touches, or creative ideas).',
    ],
  };
}

export function sanitizeOutcomeEvent(raw) {
  if (!raw || typeof raw !== 'object' || !VALID_EVENTS.has(raw.event)) return null;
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
  try {
    const raw = await fs.readFile(getOutcomeLedgerPath(baseDir), 'utf8');
    const events = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = sanitizeOutcomeEvent(JSON.parse(line));
        if (parsed) events.push(parsed);
      } catch { /* partial line */ }
    }
    return events.slice(-limit);
  } catch {
    return [];
  }
}

export async function readPlaybookPolicy(baseDir = getPoolDeckHomeDir()) {
  try {
    const parsed = JSON.parse(await fs.readFile(getPlaybookOverridesPath(baseDir), 'utf8'));
    return { ...createDefaultPlaybookPolicy(), ...parsed, explorationRate: Math.max(MIN_EXPLORATION_RATE, Number(parsed?.explorationRate) || MIN_EXPLORATION_RATE) };
  } catch {
    return createDefaultPlaybookPolicy();
  }
}

export async function readPolicySnapshots(baseDir = getPoolDeckHomeDir()) {
  try {
    const parsed = JSON.parse(await fs.readFile(getPolicySnapshotsPath(baseDir), 'utf8'));
    return Array.isArray(parsed) ? parsed.slice(0, MAX_SNAPSHOTS) : [];
  } catch {
    return [];
  }
}

export async function writePlaybookPolicyBounded(policy, summary = 'Policy update', baseDir = getPoolDeckHomeDir()) {
  const safePolicy = { ...createDefaultPlaybookPolicy(), ...policy, explorationRate: Math.max(MIN_EXPLORATION_RATE, Number(policy?.explorationRate) || MIN_EXPLORATION_RATE), updatedAt: new Date().toISOString() };
  const serialized = JSON.stringify(safePolicy, null, 2);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_PLAYBOOK_BYTES) throw new Error(`Playbook policy exceeds strict ${MAX_PLAYBOOK_BYTES} byte budget.`);

  await fs.mkdir(baseDir, { recursive: true });
  const [prev, snapshots] = await Promise.all([readPlaybookPolicy(baseDir), readPolicySnapshots(baseDir)]);
  const nextSnapshots = [{ version: prev.version, savedAt: new Date().toISOString(), summary: summary.slice(0, 140), policy: prev }, ...snapshots].slice(0, MAX_SNAPSHOTS);
  await Promise.all([writeJsonFileAtomic(getPolicySnapshotsPath(baseDir), nextSnapshots), writeFileAtomic(getPlaybookOverridesPath(baseDir), serialized)]);
  return { policy: safePolicy, snapshots: nextSnapshots };
}

export async function rollbackPlaybookPolicy(targetVersion, baseDir = getPoolDeckHomeDir()) {
  const snapshots = await readPolicySnapshots(baseDir);
  const match = typeof targetVersion === 'number' ? snapshots.find((s) => s.version === targetVersion) : snapshots[0];
  if (!match?.policy) throw new Error('No policy snapshot available to roll back to.');
  const restored = { ...match.policy, updatedAt: new Date().toISOString() };
  await writeJsonFileAtomic(getPlaybookOverridesPath(baseDir), restored);
  return { policy: restored, restoredFromVersion: match.version };
}

export function runMetaCoachAnalysis(events, currentPolicy, nowMs = Date.now()) {
  const list = Array.isArray(events) ? events : [];
  const policy = { ...createDefaultPlaybookPolicy(), ...(currentPolicy || {}) };
  const sevenDaysAgo = nowMs - 7 * 24 * 3600 * 1000;
  const sessionBuckets = new Set();
  const dismissReasonCounts = { too_generic: 0, wrong_agent: 0, already_done: 0, bad_timing: 0, not_relevant: 0 };
  let completedLast7d = 0, copiedCount = 0, completedCount = 0, dismissedCount = 0, expiringPoolMovesCompleted = 0;
  const byArch = new Map();
  const byAgent = new Map();

  for (const evt of list) {
    const ts = Date.parse(evt.at) || nowMs;
    sessionBuckets.add(Math.floor(ts / (30 * 60 * 1000)));
    const aStat = byArch.get(evt.archetype) || { total: 0, copied: 0, completed: 0, dismissed: 0, tooGeneric: 0 };
    const agStat = byAgent.get(evt.targetAgent) || { total: 0, completed: 0, wrongAgent: 0, dismissed: 0 };
    byArch.set(evt.archetype, aStat);
    byAgent.set(evt.targetAgent, agStat);
    aStat.total += 1; agStat.total += 1;

    if (evt.event === 'copied' || evt.event === 'launched') { copiedCount += 1; aStat.copied += 1; }
    else if (evt.event === 'completed') {
      completedCount += 1; aStat.completed += 1; agStat.completed += 1;
      if (ts >= sevenDaysAgo) completedLast7d += 1;
      if (['google-flow', 'openai-codex', 'antigravity-partner'].includes(evt.targetPoolId)) expiringPoolMovesCompleted += 1;
    } else if (evt.event === 'dismissed') {
      dismissedCount += 1; aStat.dismissed += 1; agStat.dismissed += 1;
      if (evt.reason && evt.reason in dismissReasonCounts) dismissReasonCounts[evt.reason] += 1;
      if (evt.reason === 'too_generic') aStat.tooGeneric += 1;
      if (evt.reason === 'wrong_agent') agStat.wrongAgent += 1;
    }
  }

  const sessionsObserved = sessionBuckets.size;
  const proposals = [];
  for (const [arch, st] of byArch.entries()) {
    const actionable = st.completed + st.dismissed;
    if (actionable < 2) continue;
    const curW = typeof policy.archetypeWeights?.[arch] === 'number' ? policy.archetypeWeights[arch] : 1.0;
    const meetsGate = st.total >= 5 && sessionsObserved >= 3;
    if (st.completed / actionable >= 0.65 && curW < 1.45) {
      proposals.push({ id: `patch-arch-up-${arch}`, scope: 'global', scopeLabel: 'Global Playbook', kind: 'archetype_weight', key: arch, fromValue: curW, toValue: clampWeight(curW + MAX_STEP_DELTA), reason: `Strong completion rate (${st.completed}/${actionable}) — boost ${arch} by +10%.`, sampleSize: st.total, meetsSampleGate: meetsGate, confidence: meetsGate ? 'high' : 'early' });
    } else if (st.dismissed / actionable >= 0.65 && curW > 0.55) {
      proposals.push({ id: `patch-arch-down-${arch}`, scope: 'global', scopeLabel: 'Global Playbook', kind: 'archetype_weight', key: arch, fromValue: curW, toValue: clampWeight(curW - MAX_STEP_DELTA), reason: st.tooGeneric >= 2 ? `Dismissed ${st.dismissed}/${actionable} (${st.tooGeneric} too generic) — tighten by -10%.` : `Dismissed ${st.dismissed}/${actionable} — lower ${arch} by -10%.`, sampleSize: st.total, meetsSampleGate: meetsGate, confidence: meetsGate ? 'high' : 'early' });
    }
  }
  for (const [agent, st] of byAgent.entries()) {
    const curW = typeof policy.agentWeights?.[agent] === 'number' ? policy.agentWeights[agent] : 1.0;
    if (st.wrongAgent >= 2 && curW > 0.55) {
      const meetsGate = st.total >= 5 && sessionsObserved >= 3;
      proposals.push({ id: `patch-agent-down-${agent}`, scope: 'global', scopeLabel: 'Agent Routing', kind: 'agent_weight', key: agent, fromValue: curW, toValue: clampWeight(curW - MAX_STEP_DELTA), reason: `Flagged "wrong agent" ${st.wrongAgent} times — shift ${agent} by -10%.`, sampleSize: st.total, meetsSampleGate: meetsGate, confidence: meetsGate ? 'high' : 'early' });
    }
  }

  const copyToDoneRatePct = copiedCount > 0 ? Math.min(100, Math.round((completedCount / copiedCount) * 100)) : 0;
  const headline = completedCount > 0
    ? `${completedLast7d} move(s) completed this week (${copyToDoneRatePct}% copy→done) · ${proposals.length} reviewable patch(es).`
    : list.length > 0 ? `${list.length} interaction(s) logged — mark moves Done or Dismiss to train Meta Coach.` : 'Outcome ledger ready — act on Next Moves cards to start training Meta Coach.';

  return { generatedAt: new Date(nowMs).toISOString(), policyVersion: policy.version, totalEvents: list.length, sessionsObserved, completedLast7d, copiedCount, completedCount, dismissedCount, copyToDoneRatePct, expiringPoolMovesCompleted, dismissReasonCounts, proposals, headline, meetsMinimumEvidence: list.length >= 10 && sessionsObserved >= 3 };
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
  const stepBound = (prev, target) => clampWeight(prev + Math.max(-MAX_STEP_DELTA, Math.min(MAX_STEP_DELTA, target - prev)));
  if (proposal.kind === 'archetype_weight' && typeof proposal.toValue === 'number') next.archetypeWeights[proposal.key] = stepBound(next.archetypeWeights[proposal.key] ?? 1.0, proposal.toValue);
  else if (proposal.kind === 'agent_weight' && typeof proposal.toValue === 'number') next.agentWeights[proposal.key] = stepBound(next.agentWeights[proposal.key] ?? 1.0, proposal.toValue);
  else if (proposal.kind === 'meta_rule' && proposal.ruleText && !next.activeMetaRules.includes(proposal.ruleText)) {
    next.activeMetaRules = [...next.activeMetaRules.slice(-7), proposal.ruleText.slice(0, 220)];
  }
  return next;
}
