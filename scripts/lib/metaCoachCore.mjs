/**
 * Offline Bounded Meta-Analysis Coach core (`pooldeck-prompt-meta`) for local disk state.
 * Guardrails: 6 KB policy cap, <= +-10% weight step (0.50..1.50), >=20% exploration floor, 10 rollback snapshots.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readTailUtf8 } from '../providers/fileTailCache.mjs';
import { readJsonForUpdate, readJsonOrNull, withFileLock, writeFileAtomicUnlocked, writeJsonFileAtomic } from './atomicJson.mjs';

const MAX_PLAYBOOK_BYTES = 6 * 1024;
const MAX_SNAPSHOTS = 10;
const MIN_EXPLORATION_RATE = 0.2;
const MAX_STEP_DELTA = 0.1;
/** Holds more than the 500 events a review looks at, so an ever-growing ledger never slows one down. */
const LEDGER_TAIL_BYTES = 512 * 1024;
const VALID_EVENTS = new Set(['impression', 'copied', 'edited', 'launched', 'completed', 'snoozed', 'dismissed']);
const WEIGHT_FIELD_BY_KIND = { archetype_weight: 'archetypeWeights', agent_weight: 'agentWeights' };
const WEIGHT_KEY_RE = /^[a-z][a-z0-9_-]{0,39}$/i;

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
    // Installed playbooks may still use the old name, which no card in the app has.
    archetype: raw.archetype === 'ux_finishing_touches' ? 'finishing_touches' : String(raw.archetype || 'scoped_cleanup').slice(0, 40),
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
  const size = await fs.stat(filePath).then((st) => st.size, () => 0);
  const events = [];
  const tail = (await readTailUtf8(filePath, size, LEDGER_TAIL_BYTES)) ?? '';
  for (const line of tail.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = sanitizeOutcomeEvent(JSON.parse(line));
      if (parsed) events.push(parsed);
    } catch { /* partial line */ }
  }
  return events.slice(-limit);
}

const hydratePolicy = (stored) => ({
  ...createDefaultPlaybookPolicy(),
  ...stored,
  explorationRate: Math.max(MIN_EXPLORATION_RATE, Number(stored?.explorationRate) || MIN_EXPLORATION_RATE),
});

export async function readPlaybookPolicy(baseDir = getPoolDeckHomeDir()) {
  return hydratePolicy(await readJsonOrNull(getPlaybookOverridesPath(baseDir)));
}

export async function readPolicySnapshots(baseDir = getPoolDeckHomeDir()) {
  const stored = await readJsonOrNull(getPolicySnapshotsPath(baseDir));
  return Array.isArray(stored) ? stored.slice(0, MAX_SNAPSHOTS) : [];
}

/** Applies one reviewed proposal and keeps the policy it replaces as the newest rollback snapshot. */
export function applyPatchProposal(proposal, baseDir = getPoolDeckHomeDir()) {
  const policyPath = getPlaybookOverridesPath(baseDir);
  return withFileLock(policyPath, async () => {
    const previous = hydratePolicy(await readJsonForUpdate(policyPath));
    const policy = applyPatchProposalToPolicy(previous, proposal);
    const serialized = JSON.stringify(policy, null, 2);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_PLAYBOOK_BYTES) throw new Error(`Playbook policy exceeds strict ${MAX_PLAYBOOK_BYTES} byte budget.`);

    const summary = String(proposal.reason || 'Applied Meta Coach patch').slice(0, 140);
    const snapshots = [{ version: previous.version, savedAt: policy.updatedAt, summary, policy: previous }, ...(await readPolicySnapshots(baseDir))].slice(0, MAX_SNAPSHOTS);
    await writeJsonFileAtomic(getPolicySnapshotsPath(baseDir), snapshots);
    await writeFileAtomicUnlocked(policyPath, serialized);
    return { policy, snapshots };
  });
}

/** Restores a snapshot and uses it up, as the web app does, so that repeated rollbacks keep stepping back. */
export function rollbackPlaybookPolicy(targetVersion, baseDir = getPoolDeckHomeDir()) {
  const policyPath = getPlaybookOverridesPath(baseDir);
  return withFileLock(policyPath, async () => {
    const snapshots = await readPolicySnapshots(baseDir);
    const match = typeof targetVersion === 'number' ? snapshots.find((s) => s?.version === targetVersion) : snapshots[0];
    if (!match?.policy) throw new Error('No policy snapshot available to roll back to.');
    const restored = { ...match.policy, updatedAt: new Date().toISOString() };
    await writeFileAtomicUnlocked(policyPath, JSON.stringify(restored, null, 2));
    await writeJsonFileAtomic(getPolicySnapshotsPath(baseDir), snapshots.filter((s) => s !== match));
    return { policy: restored, restoredFromVersion: match.version };
  });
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
      if (['google-flow', 'openai-codex', 'antigravity-partner', 'xai-grok'].includes(evt.targetPoolId)) expiringPoolMovesCompleted += 1;
    } else if (evt.event === 'dismissed') {
      dismissedCount += 1; aStat.dismissed += 1; agStat.dismissed += 1;
      if (Object.hasOwn(dismissReasonCounts, evt.reason ?? '')) dismissReasonCounts[evt.reason] += 1;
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

function applyPatchProposalToPolicy(policy, proposal) {
  const next = { ...policy, version: (policy.version || 1) + 1, updatedAt: new Date().toISOString() };
  const weightField = Object.hasOwn(WEIGHT_FIELD_BY_KIND, proposal.kind) ? WEIGHT_FIELD_BY_KIND[proposal.kind] : null;
  if (weightField && typeof proposal.key === 'string' && WEIGHT_KEY_RE.test(proposal.key) && Number.isFinite(proposal.toValue)) {
    const weights = policy[weightField] ?? {};
    const prev = Object.hasOwn(weights, proposal.key) ? weights[proposal.key] : 1;
    const step = Math.max(-MAX_STEP_DELTA, Math.min(MAX_STEP_DELTA, proposal.toValue - prev));
    return { ...next, [weightField]: { ...weights, [proposal.key]: clampWeight(prev + step) } };
  }
  if (proposal.kind === 'meta_rule' && typeof proposal.ruleText === 'string' && proposal.ruleText.trim()) {
    const rule = proposal.ruleText.slice(0, 220);
    const rules = policy.activeMetaRules ?? [];
    return rules.includes(rule) ? next : { ...next, activeMetaRules: [...rules.slice(-7), rule] };
  }
  throw new Error('Invalid Meta Coach patch proposal.');
}
