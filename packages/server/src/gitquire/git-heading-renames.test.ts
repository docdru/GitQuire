import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { stringify as stringifyYaml } from 'yaml';
import { configureTestGitRepository } from '../../../../test-support/configure-git-fixture.test-helper.ts';
import { DocInConflictError } from '../conflict-errors.ts';
import { readShadowLog } from '../content/shadow-log.ts';
import { loggerFactory } from '../logger.ts';
import { createServer, type ServerInstance } from '../server-factory.ts';
import { GQ_GENERATOR_WRITER } from '../shadow-repo.ts';
import {
  applyGitMoveLinkWork,
  collectGitMoveLinkWork,
  GIT_HEADING_RENAMES_COMBINED_SUBJECT,
  type GitMoveLinkRewriter,
  parseRawDiff,
} from './git-heading-renames.ts';

const linkStep = vi.hoisted(() => ({
  gate: null as Promise<void> | null,
  entered: 0,
  events: [] as string[],
}));

vi.mock('./git-heading-renames.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./git-heading-renames.ts')>();
  return {
    ...actual,
    applyGitMoveLinkWork: async (
      ...args: Parameters<typeof actual.applyGitMoveLinkWork>
    ): ReturnType<typeof actual.applyGitMoveLinkWork> => {
      linkStep.entered++;
      if (linkStep.gate !== null) await linkStep.gate;
      const outcome = await actual.applyGitMoveLinkWork(...args);
      linkStep.events.push('links-rewritten');
      return outcome;
    },
  };
});

const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

function git(args: string[], cwd: string): string {
  return execFileSync('git', [...IDENTITY, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
    ),
  }).trim();
}

function write(dir: string, relPath: string, content: string): void {
  const abs = join(dir, relPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
}

const roots: string[] = [];
const servers: ServerInstance[] = [];

afterEach(async () => {
  linkStep.gate = null;
  linkStep.entered = 0;
  linkStep.events.length = 0;
  for (const server of servers.splice(0)) await server.destroy();
  loggerFactory.reset();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const GUIDE = '# Guide\n\n## Setup\n\nSee [[#setup]] above.\n\n## Usage\n\nText.\n';
const GUIDE_RENAMED = GUIDE.replace('## Setup', '## Installation');
const OTHER = '# Other\n\nRead [[guide#setup]] and [the steps](guide.md#setup).\n';
const OTHER_FIXED =
  '# Other\n\nRead [[guide#installation]] and [the steps](guide.md#installation).\n';
const GUIDE_FIXED = GUIDE_RENAMED.replace('[[#setup]]', '[[#installation]]');

interface Wiki {
  project: string;
  origin: string;
  sender: string;
}

function wikiWithRemote(
  mode: 'off' | 'full' | 'follow',
  extraPages: Record<string, string> = {},
): Wiki {
  const root = mkdtempSync(join(tmpdir(), 'gq-git-heading-renames-'));
  roots.push(root);
  const origin = join(root, 'origin.git');
  const project = join(root, 'wiki');
  const sender = join(root, 'sender');
  git(['init', '--quiet', '--bare', '--initial-branch=main', origin], root);
  configureTestGitRepository(origin);
  git(['init', '--quiet', '--initial-branch=main', project], root);
  configureTestGitRepository(project);
  write(project, '.gitignore', '.gitquire/local/\n');
  write(project, 'guide.md', GUIDE);
  write(project, 'other.md', OTHER);
  for (const [relPath, content] of Object.entries(extraPages)) write(project, relPath, content);
  git(['add', '-A'], project);
  git(['commit', '--quiet', '-m', 'start'], project);
  git(['remote', 'add', 'origin', origin], project);
  git(['push', '--quiet', '-u', 'origin', 'main'], project);
  git(['clone', '--quiet', origin, sender], root);
  configureTestGitRepository(sender);
  write(
    project,
    '.gitquire/local/config.yml',
    stringifyYaml({ autoSync: { mode, pullIntervalSeconds: 3600, pushIntervalSeconds: 3600 } }),
  );
  return { project, origin, sender };
}

function pushFromSender(wiki: Wiki, files: Record<string, string>, message: string): void {
  for (const [relPath, content] of Object.entries(files)) write(wiki.sender, relPath, content);
  git(['add', '-A'], wiki.sender);
  git(['commit', '--quiet', '-m', message], wiki.sender);
  git(['push', '--quiet', 'origin', 'main'], wiki.sender);
}

async function boot(wiki: Wiki): Promise<ServerInstance> {
  const server = createServer({
    contentDir: wiki.project,
    projectDir: wiki.project,
    quiet: true,
    debounce: 50,
  });
  servers.push(server);
  await server.ready;
  return server;
}

async function pullNow(
  server: ServerInstance,
  invocation: 'explicit' | 'sync' = 'explicit',
): Promise<string> {
  const engine = server.syncEngine;
  if (!engine) throw new Error('no sync engine');
  const deadline = Date.now() + 20_000;
  for (;;) {
    const outcome = await engine.pullOnce(invocation);
    if (outcome !== 'refused' || Date.now() > deadline) return outcome;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function read(wiki: Wiki, relPath: string): string {
  return readFileSync(join(wiki.project, relPath), 'utf-8');
}

function originCommitCount(wiki: Wiki): number {
  return Number(git(['rev-list', '--count', 'main'], wiki.origin));
}

async function waitFor(check: () => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe('parseRawDiff', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const zero = '0'.repeat(40);

  test('keeps modified and renamed pages with their old and new path', () => {
    const raw = [
      `:100644 100644 ${a} ${b} M`,
      'notes/page.md',
      `:100644 100644 ${a} ${b} R087`,
      'old.md',
      'moved/new.md',
      `:000000 100644 ${zero} ${b} A`,
      'added.md',
      `:100644 000000 ${a} ${zero} D`,
      'gone.md',
      `:100644 100644 ${a} ${b} M`,
      'image.png',
      `:100644 100644 ${a} ${b} M`,
      '.gitquire/templates/t.md',
      '',
    ].join('\0');
    expect(parseRawDiff(raw)).toEqual([
      {
        status: 'modified',
        fromPath: 'notes/page.md',
        toPath: 'notes/page.md',
        fromBlob: a,
        toBlob: b,
      },
      { status: 'renamed', fromPath: 'old.md', toPath: 'moved/new.md', fromBlob: a, toBlob: b },
    ]);
  });
});

describe('collectGitMoveLinkWork', () => {
  function repo(): string {
    const dir = mkdtempSync(join(tmpdir(), 'gq-git-heading-collect-'));
    roots.push(dir);
    git(['init', '--quiet', '--initial-branch=main'], dir);
    return dir;
  }

  test('reads both sides of a page renamed and edited in one commit', async () => {
    const dir = repo();
    write(dir, 'docs/old-name.md', `${GUIDE}\nMore lines so the rename is detected.\n`);
    git(['add', '-A'], dir);
    git(['commit', '--quiet', '-m', 'one'], dir);
    const oldHead = git(['rev-parse', 'HEAD'], dir);
    git(['mv', 'docs/old-name.md', 'docs/new-name.md'], dir);
    write(dir, 'docs/new-name.md', `${GUIDE_RENAMED}\nMore lines so the rename is detected.\n`);
    git(['add', '-A'], dir);
    git(['commit', '--quiet', '-m', 'two'], dir);
    const newHead = git(['rev-parse', 'HEAD'], dir);

    const work = await collectGitMoveLinkWork({ contentDir: join(dir, 'docs'), oldHead, newHead });
    expect(work.headingRenames).toEqual([
      {
        docName: 'new-name',
        renames: [{ fromSlug: 'setup', toSlug: 'installation', toText: 'Installation' }],
      },
    ]);
  });

  test('compares at most the page limit', async () => {
    const dir = repo();
    for (const name of ['a', 'b', 'c']) write(dir, `${name}.md`, GUIDE);
    git(['add', '-A'], dir);
    git(['commit', '--quiet', '-m', 'one'], dir);
    const oldHead = git(['rev-parse', 'HEAD'], dir);
    for (const name of ['a', 'b', 'c']) write(dir, `${name}.md`, GUIDE_RENAMED);
    git(['add', '-A'], dir);
    git(['commit', '--quiet', '-m', 'two'], dir);
    const newHead = git(['rev-parse', 'HEAD'], dir);

    const all = await collectGitMoveLinkWork({ contentDir: dir, oldHead, newHead });
    expect(all.headingRenames.map((entry) => entry.docName)).toEqual(['a', 'b', 'c']);
    const capped = await collectGitMoveLinkWork({
      contentDir: dir,
      oldHead,
      newHead,
      pageLimit: 2,
    });
    expect(capped.headingRenames).toHaveLength(2);
  });
});

describe('applyGitMoveLinkWork', () => {
  const setup = { fromSlug: 'setup', toSlug: 'installation', toText: 'Installation' };

  test('skips a page whose rewrite touches a page in conflict and commits the rest once', async () => {
    const committed: Array<ReadonlyArray<{ docName: string; subject: string }>> = [];
    const rewriter: GitMoveLinkRewriter = {
      performHeadingRename: async (rename, options) => {
        expect(options).toEqual({ includeSourcePage: true, origin: 'git' });
        if (rename.docName === 'blocked') throw new DocInConflictError({ file: 'x.md' });
        return {
          rewrittenDocs: [
            { docName: rename.docName, rewrites: 1 },
            { docName: 'hub', rewrites: 1 },
          ],
        };
      },
      commitLinkRewrites: async (entries) => {
        committed.push(entries);
      },
    };
    const outcome = await applyGitMoveLinkWork(
      {
        headingRenames: [
          { docName: 'blocked', renames: [setup] },
          { docName: 'a', renames: [setup] },
          { docName: 'b', renames: [setup] },
        ],
      },
      rewriter,
    );
    expect(outcome.skippedInConflict).toEqual(['blocked']);
    expect(outcome.rewrittenDocs).toEqual(['a', 'b', 'hub']);
    expect(committed).toHaveLength(1);
    expect(
      committed[0]?.every((entry) => entry.subject === GIT_HEADING_RENAMES_COMBINED_SUBJECT),
    ).toBe(true);
  });

  test('stops between pages when asked and commits what it already rewrote', async () => {
    const committed: string[][] = [];
    let stopping = false;
    const outcome = await applyGitMoveLinkWork(
      {
        headingRenames: [
          { docName: 'a', renames: [setup] },
          { docName: 'b', renames: [setup] },
        ],
      },
      {
        performHeadingRename: async (rename) => {
          stopping = true;
          return { rewrittenDocs: [{ docName: rename.docName, rewrites: 1 }] };
        },
        commitLinkRewrites: async (entries) => {
          committed.push(entries.map((entry) => entry.docName));
        },
      },
      () => stopping,
    );
    expect(outcome.rewrittenDocs).toEqual(['a']);
    expect(committed).toEqual([['a']]);
  });

  test('makes no commit when nothing needed rewriting', async () => {
    let commits = 0;
    const outcome = await applyGitMoveLinkWork(
      { headingRenames: [{ docName: 'a', renames: [setup] }] },
      {
        performHeadingRename: async () => ({ rewrittenDocs: [] }),
        commitLinkRewrites: async () => {
          commits++;
        },
      },
    );
    expect(outcome.subject).toBeNull();
    expect(commits).toBe(0);
  });
});

describe('links follow heading renames that arrive through Git', () => {
  test('a pulled heading rename rewrites links in other pages and the page itself, pushed back in one commit', async () => {
    const wiki = wikiWithRemote('off');
    const server = await boot(wiki);
    pushFromSender(wiki, { 'guide.md': GUIDE_RENAMED }, 'Rename the setup heading');
    const before = originCommitCount(wiki);

    expect(await pullNow(server)).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(read(wiki, 'other.md')).toBe(OTHER_FIXED);
    expect(read(wiki, 'guide.md')).toBe(GUIDE_FIXED);
    const history = await readShadowLog(wiki.project, 'other.md', 10);
    expect(
      history.commits
        .filter((commit) => commit.writerId === GQ_GENERATOR_WRITER.id)
        .map((commit) => commit.message),
    ).toEqual(['Renamed guide#setup → #installation in Git']);

    await server.syncEngine?.pushOnce();
    expect(originCommitCount(wiki)).toBe(before + 1);
    expect(git(['diff', '--name-only', 'main~1', 'main'], wiki.origin).split('\n').sort()).toEqual([
      'guide.md',
      'other.md',
    ]);
    expect(git(['show', 'main:other.md'], wiki.origin)).toBe(OTHER_FIXED.trim());
  }, 60_000);

  test('a push that already fixed its links leaves nothing to commit', async () => {
    const wiki = wikiWithRemote('off');
    const server = await boot(wiki);
    pushFromSender(
      wiki,
      { 'guide.md': GUIDE_FIXED, 'other.md': OTHER_FIXED },
      'Rename the setup heading and fix links',
    );
    const before = originCommitCount(wiki);

    expect(await pullNow(server)).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(read(wiki, 'other.md')).toBe(OTHER_FIXED);
    expect(git(['status', '--porcelain'], wiki.project)).toBe('');
    await server.syncEngine?.pushOnce();
    expect(originCommitCount(wiki)).toBe(before);
  }, 60_000);

  test('a heading renamed locally is not taken for a Git rename when a pull merges other changes', async () => {
    const wiki = wikiWithRemote('full');
    const server = await boot(wiki);
    write(wiki.project, 'guide.md', GUIDE_RENAMED);
    pushFromSender(wiki, { 'notes.md': '# Notes\n\nNew page.\n' }, 'Add notes');

    expect(await pullNow(server, 'sync')).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(git(['log', '-1', '--format=%s', 'HEAD^1'], wiki.project)).toBe(
      'Auto-save: interim before merge',
    );
    expect(read(wiki, 'guide.md')).toBe(GUIDE_RENAMED);
    expect(read(wiki, 'other.md')).toBe(OTHER);
    const history = await readShadowLog(wiki.project, 'other.md', 10);
    expect(history.commits.some((commit) => commit.writerId === GQ_GENERATOR_WRITER.id)).toBe(
      false,
    );
  }, 60_000);

  test('an incoming heading rename merged over local edits is still followed', async () => {
    const wiki = wikiWithRemote('full');
    const server = await boot(wiki);
    write(wiki.project, 'local.md', '# Local\n\nUnsaved work.\n');
    pushFromSender(wiki, { 'guide.md': GUIDE_RENAMED }, 'Rename the setup heading');

    expect(await pullNow(server, 'sync')).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(git(['log', '-1', '--format=%s', 'HEAD^1'], wiki.project)).toBe(
      'Auto-save: interim before merge',
    );
    expect(read(wiki, 'other.md')).toBe(OTHER_FIXED);
    expect(read(wiki, 'guide.md')).toBe(GUIDE_FIXED);
  }, 60_000);

  test('pull-only wikis leave the links alone', async () => {
    const wiki = wikiWithRemote('follow');
    const server = await boot(wiki);
    pushFromSender(wiki, { 'guide.md': GUIDE_RENAMED }, 'Rename the setup heading');
    const target = git(['rev-parse', 'main'], wiki.origin);

    await pullNow(server);
    await waitFor(() => git(['rev-parse', 'HEAD'], wiki.project) === target);
    await server.settleGitMoveLinks();

    expect(read(wiki, 'guide.md')).toBe(GUIDE_RENAMED);
    expect(read(wiki, 'other.md')).toBe(OTHER);
  }, 60_000);

  test('a heading rename pulled by hand is followed and a branch switch is not', async () => {
    const wiki = wikiWithRemote('off');
    git(['checkout', '--quiet', '-b', 'renamed'], wiki.project);
    write(wiki.project, 'guide.md', GUIDE_RENAMED);
    git(['commit', '--quiet', '-am', 'rename on a branch'], wiki.project);
    git(['checkout', '--quiet', 'main'], wiki.project);
    const server = await boot(wiki);

    await server.runGitMove(async () => {
      git(['checkout', '--quiet', 'renamed'], wiki.project);
    });
    await server.settleGitMoveLinks();
    expect(read(wiki, 'guide.md')).toBe(GUIDE_RENAMED);
    expect(read(wiki, 'other.md')).toBe(OTHER);

    await server.runGitMove(async () => {
      git(['checkout', '--quiet', 'main'], wiki.project);
    });
    pushFromSender(wiki, { 'guide.md': GUIDE_RENAMED }, 'Rename the setup heading');
    await server.runGitMove(async () => {
      git(['pull', '--quiet', '--ff-only', 'origin', 'main'], wiki.project);
    });
    await server.settleGitMoveLinks();
    expect(read(wiki, 'other.md')).toBe(OTHER_FIXED);
    expect(read(wiki, 'guide.md')).toBe(GUIDE_FIXED);
  }, 60_000);

  test('a rename whose links reach a page in conflict is skipped', async () => {
    const wiki = wikiWithRemote('off');
    const server = await boot(wiki);
    server.conflicts.raise({
      kind: 'working-tree',
      file: 'other.md',
      theirsSha: git(['rev-parse', 'HEAD:other.md'], wiki.project),
    });
    pushFromSender(wiki, { 'guide.md': GUIDE_RENAMED }, 'Rename the setup heading');

    await server.runGitMove(async () => {
      git(['pull', '--quiet', '--ff-only', 'origin', 'main'], wiki.project);
    });
    await server.settleGitMoveLinks();

    expect(read(wiki, 'guide.md')).toBe(GUIDE_RENAMED);
    expect(read(wiki, 'other.md')).toBe(OTHER);
  }, 60_000);

  test('a pull that starts while links are still being rewritten waits for them', async () => {
    const wiki = wikiWithRemote('full');
    const server = await boot(wiki);
    const engine = server.syncEngine;
    if (!engine) throw new Error('no sync engine');
    const target = engine as unknown as {
      commitDirtyContentFilesToHead: (...args: unknown[]) => Promise<void>;
    };
    const snapshot = target.commitDirtyContentFilesToHead.bind(engine);
    vi.spyOn(target, 'commitDirtyContentFilesToHead').mockImplementation(async (...args) => {
      linkStep.events.push('pull-snapshot');
      return snapshot(...args);
    });
    const gate = Promise.withResolvers<void>();
    linkStep.gate = gate.promise;
    pushFromSender(wiki, { 'guide.md': GUIDE_RENAMED }, 'Rename the setup heading');
    expect(await pullNow(server, 'sync')).toBe('succeeded');
    await waitFor(() => linkStep.entered === 1);
    linkStep.events.length = 0;

    pushFromSender(
      wiki,
      { 'guide.md': GUIDE_RENAMED.replace('Text.', 'More text.') },
      'Expand the usage text',
    );
    const second = pullNow(server, 'sync');
    await new Promise((resolve) => setTimeout(resolve, 500));
    gate.resolve();
    expect(await second).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(linkStep.events).toEqual(['links-rewritten', 'pull-snapshot']);
    expect(read(wiki, 'guide.md')).toBe(GUIDE_FIXED.replace('Text.', 'More text.'));
    expect(read(wiki, 'other.md')).toBe(OTHER_FIXED);
  }, 60_000);
});
