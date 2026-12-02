import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { configureTestGitRepository } from '../../../test-support/configure-git-fixture.test-helper.ts';
import { ConflictAuthority } from './conflict-authority.ts';
import { simpleGit } from './simple-git-client.ts';
import { SyncEngine } from './sync-engine.ts';

const skipGitDir = {
  isExcluded: (path: string) => path === '.git' || path.startsWith('.git/'),
  isDirExcluded: (path: string) => path === '.git' || path.startsWith('.git/'),
};

interface EngineInternals {
  runPushCycle(): Promise<void>;
  snapshotPromisedPaths(): Promise<string[]>;
}

let root: string;
let bareDir: string;
let projectDir: string;

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
}

function ageEverything(dir: string, seconds = 30): void {
  const past = new Date(Date.now() - seconds * 1000);
  const visit = (path: string): void => {
    const stats = statSync(path);
    if (stats.isDirectory()) {
      for (const name of readdirSync(path)) visit(join(path, name));
    }
    utimesSync(path, past, past);
  };
  visit(dir);
}

function newEngine(): SyncEngine {
  return new SyncEngine({
    conflicts: new ConflictAuthority({
      projectDir,
      contentDir: projectDir,
      io: {
        gitRaw: (args) => simpleGit(projectDir).raw(args),
        writeProjectFileUntracked: (absPath, bytes) => writeFileSync(absPath, bytes, 'utf-8'),
        unlinkProjectFileUndeclared: (absPath) => rmSync(absPath, { force: true }),
        deleteResolvedContent: (_docName, absPath) => rmSync(absPath, { force: true }),
        applyResolvedContent: async (_docName, absPath, bytes) => {
          writeFileSync(absPath, bytes, 'utf-8');
        },
      },
    }),
    projectDir,
    contentDir: projectDir,
    contentFilter: skipGitDir,
    mode: 'full',
    syncEnabled: true,
    pullIntervalSeconds: 99999,
    pushIntervalSeconds: 99999,
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'gq-push-cycle-'));
  bareDir = join(root, 'bare.git');
  projectDir = join(root, 'project');
  mkdirSync(bareDir);
  git(bareDir, 'init', '--bare', '--initial-branch=main');
  configureTestGitRepository(bareDir);
  const seedDir = join(root, 'seed');
  mkdirSync(seedDir);
  git(seedDir, 'init', '--initial-branch=main');
  configureTestGitRepository(seedDir);
  git(seedDir, 'config', 'user.name', 'Seed');
  git(seedDir, 'config', 'user.email', 'seed@test.com');
  for (let i = 0; i < 30; i++) writeFileSync(join(seedDir, `page-${i}.md`), `# Page ${i}\n`);
  git(seedDir, 'add', '.');
  git(seedDir, 'commit', '-m', 'seed');
  git(seedDir, 'remote', 'add', 'origin', bareDir);
  git(seedDir, 'push', 'origin', 'main');
  execFileSync('git', ['clone', '--branch', 'main', bareDir, projectDir], { stdio: 'pipe' });
  configureTestGitRepository(projectDir);
  git(projectDir, 'config', 'user.name', 'Project');
  git(projectDir, 'config', 'user.email', 'project@test.com');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('push cycle with a kept index', () => {
  test('a cycle after one that found nothing to push runs no Git at all while nothing changed', async () => {
    const engine = newEngine();
    try {
      await engine.start();
      const internals = engine as unknown as EngineInternals;
      await internals.runPushCycle();
      ageEverything(projectDir);
      await internals.runPushCycle();
      await internals.runPushCycle();
      const snapshot = vi.spyOn(internals, 'snapshotPromisedPaths');

      for (let i = 0; i < 5; i++) await internals.runPushCycle();
      expect(snapshot).not.toHaveBeenCalled();
      expect(engine.getStatus().state).toBe('idle');
    } finally {
      await engine.destroy();
    }
  });

  test('a page saved after a quiet cycle reaches the remote in the next cycle', async () => {
    const engine = newEngine();
    try {
      await engine.start();
      const internals = engine as unknown as EngineInternals;
      await internals.runPushCycle();
      ageEverything(projectDir);
      await internals.runPushCycle();
      await internals.runPushCycle();

      writeFileSync(join(projectDir, 'page-7.md'), '# Page 7\n\nchanged\n');
      await internals.runPushCycle();
      expect(git(bareDir, 'show', 'main:page-7.md')).toBe('# Page 7\n\nchanged');

      writeFileSync(join(projectDir, 'new-page.md'), '# New\n');
      rmSync(join(projectDir, 'page-3.md'));
      await internals.runPushCycle();
      expect(git(bareDir, 'show', 'main:new-page.md')).toBe('# New');
      expect(git(bareDir, 'ls-tree', '--name-only', 'main')).not.toContain('page-3.md');
    } finally {
      await engine.destroy();
    }
  });

  test('a page rewritten with the same size right after a cycle is still pushed', async () => {
    const engine = newEngine();
    try {
      await engine.start();
      const internals = engine as unknown as EngineInternals;
      await internals.runPushCycle();
      ageEverything(projectDir, 60);
      await internals.runPushCycle();
      await internals.runPushCycle();

      for (const [round, text] of ['# Page X\n', '# Page Y\n', '# Page Z\n'].entries()) {
        writeFileSync(join(projectDir, 'page-1.md'), text);
        await internals.runPushCycle();
        expect(git(bareDir, 'show', 'main:page-1.md'), `round ${round}`).toBe(text.trim());
      }
    } finally {
      await engine.destroy();
    }
  });

  test('a commit made beside the engine is pushed although no page changed', async () => {
    const engine = newEngine();
    try {
      await engine.start();
      const internals = engine as unknown as EngineInternals;
      await internals.runPushCycle();
      ageEverything(projectDir);
      await internals.runPushCycle();

      git(projectDir, 'commit', '--allow-empty', '-m', 'beside the engine');
      ageEverything(projectDir);
      await internals.runPushCycle();
      expect(git(bareDir, 'log', '-1', '--format=%s', 'main')).toBe('beside the engine');
    } finally {
      await engine.destroy();
    }
  });

  test('a path staged in the real index ends the quiet run', async () => {
    const engine = newEngine();
    try {
      await engine.start();
      const internals = engine as unknown as EngineInternals;
      await internals.runPushCycle();
      ageEverything(projectDir);
      await internals.runPushCycle();
      await internals.runPushCycle();
      const snapshot = vi.spyOn(internals, 'snapshotPromisedPaths');
      await internals.runPushCycle();
      expect(snapshot).not.toHaveBeenCalled();

      writeFileSync(join(projectDir, 'staged.md'), '# Staged\n');
      git(projectDir, 'add', 'staged.md');
      ageEverything(projectDir);
      await internals.runPushCycle();
      expect(snapshot).toHaveBeenCalledTimes(1);
      expect(git(bareDir, 'show', 'main:staged.md')).toBe('# Staged');
    } finally {
      await engine.destroy();
    }
  });

  test('the kept index lives in the Git folder, never in the content', async () => {
    const engine = newEngine();
    try {
      await engine.start();
      const internals = engine as unknown as EngineInternals;
      writeFileSync(join(projectDir, 'page-2.md'), '# Page 2\n\nedited\n');
      await internals.runPushCycle();
      expect(existsSync(join(projectDir, '.git', 'gitquire-push.idx'))).toBe(true);
      expect(git(bareDir, 'ls-tree', '-r', '--name-only', 'main')).not.toContain('gitquire-push');
      expect(git(projectDir, 'status', '--porcelain')).toBe('');
    } finally {
      await engine.destroy();
    }
  });
});
