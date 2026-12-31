// Canonical Living Workflows & Tool Radar defaults shared by Web, MCP/Bridge, and Home Service.
const WF_SEEDS = [
  [
    'wf-cross-lab-ship', 'Cross-Lab Feature Ship & Verification', 2, 'council_designed',
    'Ship features fast without single-model blind spots or weekly quota walls by inverting roles when any pool drops below 30% weekly.',
    'Multi-file features, refactors, or milestones touching state, billing, or UX.',
    ['web', 'app', 'worker', 'cli'],
    [
      ['step-plan-build', '1. Plan & Implement (Quota-Adaptive)', 'antigravity_gemini', 'Gemini 4 Neon / Hydrogen', 'codex_astra', 'Explore repo, lock a 1-page plan with acceptance tests, and implement using whichever lab has the most weekly headroom.', 'Working diff + passing build'],
      ['step-adversarial-audit', '2. Fresh-Perspective Audit & Tests', 'codex_astra', 'GPT-6.3-Astra (High)', 'claude_code', 'Review changed subsystem from a separate lab for race conditions, edge cases, and regression tests.', 'Edge-case tests + bug list'],
      ['step-ux-cohesion', '3. Product Taste & Simplification', 'claude_code', 'Claude Opus 5.5 (3P -> Pro)', 'antigravity_claude', 'Tighten copy, UX edge states, accessibility, and architectural simplicity before release.', 'Polished commit + release notes'],
    ],
    ['Whenever any pool drops <30% weekly with >2d until reset, flip it to planner/reviewer and route heavy coding to the most-open weekly pool.'],
    ['Council consensus: dynamic <30% weekly quota-inversion rule & Claude Pro failover.', 'Initial cross-lab ship workflow.'],
  ],
  [
    'wf-stale-revival', 'Stale Project Revival & Decision Unblock', 1, 'core',
    'Pick up a paused project in <10 minutes by locking open decisions before editing code.',
    'Repos quiet for 10+ days or with unmerged WIP branches and uncommitted edits.',
    ['all'],
    [
      ['step-brief-decisions', '1. Lock Open Decisions', 'gemini_app', 'Gemini 4 Neon (1M Context)', 'notebooklm', 'Review Where-Left-Off brief, unresolved TODOs, and pick 1 clear next milestone.', '1-paragraph decision brief'],
      ['step-branch-rescue', '2. Resuscitate WIP & Lock Tests', 'codex_astra', 'GPT-6.3-Astra', 'claude_code', 'Audit stale WIP branch or dirty tree, discard dead code, and add a safety net test.', 'Clean mergeable branch'],
    ],
    ['Eliminates cold-start thrashing by forcing 1 concrete decision before editing.'],
    ['Initial revival workflow.'],
  ],
  [
    'wf-flow-launch-media', 'Zero-Waste Multi-Repo Flow Showcase Batch', 2, 'council_designed',
    'Batch 3-4 public repos per monthly sprint to turn expiring Flow credits into launch reels at 0% AGY weekly burn.',
    'Monthly Flow credits >50% unused or during coding-quota cooldowns.',
    ['web', 'game', 'public'],
    [
      ['step-storyboard', '1. Capture Footage & Storyboard', 'gemini_app', 'Gemini 4 Neon (Web App)', 'claude_code', 'Capture clean live screenshots across 3-4 flagship public repos and draft a unified 20-35s shot list.', 'UI captures + shot lists'],
      ['step-flow-render', '2. Veo 3.1 + Nano Banana 3 + Omni Flash', 'google_flow', 'Google Flow / Omni 1.2 Flash', 'gemini_app', 'Turn captured frames into 1080p motion cuts, hero thumbnails, and clean audio reels on monthly Flow credits.', '1080p launch reels + PNGs'],
      ['step-ship-docs', '3. Embed in READMEs (Zero AGY Burn)', 'codex_astra', 'Codex GPT-6.3-Astra', 'claude_code', 'Wire finished clips and thumbnails into READMEs, Releases, and portfolio without touching AGY weekly quota.', 'Updated READMEs & portfolio'],
    ],
    ['Batch 3-4 public repos per monthly Flow sprint and route Step 3 embedding to Codex/Claude to protect AGY weekly quota.'],
    ['Upgraded to 4-repo batch and moved Step 3 off Gemini CLI.', 'Initial Flow creative pipeline.'],
  ],
  [
    'wf-high-stakes-audit', 'High-Stakes Security, Auth & Migration Council', 1, 'core',
    'Pressure-test hard-to-undo changes (auth, billing, migrations, privacy) across multiple labs.',
    'Before merging OAuth, payment flows, local scanners, or public schema changes.',
    ['security', 'backend', 'web'],
    [
      ['step-threat-codex', '1. Systems & Security Invariants', 'codex_astra', 'GPT-6.3-Astra (High)', 'antigravity_claude', 'Inspect path canonicalization, input validation, shell safety, and rollback paths.', 'Vulnerability checklist'],
      ['step-arch-claude', '2. Failure Modes & User Trust', 'claude_code', 'Claude Opus 5.5 (High)', 'antigravity_claude', 'Challenge silent assumptions, error states, and privacy guarantees.', 'Hardening recommendations'],
      ['step-fix-verify', '3. Patch & Automated Regression Suite', 'antigravity_gemini', 'Gemini 4 Neon High', 'gemini_cli', 'Implement agreed fixes and lock every security invariant behind automated tests.', 'Verified patch + tests'],
    ],
    ['Cross-lab scrutiny catches subtle migration & sandbox assumptions single-model reviews miss.'],
    ['Initial high-stakes council workflow.'],
  ],
];

const RADAR_SEEDS = [
  ['radar-gemini-4-neon', 'Gemini 4 Neon High (Antigravity + API)', 'google', 'model', 'adopted', 'Frontier long-horizon reasoning & full-repo orchestration inside Google AI plans.', 'Primary orchestrator for planning, UI verification, and multimodal synthesis.', 'Gemini 3.1 Pro', 'built_in', 'https://ai.google.dev/'],
  ['radar-gpt-63-astra', 'GPT-6.3-Astra (OpenAI Codex CLI)', 'openai', 'cli_agent', 'adopted', 'High-effort systems architecture, adversarial review, and deterministic test generation.', 'Independent second-lab auditor for Gemini/Claude subsystems.', 'GPT-5.4 / Codex 5', 'built_in', 'https://openai.com/codex/'],
  ['radar-claude-opus-55', 'Claude Opus 5.5 (AGY 3P -> Claude Pro)', 'anthropic', 'model', 'adopted', 'Deep architectural synthesis, product/UX taste, and complex state-machine design.', 'Spend via Google Antigravity 3P first before standalone Claude Pro.', 'Claude Opus 4.6', 'built_in', 'https://claude.ai/'],
  ['radar-grok-build', 'Grok Build (xai-org/grok-build + Grok 4.7)', 'xai', 'cli_agent', 'watching', 'Open-source Rust terminal coding agent with ACP stdio support and shared weekly Grok Ultra pool.', 'Wire pooldeck-mcp in ~/.grok/config.toml to balance weekly xAI headroom alongside Google, Codex & Claude.', null, 'built_in', 'https://github.com/xai-org/grok-build'],
  ['radar-flow-veo-31', 'Google Flow Veo 3.1 + Nano Banana 3', 'google', 'creative', 'adopted', 'Frames-to-video 1080p clips and consistent product/game art on monthly Flow credits.', 'Auto-slot into public launch workflows when Flow headroom >50%.', null, 'built_in', 'https://flow.google.com/'],
  ['radar-gemini-batch-api', 'Gemini Batch API (50%-Off Async)', 'google', 'workflow_pattern', 'testing', 'Async 50%-discounted batch inference funded by AI Studio promo credits at zero AGY burn.', 'Default lane for bulk README updates, Vision QA, and test fixtures.', null, 'meta_council', 'https://ai.google.dev/gemini-api/docs/batch-api'],
  ['radar-gemini-omni-flash', 'Gemini Omni 1.2 Flash (Video Editing)', 'google', 'creative', 'testing', 'Generative video editing with video-referenced edits, transitions, and audio regen.', 'Pair with Flow Veo 3.1 for crisp 20-30s launch reels.', null, 'meta_council', 'https://ai.google.dev/gemini-api/docs'],
  ['radar-claude-worktree-subagents', 'Claude Code Worktree Subagents', 'anthropic', 'workflow_pattern', 'testing', 'Parallel subagents in isolated git worktrees so multi-repo sweeps never collide.', 'Ideal for parallel refactors without stepping on uncommitted work.', null, 'meta_council', 'https://docs.claude.com/en/docs/claude-code/sub-agents'],
  ['radar-genie-4-live', 'Genie 4 Interactive World + Gemini 3.8 Live', 'google', 'creative', 'watching', 'Real-time interactive 24fps world simulation and bidirectional voice/video streaming.', 'Evaluate for interactive game prototyping and live walkthroughs.', null, 'built_in', 'https://ai.google.dev/'],
];

export function createDefaultLivingWorkflowsShared(nowIso = new Date().toISOString()) {
  return WF_SEEDS.map(([id, title, version, origin, goal, whenToUse, targetProjectTypes, steps, learnedNotes, logSummaries]) => ({
    id,
    title,
    version,
    updatedAt: nowIso,
    origin,
    goal,
    whenToUse,
    targetProjectTypes: [...targetProjectTypes],
    steps: steps.map(([sid, phase, preferredAgent, preferredModel, fallbackAgent, action, expectedOutput]) => ({
      id: sid, phase, preferredAgent, preferredModel, fallbackAgent, action, expectedOutput,
    })),
    learnedNotes: [...learnedNotes],
    changelog: logSummaries.map((summary, i) => ({ version: Math.max(1, version - i), at: nowIso, summary })),
  }));
}

export function createDefaultToolRadarShared(nowIso = new Date().toISOString()) {
  return RADAR_SEEDS.map(([id, name, provider, category, status, summary, suggestedWorkflowImpact, replacesOrUpgrades, discoveredBy, sourceUrl]) => ({
    id, name, provider, category, status, summary, suggestedWorkflowImpact,
    ...(replacesOrUpgrades ? { replacesOrUpgrades } : {}),
    discoveredAt: nowIso,
    discoveredBy,
    sourceUrl,
  }));
}
