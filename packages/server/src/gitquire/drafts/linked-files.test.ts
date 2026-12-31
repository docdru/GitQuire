import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionUser } from '../access-gate.ts';
import { runGitSync } from '../repo-bootstrap.ts';
import { mergeBase, workingFile } from './git-ops.ts';
import { plainGitRemote } from './remote.ts';
import { createDraftService, type DraftService } from './service.ts';
import { createDrafts, type Drafts } from './setup.ts';
import { createDraftStore } from './store.ts';
import { createTestRepos, fakeInstances, git, type TestRepos } from './test-repo.test-helper.ts';

const ALICE: SessionUser = { id: 42, login: 'alice', name: 'Alice A', avatarUrl: '' };
const BOB = ['-c', 'user.name=bob', '-c', 'user.email=bob@example.org'];
const OUTSIDE = 'outside the wiki\n';

let repos: TestRepos;
let instances: ReturnType<typeof fakeInstances>;
let service: DraftService;
let outside: string;
let requests: string[];
let prepared: Drafts[];

beforeEach(() => {
  repos = createTestRepos({ 'hello.md': 'hello\n', 'notes/a.md': 'a\n' });
  instances = fakeInstances(repos);
  requests = [];
  prepared = [];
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
    instanceRequest: async (_socket, method, path) => {
      requests.push(`${method} ${path}`);
      return { status: 200, body: JSON.stringify({ content: 'text' }) };
    },
    log: { info: () => {}, warn: () => {}, error: () => {} },
  });
});

afterEach(async () => {
  for (const drafts of prepared) await drafts.stop();
  repos.cleanup();
});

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

  it.each(['link.md', 'inside.md', 'folder/a.md', 'inside/a.md'])(
    'does not send a suggestion for %s to a running draft',
    async (path) => {
      const slug = await draftWithPushed((dir) => {
        symlinkSync(join(outside, 'a.md'), join(dir, 'link.md'));
        symlinkSync('hello.md', join(dir, 'inside.md'));
        symlinkSync(outside, join(dir, 'folder'));
        symlinkSync('notes', join(dir, 'inside'));
      });
      instances.isRunning = () => true;
      expect(await service.replaceInPage(slug, replaceAll(path))).toEqual({ kind: 'outdated' });
      expect(requests).toEqual([]);
      expect((await service.replaceInPage(slug, replaceAll('hello.md'))).kind).toBe('applied');
    },
  );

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

describe('setting up a draft', () => {
  const SETTINGS = ['.gitquire/config.yml', '.okignore'];

  function realDrafts(initialised: string[]): Drafts {
    const drafts = createDrafts({
      env: {},
      projectDir: repos.live,
      cli: [],
      initProject: (dir) => initialised.push(dir),
      appConfig: undefined,
      client: undefined,
      token: () => undefined,
      sessionUser: () => undefined,
      agentOwner: () => undefined,
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });
    if (drafts === undefined) throw new Error('drafts are off');
    prepared.push(drafts);
    return drafts;
  }

  function linkOutside(dir: string, path: string): void {
    mkdirSync(join(outside, 'settings'), { recursive: true });
    writeFileSync(join(outside, 'settings', 'config.yml'), OUTSIDE);
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    const isFolder = path === '.gitquire' || path === '.gitquire/local';
    const target = isFolder ? 'settings' : join('settings', 'config.yml');
    symlinkSync(join(outside, target), join(dir, path));
  }

  it.each(['.gitquire', '.gitquire/local', '.gitquire/local/config.yml', ...SETTINGS])(
    'stops before the settings are read when the repository has a linked %s',
    async (path) => {
      linkOutside(repos.live, path);
      git(['add', '-A'], repos.live);
      git([...BOB, 'commit', '--quiet', '-m', 'add a link'], repos.live);
      git(['push', '--quiet', 'origin', 'HEAD:refs/heads/main'], repos.live);
      const initialised: string[] = [];
      const drafts = realDrafts(initialised);
      const draft = await drafts.service.create(ALICE, 'My draft');
      await expect(drafts.instances.prepareDir(draft)).rejects.toMatchObject({
        code: 'linked-settings',
      });
      expect(initialised).toEqual([]);
      expect(readFileSync(join(outside, 'settings', 'config.yml'), 'utf8')).toBe(OUTSIDE);
    },
  );

  it.each(['.gitquire', ...SETTINGS])(
    'does not copy settings of the live wiki through a linked %s',
    async (path) => {
      linkOutside(repos.live, path);
      const initialised: string[] = [];
      const drafts = realDrafts(initialised);
      const draft = await drafts.service.create(ALICE, 'My draft');
      await drafts.instances.prepareDir(draft);
      const dir = drafts.instances.dir(draft.slug);
      expect(initialised).toEqual([dir]);
      for (const file of SETTINGS) expect(existsSync(join(dir, file))).toBe(false);
    },
  );
});
