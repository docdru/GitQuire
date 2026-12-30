import { lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionUser } from '../access-gate.ts';
import { runGitSync } from '../repo-bootstrap.ts';
import { mergeBase, workingFile } from './git-ops.ts';
import { plainGitRemote } from './remote.ts';
import { createDraftService, type DraftService } from './service.ts';
import { createDraftStore } from './store.ts';
import { createTestRepos, fakeInstances, git, type TestRepos } from './test-repo.test-helper.ts';

const ALICE: SessionUser = { id: 42, login: 'alice', name: 'Alice A', avatarUrl: '' };
const BOB = ['-c', 'user.name=bob', '-c', 'user.email=bob@example.org'];
const OUTSIDE = 'outside the wiki\n';

let repos: TestRepos;
let instances: ReturnType<typeof fakeInstances>;
let service: DraftService;
let outside: string;

beforeEach(() => {
  repos = createTestRepos({ 'hello.md': 'hello\n', 'notes/a.md': 'a\n' });
  instances = fakeInstances(repos);
  outside = join(repos.root, 'elsewhere');
  mkdirSync(outside);
  writeFileSync(join(outside, 'a.md'), OUTSIDE);
  service = createDraftService({
    projectDir: repos.live,
    store: createDraftStore(join(repos.root, 'drafts.json')),
    instances,
    remote: plainGitRemote(repos.live, runGitSync, () => ({})),
    runGit: runGitSync,
    authEnv: () => ({}),
    baseBranch: async () => 'main',
    log: { info: () => {}, warn: () => {}, error: () => {} },
  });
});

afterEach(() => repos.cleanup());

function outsideText(): string {
  return readFileSync(join(outside, 'a.md'), 'utf8');
}

async function draftWithPushed(change: (dir: string) => void): Promise<string> {
  const draft = await service.create(ALICE, 'My draft');
  const other = join(repos.root, 'pusher');
  git(['clone', '--quiet', '--branch', draft.branch, repos.origin, other], repos.root);
  change(other);
  git(['add', '-A'], other);
  git([...BOB, 'commit', '--quiet', '-m', 'add a link'], other);
  git(['push', '--quiet', 'origin', 'HEAD'], other);
  await instances.prepareDir(draft);
  return draft.slug;
}

function replaceAll(path: string) {
  return {
    path,
    locate: (text: string) => ({ start: 0, end: text.length }),
    replace: 'changed',
    summary: 'Apply a suggestion',
    by: ALICE,
  } as unknown as Parameters<DraftService['replaceInPage']>[1];
}

describe('symbolic links in a draft', () => {
  it('shows a link as its target path, never as the file behind it', async () => {
    const target = join(outside, 'a.md');
    const slug = await draftWithPushed((dir) => symlinkSync(target, join(dir, 'link.md')));
    expect(service.changes(slug)).toEqual([
      { path: 'link.md', change: 'added', before: null, after: target },
    ]);
  });

  it('shows a link to a folder instead of failing', async () => {
    const slug = await draftWithPushed((dir) => symlinkSync(outside, join(dir, 'folder')));
    expect(service.changes(slug)).toEqual([
      { path: 'folder', change: 'added', before: null, after: outside },
    ]);
  });

  it('does not read through a linked folder', async () => {
    const slug = await draftWithPushed((dir) => {
      rmSync(join(dir, 'notes'), { recursive: true });
      symlinkSync(outside, join(dir, 'notes'));
    });
    expect(workingFile(instances.dir(slug), 'notes/a.md')).toBeNull();
  });

  it.each(['link.md', 'folder/a.md'])('does not apply a suggestion to %s', async (path) => {
    const slug = await draftWithPushed((dir) => {
      symlinkSync(join(outside, 'a.md'), join(dir, 'link.md'));
      symlinkSync(outside, join(dir, 'folder'));
    });
    expect(await service.replaceInPage(slug, replaceAll(path))).toEqual({ kind: 'outdated' });
    expect(outsideText()).toBe(OUTSIDE);
  });

  it('replaces the link, not the file behind it, when a conflict is resolved', async () => {
    const slug = await draftWithPushed((dir) => {
      rmSync(join(dir, 'hello.md'));
      symlinkSync(join(outside, 'a.md'), join(dir, 'hello.md'));
    });
    repos.pushFromElsewhere('hello.md', 'live edit\n');
    const dir = instances.dir(slug);
    git(['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main'], dir);
    const who = { name: 'alice', email: 'alice@example.org' };
    const first = mergeBase(runGitSync, dir, 'main', who);
    if (first.kind !== 'conflicts') throw new Error(`expected conflicts, got ${first.kind}`);
    const resolved = Object.fromEntries(first.files.map(({ path }) => [path, 'resolved\n']));
    expect(mergeBase(runGitSync, dir, 'main', who, resolved).kind).toBe('merged');
    expect(outsideText()).toBe(OUTSIDE);
    expect(lstatSync(join(dir, 'hello.md')).isSymbolicLink()).toBe(false);
  });
});

describe('moving recent edits of a link on the live wiki', () => {
  it('is refused and leaves the file behind the link alone', async () => {
    symlinkSync(join(outside, 'a.md'), join(repos.live, 'link.md'));
    await expect(service.moveRecentEdits(ALICE, 'link.md', 'My draft')).rejects.toMatchObject({
      code: 'invalid-path',
    });
    expect(service.list()).toEqual([]);
    expect(outsideText()).toBe(OUTSIDE);
  });
});
