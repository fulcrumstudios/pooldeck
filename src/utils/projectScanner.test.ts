import { afterEach, describe, expect, it, vi } from 'vitest';
import childProcess, { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error ESM script module without TS declaration
import { MAX_CONCURRENT_REPOS, isPathInsideRoot, makeOpaqueProjectId, mapWithConcurrency, scanAllowlistedLocalProjects, scanSingleLocalRepo } from '../../scripts/lib/projectScanner.mjs';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('projectScanner security & signal relationships', () => {
  it('generates opaque IDs, rejects escaping paths, and detects code_without_tests + todo_hotspot while excluding .env', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-scan-test-'));
    try {
      const canonical = await fs.realpath(tmpRoot);
      expect(makeOpaqueProjectId(canonical)).toMatch(/^prj_[a-f0-9]{8}$/);
      expect(await isPathInsideRoot(canonical, canonical)).toBe(true);
      expect(await isPathInsideRoot(path.dirname(canonical), canonical)).toBe(false);

      // Initialize small temp git repo with 2 source files + TODOs + .env secret file (zero test files!)
      execFileSync('git', ['init'], { cwd: canonical, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: canonical, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: canonical, stdio: 'ignore' });

      await fs.mkdir(path.join(canonical, 'src'), { recursive: true });
      await fs.writeFile(
        path.join(canonical, 'src', 'engine.ts'),
        '// TODO: tighten edge case\n// FIXME: add guard\nexport const run = () => 1;\n',
        'utf8'
      );
      await fs.writeFile(
        path.join(canonical, 'src', 'router.ts'),
        'export const route = () => "ignore TODO inside string literal";\n',
        'utf8'
      );
      await fs.writeFile(path.join(canonical, '.env'), 'SECRET_KEY=super_secret_123\n', 'utf8');

      execFileSync('git', ['add', '.'], { cwd: canonical, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'feat: add engine and router'], { cwd: canonical, stdio: 'ignore' });

      const bundle = await scanSingleLocalRepo(canonical);
      expect(bundle).not.toBeNull();
      expect(bundle.projectId).toMatch(/^prj_[a-f0-9]{8}$/);
      // Must never expose raw absolute path or .env filename or secret contents
      const serialized = JSON.stringify(bundle);
      expect(serialized).not.toContain('super_secret_123');
      expect(serialized).not.toContain('.env');
      expect(serialized).not.toContain(canonical);

      const kinds = bundle.signals.map((s: { kind: string }) => s.kind);
      expect(kinds).toContain('code_without_tests');
      expect(kinds).toContain('todo_hotspot');
      const todoSig = bundle.signals.find((s: { kind: string }) => s.kind === 'todo_hotspot');
      expect(todoSig.metricValue).toBe(2); // ignores string literal TODO in router.ts!
      expect(bundle.handoffBrief).toBeDefined();
      expect(bundle.handoffBrief.whereLeftOff).toContain('feat: add engine and router');
      expect(bundle.handoffBrief.recentCommits.length).toBeGreaterThanOrEqual(1);
      expect(bundle.handoffBrief.openDecisions.length).toBeGreaterThanOrEqual(1);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  }, 15_000);

  it('reads renames and non-ASCII paths, hides sensitive folders, and never calls an unreadable tree clean', async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-scan-status-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { stdio: 'ignore' });
    try {
      await fs.mkdir(path.join(repo, 'secrets'));
      await fs.writeFile(path.join(repo, 'old name.ts'), 'export const a = 1;\n');
      await fs.writeFile(path.join(repo, 'secrets', 'vault.ts'), 'export const b = 1;\n');
      git('init');
      git('add', '.');
      git('commit', '-m', 'feat: start');
      git('mv', 'old name.ts', 'new name.ts');
      await fs.writeFile(path.join(repo, 'café.ts'), 'export {};\n');

      const { handoffBrief } = await scanSingleLocalRepo(repo);
      expect(handoffBrief.dirtyFilesPreview).toEqual(['new name.ts', 'café.ts']);
      expect(JSON.stringify(handoffBrief)).not.toContain('vault');

      await fs.writeFile(path.join(repo, '.git', 'index'), 'not an index');
      const damaged = await scanSingleLocalRepo(repo);
      expect(damaged.handoffBrief.activeBranch).toBeTruthy();
      expect(damaged.handoffBrief.whereLeftOff).toContain('feat: start');
      expect(damaged.handoffBrief.whereLeftOff).not.toContain('clean');
    } finally {
      await fs.rm(repo, { recursive: true, force: true });
    }
  }, 15_000);

  it('resolves activeBranch on 0-commit unborn repos (clean and dirty)', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-scan-unborn-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', tmpRoot, ...args], { stdio: 'ignore' });
    try {
      git('init', '-b', 'feat/unborn-branch');

      const unbornClean = await scanSingleLocalRepo(tmpRoot);
      expect(unbornClean.handoffBrief.activeBranch).toBe('feat/unborn-branch');
      expect(unbornClean.handoffBrief.lastCommitSubject).toBeNull();
      expect(unbornClean.handoffBrief.dirtyFilesPreview).toEqual([]);

      await fs.writeFile(path.join(tmpRoot, 'draft.ts'), 'export const x = 1;\n');
      const unbornDirty = await scanSingleLocalRepo(tmpRoot);
      expect(unbornDirty.handoffBrief.activeBranch).toBe('feat/unborn-branch');
      expect(unbornDirty.handoffBrief.dirtyFilesPreview).toEqual(['draft.ts']);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  }, 15_000);

  it('resolves activeBranch on normal tracked branches, detached HEAD, orphan branches, stale WIP branches, and hidden .env dirtiness', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-scan-branches-'));
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { stdio: 'ignore' });
    try {
      const repo = path.join(tmpRoot, 'normal-repo');
      const bareRemote = path.join(tmpRoot, 'remote.git');
      await fs.mkdir(repo);
      await fs.mkdir(bareRemote);
      git(bareRemote, 'init', '--bare');
      git(repo, 'init', '-b', 'feat/active-work');
      await fs.writeFile(path.join(repo, 'index.ts'), 'export const ok = true;\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-m', 'feat: initial commit');
      git(repo, 'branch', 'wip/old-branch');
      git(repo, 'remote', 'add', 'origin', bareRemote);
      git(repo, 'push', '-u', 'origin', 'feat/active-work');

      // Scan 20 days in the future: wip/old-branch is stale, active branch is not flagged as stale
      const futureNow = Date.now() + 20 * 24 * 3600 * 1000;
      const normalClean = await scanSingleLocalRepo(repo, futureNow);
      expect(normalClean.handoffBrief.activeBranch).toBe('feat/active-work');
      expect(normalClean.handoffBrief.whereLeftOff).toContain('On branch "feat/active-work"');
      expect(normalClean.handoffBrief.whereLeftOff).toContain('Tree clean');
      const staleSig = normalClean.signals.find((s: { kind: string }) => s.kind === 'stale_wip_branch');
      expect(staleSig?.branch).toBe('wip/old-branch');

      // Hidden sensitive file only -> filtered from dirtyFilesPreview, yet tree must not claim clean
      await fs.writeFile(path.join(repo, '.env'), 'API_KEY=secret\n');
      const hiddenDirty = await scanSingleLocalRepo(repo);
      expect(hiddenDirty.handoffBrief.activeBranch).toBe('feat/active-work');
      expect(hiddenDirty.handoffBrief.dirtyFilesPreview).toEqual([]);
      expect(hiddenDirty.handoffBrief.whereLeftOff).not.toContain('Tree clean');
      await fs.rm(path.join(repo, '.env'));

      // Detached HEAD
      git(repo, 'checkout', '--detach', 'HEAD');
      const detached = await scanSingleLocalRepo(repo);
      expect(detached.handoffBrief.activeBranch).toBeNull();
      expect(detached.handoffBrief.whereLeftOff).toContain('No branch checked out');

      // Orphan branch in a repo that already has other refs/heads
      git(repo, 'checkout', '--orphan', 'wip/orphan-branch');
      const orphan = await scanSingleLocalRepo(repo);
      expect(orphan.handoffBrief.activeBranch).toBe('wip/orphan-branch');
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  }, 20_000);

  it('bounds concurrent repo scans and git subprocess bursts across allowlisted repositories', async () => {
    // Direct worker-pool invariant check
    let activeWorkers = 0;
    let peakWorkers = 0;
    const poolResult = await mapWithConcurrency(
      Array.from({ length: 12 }, (_, i) => i),
      3,
      async (item: number) => {
        activeWorkers += 1;
        peakWorkers = Math.max(peakWorkers, activeWorkers);
        await new Promise((r) => setTimeout(r, 10 + (item % 3) * 5));
        activeWorkers -= 1;
        return item * 2;
      }
    );
    expect(peakWorkers).toBe(3);
    expect(poolResult).toEqual(Array.from({ length: 12 }, (_, i) => i * 2));

    // End-to-end scanAllowlistedLocalProjects concurrency & subprocess-count check (12 repos)
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-scan-pool-'));
    const prevConfig = process.env.POOLDECK_PROJECTS_CONFIG;
    try {
      const roots: string[] = [];
      for (let i = 0; i < 12; i += 1) {
        const dir = path.join(tmpRoot, `repo-${String(i).padStart(2, '0')}`);
        await fs.mkdir(dir);
        roots.push(dir);
      }
      const cfgPath = path.join(tmpRoot, 'projects-config.json');
      await fs.writeFile(cfgPath, JSON.stringify({ schemaVersion: 1, roots }), 'utf8');
      process.env.POOLDECK_PROJECTS_CONFIG = cfgPath;

      let activeGit = 0;
      let peakGit = 0;
      let totalGit = 0;
      const seenSubcommands = new Set<string>();

      vi.spyOn(childProcess, 'execFile').mockImplementation(((_file: string, args: readonly string[], _opts: unknown, cb: (err: Error | null, stdout: string) => void) => {
        const subcommand = args[4] ?? '';
        seenSubcommands.add(subcommand);
        activeGit += 1;
        totalGit += 1;
        peakGit = Math.max(peakGit, activeGit);
        setTimeout(() => {
          activeGit -= 1;
          if (subcommand === 'log') {
            cb(null, '__COMMIT__abc123|2026-12-25T10:00:00Z|feat: bounded scan\nsrc/app.ts\n');
          } else if (subcommand === 'status') {
            cb(null, '## main\0');
          } else if (subcommand === 'for-each-ref') {
            cb(null, '*\tmain\t2026-12-25T10:00:00Z\n');
          } else {
            cb(new Error(`unexpected git subcommand: ${subcommand}`), '');
          }
        }, 15);
        return {} as ReturnType<typeof childProcess.execFile>;
      }) as typeof childProcess.execFile);

      const scanned = await scanAllowlistedLocalProjects({ force: true });
      expect(scanned.configuredCount).toBe(12);
      expect(scanned.projects).toHaveLength(12);
      expect(scanned.projects.every((p: { handoffBrief: { activeBranch: string } }) => p.handoffBrief.activeBranch === 'main')).toBe(true);
      expect(seenSubcommands.has('branch')).toBe(false);
      expect(totalGit).toBe(12 * 3);
      expect(peakGit).toBeLessThanOrEqual(MAX_CONCURRENT_REPOS * 3);
      expect(peakGit).toBeGreaterThanOrEqual(3);
    } finally {
      if (prevConfig === undefined) delete process.env.POOLDECK_PROJECTS_CONFIG;
      else process.env.POOLDECK_PROJECTS_CONFIG = prevConfig;
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
