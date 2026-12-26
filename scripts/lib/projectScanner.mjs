/**
 * Read-only local git repository signal scanner with TTL + in-flight cache & bounded concurrent git probes.
 * Security: strict allowlist (`~/.pooldeck/projects-config.json`), `realpath` confinement,
 * sensitive-filename exclusion, and opaque `prj_<sha256_8>` IDs (zero raw paths or secrets).
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import { readJsonOrNull } from './atomicJson.mjs';

const DAY_MS = 24 * 3600 * 1000;
const SCAN_TTL_MS = 30_000;
const MAX_REPOS = 16;
export const MAX_CONCURRENT_REPOS = 4;
const SENSITIVE_NAME_RE = /(^\.env($|\.)|secret|credential|id_rsa|\.pem$|\.key$|token\.json)/i;
const TEST_FILE_RE = /(\.test\.|\.spec\.|__tests__|\/tests?\/)/i;
const SOURCE_FILE_RE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|cs|svelte|vue)$/i;
const UI_FILE_RE = /(\.(tsx|jsx|css|scss|svelte|vue|html)$|components\/|pages\/|scenes\/|app\/)/i;
const DOC_FILE_RE = /(^readme\.md$|^changelog\.md$|^docs\/)/i;
const VISUAL_ASSET_RE = /(screenshot|preview|demo|video|trailer|og-image|\.(png|jpg|jpeg|webp|mp4|gif)$)/i;
const WEB_OR_GAME_DEP_RE = /^(react|vite|next|astro|svelte|vue|three|phaser|pixi|remotion|tailwindcss|@cloudflare\/workers-types|wrangler|hono)$/i;

let scanCache = null;
let scanInFlight = null;

export function getProjectsConfigPath() {
  const custom = process.env.POOLDECK_PROJECTS_CONFIG?.trim();
  return custom ? path.resolve(custom) : path.join(os.homedir(), '.pooldeck', 'projects-config.json');
}

export const makeOpaqueProjectId = (canonicalRoot) =>
  `prj_${crypto.createHash('sha256').update(canonicalRoot.toLowerCase()).digest('hex').slice(0, 8)}`;

export async function isPathInsideRoot(candidatePath, canonicalRoot) {
  try {
    const rel = path.relative(canonicalRoot, await fs.realpath(candidatePath));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

const formatCommitAge = (dateIso, nowMs) => {
  const ts = Date.parse(dateIso || '');
  if (!Number.isFinite(ts)) return 'recently';
  const min = Math.max(0, Math.round((nowMs - ts) / 60_000));
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  return hr < 48 ? `${hr}h ago` : `${Math.round(hr / 24)}d ago`;
};

const sanitizeRel = (raw) => raw.replace(/\\/g, '/').replace(/^"+|"+$/g, '').slice(0, 140);
const isSensitivePath = (rel) => rel.split('/').some((segment) => SENSITIVE_NAME_RE.test(segment));

/** Raw stdout of a read-only git command, or `null` when it failed (which is not the same as "nothing to report"). */
const runGit = (cwd, args) =>
  new Promise((resolve) => {
    // Without this, a background `git status` may hold index.lock just as the user commits.
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
    childProcess.execFile('git', ['-C', cwd, '-c', 'core.quotepath=off', ...args], { timeout: 4000, windowsHide: true, maxBuffer: 512 * 1024, env }, (err, stdout) => {
      resolve(err ? null : stdout);
    });
  });

/**
 * Parses `git status --porcelain -b -z`.
 * Entry 0 (`## ...`) carries branch state (including 0-commit unborn branches);
 * subsequent entries carry dirty paths (renames/copies emit an extra old-path entry, which is skipped).
 */
function parseStatusOutput(statusOut) {
  if (statusOut === null) return { branch: '', paths: [], clean: false };
  const entries = statusOut.split('\0');
  let startIdx = 0;
  let branch = '';
  if (entries[0]?.startsWith('## ')) {
    const header = entries[0].slice(3);
    startIdx = 1;
    if (!header.startsWith('HEAD (')) {
      const stripped = header.replace(/^(?:No commits yet on |Initial commit on )/, '');
      // Git ref names forbid spaces and `..`, so splitting on `...` (upstream) then ` ` (`[ahead N]`) is exact.
      branch = stripped.split('...')[0].split(' ')[0].trim();
    }
  }
  const paths = [];
  for (let i = startIdx; i < entries.length; i += 1) {
    if (entries[i].length < 4) continue;
    paths.push(sanitizeRel(entries[i].slice(3)));
    if (/[RC]/.test(entries[i].slice(0, 2))) i += 1;
  }
  return { branch, paths, clean: paths.length === 0 };
}

async function readSafeDocHighlights(canonicalRoot) {
  const bullets = [];
  for (const name of ['NEXT.md', 'TODO.md', 'ROADMAP.md', 'README.md']) {
    const full = path.join(canonicalRoot, name);
    if (!(await isPathInsideRoot(full, canonicalRoot))) continue;
    try {
      const st = await fs.stat(full);
      if (!st.isFile() || st.size > 24 * 1024) continue;
      let inNext = name !== 'README.md';
      for (const rawLine of (await fs.readFile(full, 'utf8')).split(/\r?\n/)) {
        const line = rawLine.trim();
        if (/^#{1,3}\s+(next|todo|roadmap|open|decisions?|phase|upcoming)/i.test(line)) { inNext = true; continue; }
        if (/^#{1,3}\s+/.test(line) && name === 'README.md') { inNext = false; continue; }
        if (inNext && /^([-*]|\d+\.)\s+\[?\s?\]?\s*\S/.test(line)) {
          const clean = line.replace(/^([-*]|\d+\.)\s+(\[[ xX]\]\s*)?/, '').replace(/\*\*/g, '').trim().slice(0, 140);
          if (clean.length >= 12 && !SENSITIVE_NAME_RE.test(clean)) {
            bullets.push(`${name}: ${clean}`);
            if (bullets.length >= 3) return bullets;
          }
        }
      }
    } catch { /* ignore */ }
  }
  return bullets;
}

async function readSafePackageMeta(canonicalRoot) {
  const pkgPath = path.join(canonicalRoot, 'package.json');
  if (!(await isPathInsideRoot(pkgPath, canonicalRoot))) return null;
  const pkg = await readJsonOrNull(pkgPath);
  if (!pkg) return null;
  return {
    hasTestScript: Boolean(pkg.scripts?.test || pkg.scripts?.['test:run']),
    isWebOrGame: Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).some((d) => WEB_OR_GAME_DEP_RE.test(d)),
    homepage: typeof pkg.homepage === 'string' && /^https?:\/\//i.test(pkg.homepage) ? pkg.homepage.slice(0, 200) : null,
  };
}

async function countRecentTodos(canonicalRoot, relFiles) {
  const results = await Promise.all(
    relFiles.slice(0, 12).map(async (rel) => {
      const full = path.join(canonicalRoot, rel);
      if (!(await isPathInsideRoot(full, canonicalRoot))) return null;
      try {
        const st = await fs.stat(full);
        if (!st.isFile() || st.size > 48 * 1024) return null;
        const matches = (await fs.readFile(full, 'utf8')).match(/(?:\/\/|#|\/\*|\*|--)\s*\b(TODO|FIXME|HACK|XXX)\b(?::|\s)/g);
        return matches?.length ? { file: rel, count: matches.length } : null;
      } catch {
        return null;
      }
    })
  );
  return results.filter(Boolean);
}

export async function scanSingleLocalRepo(rawRoot, nowMs = Date.now()) {
  let canonicalRoot;
  try {
    canonicalRoot = await fs.realpath(rawRoot);
    if (!(await fs.stat(canonicalRoot)).isDirectory()) return null;
  } catch {
    return null;
  }

  const repoName = path.basename(canonicalRoot);
  const projectId = makeOpaqueProjectId(canonicalRoot);
  const [pkgMeta, docHighlights, logOut, statusOut, branchOut] = await Promise.all([
    readSafePackageMeta(canonicalRoot),
    readSafeDocHighlights(canonicalRoot),
    runGit(canonicalRoot, ['log', '-n', '10', '--date=iso-strict', '--pretty=format:__COMMIT__%H|%cI|%s', '--name-only']),
    runGit(canonicalRoot, ['status', '--porcelain', '-b', '--no-ahead-behind', '-z']),
    runGit(canonicalRoot, ['for-each-ref', '--sort=-committerdate', '--format=%(HEAD)%09%(refname:short)%09%(committerdate:iso-strict)', 'refs/heads']),
  ]);
  const status = parseStatusOutput(statusOut);
  let activeBranchFromRefs = '';
  const localBranches = [];
  for (const line of (branchOut ?? '').split(/\r?\n/)) {
    if (!line) continue;
    const [headMark, bName, bIso] = line.split('\t');
    if (headMark === '*' && bName) activeBranchFromRefs = bName;
    if (!bName || !bIso) continue;
    localBranches.push({ bName, bIso });
  }
  // Prefer `for-each-ref` %(HEAD) (survives corrupt .git/index) and fall back to status header (covers 0-commit unborn branches).
  const activeBranch = activeBranchFromRefs || status.branch;

  const commits = [];
  let cur = null;
  for (const line of (logOut ?? '').split(/\r?\n/)) {
    if (line.startsWith('__COMMIT__')) {
      if (cur) commits.push(cur);
      const [hash, dateIso, ...subj] = line.slice(10).split('|');
      cur = { hash, dateIso, subject: subj.join('|').slice(0, 120), files: [] };
    } else if (cur && line.trim()) {
      const clean = sanitizeRel(line.trim());
      if (!isSensitivePath(clean)) cur.files.push(clean);
    }
  }
  if (cur) commits.push(cur);

  const signals = [];
  const lastCommitAt = commits[0]?.dateIso || null;
  const recentCommits = commits.slice(0, 3).map((c) => ({ subject: c.subject || '(no commit message)', ageLabel: formatCommitAge(c.dateIso, nowMs) }));
  const recentCommitCount7d = commits.filter((c) => Date.parse(c.dateIso) >= nowMs - 7 * DAY_MS).length;
  const recentAllFiles = Array.from(new Set(commits.slice(0, 5).flatMap((c) => c.files)));
  const recentSourceFiles = recentAllFiles.filter((f) => SOURCE_FILE_RE.test(f) && !TEST_FILE_RE.test(f));
  const recentTestFiles = recentAllFiles.filter((f) => TEST_FILE_RE.test(f));
  const recentUiFiles = recentAllFiles.filter((f) => UI_FILE_RE.test(f));
  const recentDocFiles = recentAllFiles.filter((f) => DOC_FILE_RE.test(f));
  const hasVisualAssets = recentAllFiles.some((f) => VISUAL_ASSET_RE.test(f));

  let language = pkgMeta?.isWebOrGame ? 'TypeScript / Web' : null;
  if (!language) {
    if (recentAllFiles.some((f) => /\.tsx?$/i.test(f))) language = 'TypeScript';
    else if (recentAllFiles.some((f) => /\.py$/i.test(f))) language = 'Python';
    else if (recentAllFiles.some((f) => /\.m?js$/i.test(f))) language = 'JavaScript';
    else if (recentAllFiles.some((f) => /\.go$/i.test(f))) language = 'Go';
  }

  if (recentSourceFiles.length >= 2 && recentTestFiles.length === 0) {
    signals.push({ kind: 'code_without_tests', summary: `${recentSourceFiles.length} source files changed across recent commits with 0 test files updated.`, confidence: 'high', files: recentSourceFiles.slice(0, 5), metricValue: recentSourceFiles.length });
  }

  const dirCounts = new Map();
  for (const f of recentSourceFiles) {
    const p = f.split('/');
    const key = p.length >= 2 ? `${p[0]}/${p[1]}` : p[0];
    dirCounts.set(key, (dirCounts.get(key) || 0) + 1);
  }
  const hottest = Array.from(dirCounts.entries()).sort((a, b) => b[1] - a[1])[0];
  const hottestSubsystemName = hottest && hottest[1] >= 3 ? hottest[0] : null;
  if (hottestSubsystemName) {
    signals.push({ kind: 'subsystem_concentration', summary: `Recent work concentrated in ${hottestSubsystemName} (${hottest[1]} files) — high value for a fresh-perspective audit.`, confidence: 'high', files: recentSourceFiles.filter((f) => f.startsWith(hottestSubsystemName)).slice(0, 5), metricValue: hottest[1] });
  }
  if (recentSourceFiles.length >= 3 && recentDocFiles.length === 0) {
    signals.push({ kind: 'interface_docs_drift', summary: `${recentSourceFiles.length} code files updated while README/docs stayed untouched.`, confidence: 'medium', files: recentSourceFiles.slice(0, 4), metricValue: recentSourceFiles.length });
  }
  if ((pkgMeta?.isWebOrGame || recentUiFiles.length >= 2) && recentUiFiles.length >= 1) {
    signals.push({ kind: 'visual_flow_opportunity', summary: hasVisualAssets ? `UI & visual assets evolving (${recentUiFiles.length} files) — ready for a Flow Veo clip.` : `${recentUiFiles.length} UI files updated without refreshed demo media — strong Flow visuals match.`, confidence: recentUiFiles.length >= 2 ? 'high' : 'medium', files: recentUiFiles.slice(0, 4), metricValue: recentUiFiles.length });
  }

  const dirtyFiles = status.paths.filter((f) => !isSensitivePath(f));
  if (dirtyFiles.length >= 2) {
    signals.push({ kind: 'dirty_working_tree', summary: `${dirtyFiles.length} uncommitted local file changes waiting to be verified or committed.`, confidence: 'medium', files: dirtyFiles.slice(0, 5), metricValue: dirtyFiles.length });
  }

  let staleBranchEntry = null;
  for (const { bName, bIso } of localBranches) {
    if (bName === 'main' || bName === 'master' || bName === activeBranch) continue;
    const ageDays = Math.floor((nowMs - Date.parse(bIso)) / DAY_MS);
    if (ageDays >= 10 && ageDays <= 180) {
      staleBranchEntry = { branch: bName.slice(0, 64), ageDays };
      signals.push({ kind: 'stale_wip_branch', summary: `Branch "${bName}" has been idle for ${ageDays}d — finish, cherry-pick, or clean up.`, confidence: 'medium', branch: staleBranchEntry.branch, daysSinceChange: ageDays });
      break;
    }
  }

  const todoHits = await countRecentTodos(canonicalRoot, recentSourceFiles);
  const totalTodos = todoHits.reduce((acc, t) => acc + t.count, 0);
  if (totalTodos >= 2) {
    signals.push({ kind: 'todo_hotspot', summary: `${totalTodos} TODO/FIXME markers in recent files (${todoHits.slice(0, 3).map((t) => `${t.file} (${t.count})`).join(', ')}).`, confidence: 'medium', files: todoHits.slice(0, 4).map((t) => t.file), metricValue: totalTodos });
  }
  if (lastCommitAt && nowMs - Date.parse(lastCommitAt) <= 5 * DAY_MS && signals.length === 0) {
    signals.push({ kind: 'recent_release_polish', summary: `Active within the last 5d (${recentCommitCount7d} commits this week) — ready for polish.`, confidence: 'low', files: recentAllFiles.slice(0, 4), metricValue: recentCommitCount7d });
  }

  const isPublicFacing = Boolean(pkgMeta?.isWebOrGame || pkgMeta?.homepage || /site|studio|pulse|dashboard|public|tactics|dota/i.test(repoName));
  const latestCommit = recentCommits[0];
  const treeLabel = dirtyFiles.length
    ? ` ${dirtyFiles.length} uncommitted file(s) in progress.`
    : status.clean ? ` Tree clean (${recentCommitCount7d} commit(s) in 7d).` : ` ${recentCommitCount7d} commit(s) in 7d.`;
  const whereLeftOff = latestCommit
    ? `${activeBranch ? `On branch "${activeBranch}"` : 'No branch checked out'} — last commit ${latestCommit.ageLabel}: "${latestCommit.subject}".${treeLabel}`
    : dirtyFiles.length ? `Local workspace has ${dirtyFiles.length} uncommitted file(s).` : `Local ${language || 'project'} workspace scanned cleanly.`;

  const keyPoints = [
    language ? `Primary stack: ${language}${pkgMeta?.hasTestScript ? ' (tests configured)' : ''}.` : null,
    hottestSubsystemName ? `Recent focus clustered in ${hottestSubsystemName}.` : null,
    pkgMeta?.homepage ? `Live URL: ${pkgMeta.homepage}` : null,
    ...docHighlights.slice(0, 2),
  ].filter(Boolean);
  if (keyPoints.length === 0 && recentAllFiles.length > 0) keyPoints.push(`Recently touched: ${recentAllFiles.slice(0, 4).join(', ')}.`);

  const openDecisions = [];
  if (dirtyFiles.length >= 2) openDecisions.push({ id: 'dec-dirty-tree', question: `Commit, split, or discard ${dirtyFiles.length} uncommitted edits?`, context: `Modified: ${dirtyFiles.slice(0, 3).join(', ')}`, optionsHint: 'Commit / Feature branch / Revert' });
  if (staleBranchEntry) openDecisions.push({ id: `dec-branch-${staleBranchEntry.branch.replace(/[^a-z0-9]/gi, '_').slice(0, 20)}`, question: `Finish, cherry-pick, or archive idle branch "${staleBranchEntry.branch}" (${staleBranchEntry.ageDays}d)?`, optionsHint: 'Merge / Cherry-pick / Delete' });
  if (signals.some((s) => s.kind === 'code_without_tests')) openDecisions.push({ id: 'dec-test-coverage', question: `Add regression tests for ${recentSourceFiles.slice(0, 2).join(', ')} before next feature?`, optionsHint: 'Add tests now / Defer' });
  if (todoHits.length > 0) openDecisions.push({ id: 'dec-todo-cleanup', question: `Resolve ${totalTodos} TODO/FIXME markers in ${todoHits[0].file}?`, optionsHint: 'Quick cleanup / Track on roadmap' });
  if (isPublicFacing && openDecisions.length < 3) openDecisions.push({ id: 'dec-launch-visuals', question: 'Prioritize public polish (README/Flow visuals) or next engineering milestone?', optionsHint: 'Showcase media / Next feature / UX pass' });
  if (openDecisions.length === 0) openDecisions.push({ id: 'dec-next-milestone', question: `Highest-leverage next milestone for ${repoName}?`, optionsHint: 'New feature / Cross-lab audit / Polish' });

  return {
    projectId,
    name: repoName,
    source: 'local_git',
    language,
    homepage: pkgMeta?.homepage || null,
    htmlUrl: null,
    isPublicFacing,
    lastCommitAt,
    lastActiveAgent: 'unknown',
    recentCommitCount7d,
    signals,
    handoffBrief: {
      whereLeftOff,
      activeBranch: activeBranch || null,
      lastCommitSubject: latestCommit?.subject || null,
      recentCommits,
      dirtyFilesPreview: dirtyFiles.slice(0, 6),
      keyPoints: keyPoints.slice(0, 4),
      openDecisions: openDecisions.slice(0, 4),
    },
    scannedAt: new Date(nowMs).toISOString(),
  };
}

async function loadAllowlistedProjectRoots() {
  const roots = (await readJsonOrNull(getProjectsConfigPath()))?.roots;
  return Array.isArray(roots) ? roots.filter((r) => typeof r === 'string' && r.trim()).slice(0, MAX_REPOS) : [];
}

/** Runs `worker` over `items` with at most `limit` concurrent invocations, preserving input order. */
export async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  const workerCount = Math.min(Math.max(1, limit), items.length);
  let nextIndex = 0;
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const idx = nextIndex++;
        results[idx] = await worker(items[idx], idx);
      }
    })
  );
  return results;
}

async function scanAllRoots() {
  const roots = await loadAllowlistedProjectRoots();
  const projects = (await mapWithConcurrency(roots, MAX_CONCURRENT_REPOS, (root) => scanSingleLocalRepo(root))).filter(Boolean);
  projects.sort((a, b) => (Date.parse(b.lastCommitAt) || 0) - (Date.parse(a.lastCommitAt) || 0));
  return { configuredCount: roots.length, projects };
}

/** Scans every allowlisted repo. Results are cached for 30s and concurrent callers share one scan; `force` starts anew. */
export async function scanAllowlistedLocalProjects({ force = false } = {}) {
  if (!force && scanInFlight) return scanInFlight;
  if (!force && scanCache && Date.now() - scanCache.at < SCAN_TTL_MS) return scanCache.res;

  const scan = scanAllRoots();
  scanInFlight = scan;
  try {
    const res = await scan;
    if (scanInFlight === scan) scanCache = { at: Date.now(), res }; // a newer forced scan wins over a slower old one
    return res;
  } finally {
    if (scanInFlight === scan) scanInFlight = null;
  }
}
