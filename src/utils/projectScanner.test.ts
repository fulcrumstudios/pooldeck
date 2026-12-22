import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
// @ts-expect-error ESM script module without TS declaration
import { isPathInsideRoot, makeOpaqueProjectId, scanSingleLocalRepo } from '../../scripts/lib/projectScanner.mjs';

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
  });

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
      expect(damaged.handoffBrief.whereLeftOff).toContain('feat: start');
      expect(damaged.handoffBrief.whereLeftOff).not.toContain('clean');
    } finally {
      await fs.rm(repo, { recursive: true, force: true });
    }
  });
});
