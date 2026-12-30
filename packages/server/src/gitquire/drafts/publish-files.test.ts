import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renameTrackedPathInGit } from '../../api-extension.ts';
import type { SessionUser } from '../access-gate.ts';
import { type RunGit, runGitSync } from '../repo-bootstrap.ts';
import { failureMessage } from './http.ts';
import { type DraftRemote, plainGitRemote } from './remote.ts';
import { createDraftService, type DraftService } from './service.ts';
import { createDraftStore } from './store.ts';
import { createTestRepos, fakeInstances, git, type TestRepos } from './test-repo.test-helper.ts';

const ALICE: SessionUser = { id: 42, login: 'alice', name: 'Alice A', avatarUrl: '' };
const OLD_IMAGE = 'media/old%3A1.jpg';

let repos: TestRepos;
let instances: ReturnType<typeof fakeInstances>;
let warnings: unknown[];

beforeEach(() => {
  repos = createTestRepos({
    'hello.md': `![](${OLD_IMAGE})\n`,
    [OLD_IMAGE]: 'image',
    'Daily/.DS_Store': 'junk',
    'Daily/note.md': 'note\n',
  });
  instances = fakeInstances(repos);
  warnings = [];
});

afterEach(() => repos.cleanup());

function serviceWith(
  overrides: { runGit?: RunGit; remote?: (remote: DraftRemote) => DraftRemote } = {},
): DraftService {
  const plain = plainGitRemote(repos.live, runGitSync, () => ({}));
  return createDraftService({
    projectDir: repos.live,
    store: createDraftStore(join(repos.root, 'drafts.json')),
    instances,
    remote: overrides.remote?.(plain) ?? plain,
    runGit: overrides.runGit ?? runGitSync,
    authEnv: () => ({}),
    baseBranch: async () => 'main',
    log: { info: () => {}, warn: (...args) => warnings.push(args), error: () => {} },
  });
}

async function openDraft(service: DraftService): Promise<{ slug: string; dir: string }> {
  const draft = await service.create(ALICE, 'My draft');
  await instances.ensure(draft);
  return { slug: draft.slug, dir: instances.dir(draft.slug) };
}

async function moveImage(dir: string, from: string, to: string): Promise<void> {
  expect(await renameTrackedPathInGit(dir, join(dir, from), join(dir, to))).toBe(true);
}

function livePaths(): string[] {
  return git(['ls-tree', '-r', '-z', '--name-only', 'main'], repos.origin)
    .split('\0')
    .filter((path) => path !== '');
}

describe('publishing renamed images', () => {
  it.each([
    'media/new-1.jpg',
    'media/100% sure.jpg',
    'media/[a] (b).jpg',
    'media/größe.jpg',
    'pictures/new-1.jpg',
  ])('publishes a rename to %s together with the page that links to it', async (name) => {
    const service = serviceWith();
    const { slug, dir } = await openDraft(service);
    await moveImage(dir, OLD_IMAGE, name);
    writeFileSync(join(dir, 'hello.md'), `![](<${name}>)\n`);

    expect((await service.publish(slug, ALICE)).status).toBe('published');

    expect(livePaths()).toContain(name);
    expect(livePaths()).not.toContain(OLD_IMAGE);
    expect(git(['show', 'main:hello.md'], repos.origin)).toBe(`![](<${name}>)\n`);
  });

  it('publishes after a first attempt staged the files and failed to commit', async () => {
    let refuse = true;
    const service = serviceWith({
      runGit: (args, cwd, env) => {
        if (refuse && args.includes('commit')) throw new Error('commit refused');
        return runGitSync(args, cwd, env);
      },
    });
    const { slug, dir } = await openDraft(service);
    mkdirSync(dirname(join(dir, 'media/new-1.jpg')), { recursive: true });
    writeFileSync(join(dir, 'media/new-1.jpg'), 'image');
    rmSync(join(dir, OLD_IMAGE));

    await expect(service.publish(slug, ALICE)).rejects.toThrow('commit refused');
    refuse = false;
    await service.publish(slug, ALICE);

    expect(livePaths()).toContain('media/new-1.jpg');
    expect(livePaths()).not.toContain(OLD_IMAGE);
  });

  it('publishes a draft whose image was renamed and renamed back', async () => {
    const service = serviceWith();
    const { slug, dir } = await openDraft(service);
    await moveImage(dir, OLD_IMAGE, 'media/new-1.jpg');
    await moveImage(dir, 'media/new-1.jpg', OLD_IMAGE);
    writeFileSync(join(dir, 'Daily/note.md'), 'edited\n');

    await service.publish(slug, ALICE);

    expect(livePaths()).toContain(OLD_IMAGE);
    expect(livePaths()).not.toContain('media/new-1.jpg');
    expect(git(['show', 'main:Daily/note.md'], repos.origin)).toBe('edited\n');
  });

  it('publishes a file that replaced a renamed one', async () => {
    const service = serviceWith();
    const { slug, dir } = await openDraft(service);
    await moveImage(dir, OLD_IMAGE, 'media/new-1.jpg');
    writeFileSync(join(dir, OLD_IMAGE), 'another image');

    await service.publish(slug, ALICE);

    expect(git(['show', `main:${OLD_IMAGE}`], repos.origin)).toBe('another image');
    expect(livePaths()).toContain('media/new-1.jpg');
  });
});

describe('the message of a failed request', () => {
  it('shows what Git reported instead of the command', () => {
    const err = Object.assign(new Error('Command failed: git push\nhint: x\nfatal: no access'), {
      stderr: 'hint: x\nfatal: no access to https://alice:pw@example.org/notes.git\n',
    });
    expect(failureMessage(err)).toBe(
      'Git reported: fatal: no access to https://[redacted]@example.org/notes.git',
    );
  });

  it('keeps the first line of any other error', () => {
    expect(failureMessage(new Error('Disk full\nmore'))).toBe('Disk full');
  });
});

describe('publishing deleted system files', () => {
  it('removes a deleted .DS_Store from the live wiki', async () => {
    const service = serviceWith();
    const { slug, dir } = await openDraft(service);
    rmSync(join(dir, 'Daily/.DS_Store'));

    await service.publish(slug, ALICE);

    expect(livePaths()).not.toContain('Daily/.DS_Store');
  });

  it('keeps new system files and other hidden files out', async () => {
    const service = serviceWith();
    const { slug, dir } = await openDraft(service);
    writeFileSync(join(dir, '.DS_Store'), 'junk');
    writeFileSync(join(dir, '.secret'), 'x');
    writeFileSync(join(dir, 'Daily/note.md'), 'edited\n');

    await service.publish(slug, ALICE);

    expect(livePaths()).not.toContain('.DS_Store');
    expect(livePaths()).not.toContain('.secret');
  });
});

describe('cleaning up after publishing', () => {
  function brokenErase(): void {
    instances.erase = async () => {
      throw Object.assign(new Error('EACCES, Permission denied'), { code: 'EACCES' });
    };
  }

  it('reports success when only the draft folder could not be removed', async () => {
    const service = serviceWith();
    const { slug, dir } = await openDraft(service);
    writeFileSync(join(dir, 'hello.md'), 'published\n');
    brokenErase();

    const published = await service.publish(slug, ALICE);

    expect(published).toMatchObject({ status: 'published', folderLeft: true });
    expect(service.get(slug)?.status).toBe('published');
    expect(git(['show', 'main:hello.md'], repos.origin)).toBe('published\n');
    expect(warnings).toHaveLength(1);
  });

  it('removes a folder that was left behind at the next start, and only that one', async () => {
    const service = serviceWith();
    const open = await openDraft(service);
    const left = await openDraft(service);
    writeFileSync(join(left.dir, 'hello.md'), 'published\n');
    const { erase } = instances;
    brokenErase();
    await service.publish(left.slug, ALICE);
    instances.erase = erase;

    await serviceWith().removeLeftFolders();

    expect(existsSync(left.dir)).toBe(false);
    expect(existsSync(open.dir)).toBe(true);
    expect(service.get(left.slug)?.status).toBe('published');
    expect(serviceWith().get(left.slug)?.folderLeft).toBeUndefined();
  });

  it('tries again to remove the folder on the next regular check', async () => {
    const service = serviceWith();
    const { slug, dir } = await openDraft(service);
    writeFileSync(join(dir, 'hello.md'), 'published\n');
    const { erase } = instances;
    brokenErase();
    await service.publish(slug, ALICE);
    await service.followRemote();
    expect(service.get(slug)?.folderLeft).toBe(true);

    instances.erase = erase;
    await service.followRemote();

    expect(existsSync(dir)).toBe(false);
    expect(service.get(slug)?.folderLeft).toBeUndefined();
  });

  it('reports success when the host refuses to delete the merged branch', async () => {
    const service = serviceWith({
      runGit: runGitSync,
      remote: () =>
        plainGitRemote(
          repos.live,
          (args, cwd, env) => {
            if (args.some((arg) => arg.startsWith(':refs/heads/'))) throw new Error('refused');
            return runGitSync(args, cwd, env);
          },
          () => ({}),
        ),
    });
    const { slug, dir } = await openDraft(service);
    writeFileSync(join(dir, 'hello.md'), 'published\n');

    expect((await service.publish(slug, ALICE)).status).toBe('published');
    expect(warnings).toHaveLength(1);
  });
});
