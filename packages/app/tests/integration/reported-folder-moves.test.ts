import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureProjectGit } from '@gitquire/server';
import { afterEach, expect, test } from 'vitest';
import { configureTestGitRepository } from '../../../../test-support/configure-git-fixture.test-helper.ts';
import { type ContentMove, onContentMoved } from '../../../server/src/gitquire/content-moves.ts';
import {
  createInspectableServer,
  type InspectableServer,
  pollUntil,
  rereadFromDisk,
} from './test-harness.ts';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
    stdio: 'ignore',
  });
}

async function boot(): Promise<{
  contentDir: string;
  server: InspectableServer;
  reported: ContentMove[];
}> {
  const contentDir = realpathSync(mkdtempSync(join(tmpdir(), 'gq-reported-folder-moves-')));
  cleanups.push(() => rmSync(contentDir, { recursive: true, force: true }));
  git(contentDir, 'init', '--initial-branch=main');
  await ensureProjectGit(contentDir);
  configureTestGitRepository(contentDir);
  git(contentDir, 'config', 'user.name', 'test');
  git(contentDir, 'config', 'user.email', 'test@example.com');
  mkdirSync(join(contentDir, 'photos'));
  writeFileSync(join(contentDir, 'photos/one.png'), 'pixels of the first picture\n');
  writeFileSync(join(contentDir, 'Start.md'), '# Start\n');
  git(contentDir, 'add', 'photos', 'Start.md');
  git(contentDir, 'commit', '-m', 'one');
  git(contentDir, 'checkout', '-b', 'moved');
  git(contentDir, 'mv', 'photos', 'pictures');
  git(contentDir, 'commit', '-m', 'two');
  git(contentDir, 'checkout', 'main');
  mkdirSync(join(contentDir, 'empty'));

  const server = await createInspectableServer({
    contentDir,
    keepContentDir: true,
    gitEnabled: true,
    commitDebounceMs: 500,
  });
  cleanups.push(() => server.shutdown());
  const reported: ContentMove[] = [];
  cleanups.push(onContentMoved((moves) => reported.push(...moves)));
  return { contentDir, server, reported };
}

test('folders without pages are reported when they are moved on disk', async () => {
  const { contentDir, server, reported } = await boot();
  renameSync(join(contentDir, 'empty'), join(contentDir, 'waiting'));
  renameSync(join(contentDir, 'photos'), join(contentDir, 'waiting/photos'));
  await rereadFromDisk(server);
  await pollUntil(() => reported.length >= 2, 15_000, 50, 'both moves to be reported');
  expect(reported).toContainEqual({ kind: 'folder', from: 'empty', to: 'waiting' });
  expect(reported).toContainEqual({ kind: 'folder', from: 'photos', to: 'waiting/photos' });
}, 60_000);

test('the files of a folder without pages are reported when Git moves them', async () => {
  const { contentDir, server, reported } = await boot();
  await server.instance.runGitMove(async () => {
    git(contentDir, 'merge', '--ff-only', 'moved');
  });
  await server.instance.settleGitMoveLinks();
  expect(reported).toEqual([{ kind: 'file', from: 'photos/one.png', to: 'pictures/one.png' }]);
}, 60_000);
