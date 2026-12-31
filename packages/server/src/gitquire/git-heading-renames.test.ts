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
import { headingRenameCommitSubject } from '../managed-rename-rewrite.ts';
import { createServer, type ServerInstance } from '../server-factory.ts';
import { GQ_GENERATOR_WRITER } from '../shadow-repo.ts';
import {
  applyGitMoveLinkWork,
  collectGitMoveLinkWork,
  GIT_HEADING_RENAMES_COMBINED_SUBJECT,
  GIT_LINK_REWRITES_COMBINED_SUBJECT,
  GIT_PAGE_RENAMES_COMBINED_SUBJECT,
  type GitMoveLinkRewriter,
  listGitContentMoves,
  parseRawDiff,
} from './git-heading-renames.ts';

const linkStep = vi.hoisted(() => ({
  gate: null as Promise<void> | null,
  entered: 0,
  events: [] as string[],
  stopWhen: null as (() => boolean) | null,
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
      const [work, rewriter, shouldStop = () => false] = args;
      const stopWhen = linkStep.stopWhen;
      const outcome = await actual.applyGitMoveLinkWork(
        work,
        rewriter,
        stopWhen === null ? shouldStop : () => shouldStop() || stopWhen(),
      );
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
  linkStep.stopWhen = null;
  for (const server of servers.splice(0)) await server.destroy();
  loggerFactory.reset();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const GUIDE =
  '# Guide\n\n## Setup\n\nSee [[#setup]] above.\n\n## Usage\n\nText.\n\nRun the tool from the project folder and read its report in the terminal.\nEach run also writes a short summary next to the input files, so keep them together.\n';
const GUIDE_RENAMED = GUIDE.replace('## Setup', '## Installation');
const OTHER = '# Other\n\nRead [[guide#setup]] and [the steps](guide.md#setup).\n';
const OTHER_FIXED =
  '# Other\n\nRead [[guide#installation]] and [the steps](guide.md#installation).\n';
const GUIDE_FIXED = GUIDE_RENAMED.replace('[[#setup]]', '[[#installation]]');
const OTHER_AFTER_MOVE =
  '# Other\n\nRead [[manual#setup|guide#setup]] and [the steps](manual.md#setup).\n';
const OTHER_AFTER_MOVE_AND_HEADING =
  '# Other\n\nRead [[manual#installation|guide#setup]] and [the steps](manual.md#installation).\n';
const HUB_AFTER_MOVE =
  '# Hub\n\n[[archive/notes/a|notes/a]], [[b]], [A](archive/notes/a.md) and [B](archive/notes/b.md#b).\n';
const NOTE_A_AFTER_MOVE =
  '# A\n\nSee [B](b.md), [the guide](../../guide.md#setup) and ![pic](../../pic.png).\n';
const NOTE_B_AFTER_MOVE = '# B\n\nBack to [[archive/notes/a|notes/a]].\n';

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

function pushFromSender(
  wiki: Wiki,
  files: Record<string, string>,
  message: string,
  moves: ReadonlyArray<readonly [string, string]> = [],
): void {
  for (const [from, to] of moves) {
    mkdirSync(dirname(join(wiki.sender, to)), { recursive: true });
    git(['mv', from, to], wiki.sender);
  }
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
      `:100644 100644 ${a} ${b} R093`,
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
    expect(parseRawDiff(raw).changedPages).toEqual([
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

  test('takes a pair below the similarity bar for a deleted and an added page', () => {
    const raw = [
      `:100644 100644 ${a} ${b} R089`,
      'standup-2026-12-01.md',
      'standup-2026-12-08.md',
      `:100644 100644 ${a} ${b} R`,
      'x.md',
      'y.md',
      `:100644 100644 ${a} ${b} M`,
      'page.md',
      '',
    ].join('\0');
    expect(parseRawDiff(raw)).toEqual({
      changedPages: [
        { status: 'modified', fromPath: 'page.md', toPath: 'page.md', fromBlob: a, toBlob: b },
      ],
      pageRenames: [],
    });
  });

  test('lists every renamed page, also pure renames, but no renamed assets', () => {
    const raw = [
      `:100644 100644 ${a} ${a} R100`,
      'notes/a.md',
      'archive/a.md',
      `:100644 100644 ${a} ${b} R090`,
      'b.mdx',
      'c.mdx',
      `:100644 100644 ${a} ${a} R100`,
      'pic.png',
      'img/pic.png',
      `:100644 100644 ${a} ${a} R100`,
      'c.md',
      '.hidden/c.md',
      '',
    ].join('\0');
    expect(parseRawDiff(raw)).toEqual({
      changedPages: [
        { status: 'renamed', fromPath: 'b.mdx', toPath: 'c.mdx', fromBlob: a, toBlob: b },
      ],
      pageRenames: [
        { fromDocName: 'notes/a', toDocName: 'archive/a' },
        { fromDocName: 'b', toDocName: 'c' },
      ],
    });
  });
});

describe('listGitContentMoves', () => {
  test('lists moved pages by name and other files by path, inside the content folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gq-git-content-moves-'));
    roots.push(dir);
    git(['init', '--quiet', '--initial-branch=main'], dir);
    write(dir, 'docs/notes/a.md', GUIDE);
    write(dir, 'docs/photos/one.png', 'pixels of the first picture\n');
    write(dir, 'docs/kept.md', '# Kept\n');
    git(['add', '-A'], dir);
    git(['commit', '--quiet', '-m', 'one'], dir);
    const oldHead = git(['rev-parse', 'HEAD'], dir);
    git(['mv', 'docs/notes', 'docs/archive'], dir);
    git(['mv', 'docs/photos', 'docs/pictures'], dir);
    write(dir, 'docs/kept.md', '# Kept and edited\n');
    git(['add', '-A'], dir);
    git(['commit', '--quiet', '-m', 'two'], dir);
    const newHead = git(['rev-parse', 'HEAD'], dir);

    expect(await listGitContentMoves(join(dir, 'docs'), oldHead, newHead)).toEqual([
      { kind: 'page', from: 'notes/a', to: 'archive/a' },
      { kind: 'file', from: 'photos/one.png', to: 'pictures/one.png' },
    ]);
    expect(await listGitContentMoves(dir, newHead, newHead)).toEqual([]);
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

  test('collects renamed pages and leaves a move above the page limit alone', async () => {
    const dir = repo();
    for (const name of ['a', 'b']) write(dir, `notes/${name}.md`, GUIDE);
    git(['add', '-A'], dir);
    git(['commit', '--quiet', '-m', 'one'], dir);
    const oldHead = git(['rev-parse', 'HEAD'], dir);
    git(['mv', 'notes', 'archive'], dir);
    git(['commit', '--quiet', '-m', 'two'], dir);
    const newHead = git(['rev-parse', 'HEAD'], dir);

    const all = await collectGitMoveLinkWork({ contentDir: dir, oldHead, newHead });
    expect(all).toEqual({
      pageRenames: [
        { fromDocName: 'notes/a', toDocName: 'archive/a' },
        { fromDocName: 'notes/b', toDocName: 'archive/b' },
      ],
      headingRenames: [],
    });
    const capped = await collectGitMoveLinkWork({
      contentDir: dir,
      oldHead,
      newHead,
      pageLimit: 1,
    });
    expect(capped.pageRenames).toEqual([]);
  });
});

describe('applyGitMoveLinkWork', () => {
  const setup = { fromSlug: 'setup', toSlug: 'installation', toText: 'Installation' };
  const noPageRenames: GitMoveLinkRewriter['performPageRenames'] = async () => ({
    appliedRenames: [],
    rewrittenDocs: [],
    skippedInConflict: [],
  });

  test('rewrites moved pages before renamed headings and commits both once', async () => {
    const calls: string[] = [];
    const committed: Array<ReadonlyArray<{ docName: string; subject: string }>> = [];
    const outcome = await applyGitMoveLinkWork(
      {
        pageRenames: [{ fromDocName: 'guide', toDocName: 'manual' }],
        headingRenames: [{ docName: 'manual', renames: [setup] }],
      },
      {
        performPageRenames: async (renames) => {
          calls.push(`pages ${renames.map((r) => r.toDocName).join()}`);
          return {
            appliedRenames: [...renames],
            rewrittenDocs: [{ docName: 'other', rewrites: 1 }],
            skippedInConflict: ['x'],
          };
        },
        performHeadingRename: async (rename) => {
          calls.push(`heading ${rename.docName}`);
          return { rewrittenDocs: [{ docName: 'manual', rewrites: 1 }] };
        },
        commitLinkRewrites: async (entries) => {
          committed.push(entries);
        },
      },
    );
    expect(calls).toEqual(['pages manual', 'heading manual']);
    expect(outcome.skippedInConflict).toEqual(['x']);
    expect(outcome.subject).toBe(GIT_LINK_REWRITES_COMBINED_SUBJECT);
    expect(committed).toEqual([
      [
        { docName: 'manual', subject: GIT_LINK_REWRITES_COMBINED_SUBJECT },
        { docName: 'other', subject: GIT_LINK_REWRITES_COMBINED_SUBJECT },
      ],
    ]);
  });

  test('names only the moved pages whose links were rewritten in the commit subject', async () => {
    const committed: string[] = [];
    const outcome = await applyGitMoveLinkWork(
      {
        pageRenames: [
          { fromDocName: 'guide', toDocName: 'manual' },
          { fromDocName: 'a', toDocName: 'b' },
          { fromDocName: 'b', toDocName: 'a' },
        ],
        headingRenames: [],
      },
      {
        performPageRenames: async (renames) => ({
          appliedRenames: renames.filter((rename) => rename.fromDocName === 'guide'),
          rewrittenDocs: [{ docName: 'other', rewrites: 1 }],
          skippedInConflict: [],
        }),
        performHeadingRename: async () => ({ rewrittenDocs: [] }),
        commitLinkRewrites: async (entries) => {
          committed.push(...entries.map((entry) => entry.subject));
        },
      },
    );
    expect(outcome.subject).toBe('Update links to guide → manual moved in Git');
    expect(committed).toEqual(['Update links to guide → manual moved in Git']);
  });

  test('skips a page whose rewrite touches a page in conflict and commits the rest once', async () => {
    const committed: Array<ReadonlyArray<{ docName: string; subject: string }>> = [];
    const rewriter: GitMoveLinkRewriter = {
      performPageRenames: noPageRenames,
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
        pageRenames: [],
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

  test('records the moved pages as failed when their rewrite throws and still follows headings', async () => {
    const committed: Array<ReadonlyArray<{ docName: string; subject: string }>> = [];
    const outcome = await applyGitMoveLinkWork(
      {
        pageRenames: [
          { fromDocName: 'guide', toDocName: 'manual' },
          { fromDocName: 'notes/a', toDocName: 'archive/a' },
        ],
        headingRenames: [{ docName: 'manual', renames: [setup] }],
      },
      {
        performPageRenames: async () => {
          throw new Error('disk full');
        },
        performHeadingRename: async () => ({
          rewrittenDocs: [{ docName: 'other', rewrites: 1 }],
        }),
        commitLinkRewrites: async (entries) => {
          committed.push(entries);
        },
      },
    );
    expect(outcome.failed).toEqual(['manual', 'archive/a']);
    expect(outcome.skippedInConflict).toEqual([]);
    expect(outcome.rewrittenDocs).toEqual(['other']);
    expect(outcome.subject).toBe(
      headingRenameCommitSubject({ docName: 'manual', renames: [setup] }, 'git'),
    );
    expect(committed).toEqual([[{ docName: 'other', subject: outcome.subject }]]);
  });

  test('stops between pages when asked and commits what it already rewrote', async () => {
    const committed: string[][] = [];
    let stopping = false;
    const outcome = await applyGitMoveLinkWork(
      {
        pageRenames: [],
        headingRenames: [
          { docName: 'a', renames: [setup] },
          { docName: 'b', renames: [setup] },
        ],
      },
      {
        performPageRenames: noPageRenames,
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

  test('hands the stop check to the page rewrite and commits the pages it rewrote before stopping', async () => {
    const committed: string[][] = [];
    let stopping = false;
    let stopSeenByPages = false;
    const outcome = await applyGitMoveLinkWork(
      {
        pageRenames: [{ fromDocName: 'guide', toDocName: 'manual' }],
        headingRenames: [{ docName: 'manual', renames: [setup] }],
      },
      {
        performPageRenames: async (renames, shouldStop) => {
          stopping = true;
          stopSeenByPages = shouldStop();
          return {
            appliedRenames: [...renames],
            rewrittenDocs: [{ docName: 'other', rewrites: 1 }],
            skippedInConflict: [],
          };
        },
        performHeadingRename: async () => {
          throw new Error('should not run after the stop');
        },
        commitLinkRewrites: async (entries) => {
          committed.push(entries.map((entry) => entry.docName));
        },
      },
      () => stopping,
    );
    expect(stopSeenByPages).toBe(true);
    expect(outcome.rewrittenDocs).toEqual(['other']);
    expect(outcome.subject).toBe('Update links to guide → manual moved in Git');
    expect(committed).toEqual([['other']]);
  });

  test('makes no commit when nothing needed rewriting', async () => {
    let commits = 0;
    const outcome = await applyGitMoveLinkWork(
      { pageRenames: [], headingRenames: [{ docName: 'a', renames: [setup] }] },
      {
        performPageRenames: noPageRenames,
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

const NOTE_A = '# A\n\nSee [B](b.md), [the guide](../guide.md#setup) and ![pic](../pic.png).\n';
const NOTE_B = '# B\n\nBack to [[notes/a]].\n';
const HUB = '# Hub\n\n[[notes/a]], [[b]], [A](notes/a.md) and [B](notes/b.md#b).\n';

function generatorMessages(wiki: Wiki, relPath: string): Promise<string[]> {
  return readShadowLog(wiki.project, relPath, 10).then((history) =>
    history.commits
      .filter((commit) => commit.writerId === GQ_GENERATOR_WRITER.id)
      .map((commit) => commit.message),
  );
}

describe('links follow pages that Git renamed or moved', () => {
  test('a pulled page rename rewrites links in other pages, pushed back in one commit', async () => {
    const wiki = wikiWithRemote('off');
    const server = await boot(wiki);
    pushFromSender(wiki, {}, 'Rename the guide', [['guide.md', 'manual.md']]);
    const before = originCommitCount(wiki);

    expect(await pullNow(server)).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(read(wiki, 'other.md')).toBe(OTHER_AFTER_MOVE);
    expect(read(wiki, 'manual.md')).toBe(GUIDE);
    expect(await generatorMessages(wiki, 'other.md')).toEqual([
      'Update links to guide → manual moved in Git',
    ]);
    await server.syncEngine?.pushOnce();
    expect(originCommitCount(wiki)).toBe(before + 1);
    expect(git(['diff', '--name-only', 'main~1', 'main'], wiki.origin)).toBe('other.md');
  }, 60_000);

  test('a page renamed and its heading renamed in one push are both followed', async () => {
    const wiki = wikiWithRemote('off');
    const server = await boot(wiki);
    pushFromSender(wiki, { 'manual.md': GUIDE_RENAMED }, 'Rename the guide and a heading', [
      ['guide.md', 'manual.md'],
    ]);
    const before = originCommitCount(wiki);

    expect(await pullNow(server)).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(read(wiki, 'other.md')).toBe(OTHER_AFTER_MOVE_AND_HEADING);
    expect(read(wiki, 'manual.md')).toBe(GUIDE_FIXED);
    await server.syncEngine?.pushOnce();
    expect(originCommitCount(wiki)).toBe(before + 1);
    expect(await generatorMessages(wiki, 'other.md')).toEqual([GIT_LINK_REWRITES_COMBINED_SUBJECT]);
  }, 60_000);

  test('a push that already fixed the links to a moved page leaves nothing to commit', async () => {
    const wiki = wikiWithRemote('off');
    const server = await boot(wiki);
    pushFromSender(wiki, { 'other.md': OTHER_AFTER_MOVE }, 'Rename the guide and fix links', [
      ['guide.md', 'manual.md'],
    ]);
    const before = originCommitCount(wiki);

    expect(await pullNow(server)).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(read(wiki, 'other.md')).toBe(OTHER_AFTER_MOVE);
    expect(git(['status', '--porcelain'], wiki.project)).toBe('');
    await server.syncEngine?.pushOnce();
    expect(originCommitCount(wiki)).toBe(before);
  }, 60_000);

  test('pull-only wikis leave links to moved pages alone', async () => {
    const wiki = wikiWithRemote('follow');
    const server = await boot(wiki);
    pushFromSender(wiki, {}, 'Rename the guide', [['guide.md', 'manual.md']]);
    const target = git(['rev-parse', 'main'], wiki.origin);

    await pullNow(server);
    await waitFor(() => git(['rev-parse', 'HEAD'], wiki.project) === target);
    await server.settleGitMoveLinks();

    expect(read(wiki, 'other.md')).toBe(OTHER);
  }, 60_000);

  test('a page in conflict that links to a moved page is skipped and the other links are still rewritten', async () => {
    const wiki = wikiWithRemote('off', { 'third.md': OTHER });
    const server = await boot(wiki);
    server.conflicts.raise({
      kind: 'working-tree',
      file: 'other.md',
      theirsSha: git(['rev-parse', 'HEAD:other.md'], wiki.project),
    });
    pushFromSender(wiki, {}, 'Rename the guide', [['guide.md', 'manual.md']]);
    const before = originCommitCount(wiki);

    expect(await pullNow(server)).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(read(wiki, 'other.md')).toBe(OTHER);
    expect(read(wiki, 'third.md')).toBe(OTHER_AFTER_MOVE);
    expect(await generatorMessages(wiki, 'third.md')).toEqual([
      'Update links to guide → manual moved in Git',
    ]);
    server.conflicts.dissolveWorkingTree('other.md');
    await server.syncEngine?.pushOnce();
    expect(originCommitCount(wiki)).toBe(before + 1);
    expect(git(['diff', '--name-only', 'main~1', 'main'], wiki.origin)).toBe('third.md');
  }, 60_000);

  test('a folder move of two pages rewrites links to both and their own relative links', async () => {
    const wiki = wikiWithRemote('off', {
      'notes/a.md': NOTE_A,
      'notes/b.md': NOTE_B,
      'hub.md': HUB,
      'pic.png': 'png',
    });
    const server = await boot(wiki);
    pushFromSender(wiki, {}, 'Archive the notes', [['notes', 'archive/notes']]);
    const before = originCommitCount(wiki);

    expect(await pullNow(server)).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(read(wiki, 'hub.md')).toBe(HUB_AFTER_MOVE);
    expect(read(wiki, 'archive/notes/a.md')).toBe(NOTE_A_AFTER_MOVE);
    expect(read(wiki, 'archive/notes/b.md')).toBe(NOTE_B_AFTER_MOVE);
    expect(await generatorMessages(wiki, 'hub.md')).toEqual([GIT_PAGE_RENAMES_COMBINED_SUBJECT]);
    await server.syncEngine?.pushOnce();
    expect(originCommitCount(wiki)).toBe(before + 1);
  }, 60_000);

  test('the subject names only the moved page whose links were rewritten', async () => {
    const wiki = wikiWithRemote('off', { 'lonely.md': '# Lonely\n\nNo links here.\n' });
    const server = await boot(wiki);
    pushFromSender(wiki, {}, 'Rename the guide and the lonely page', [
      ['guide.md', 'manual.md'],
      ['lonely.md', 'alone.md'],
    ]);

    expect(await pullNow(server)).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(read(wiki, 'other.md')).toBe(OTHER_AFTER_MOVE);
    expect(read(wiki, 'alone.md')).toBe('# Lonely\n\nNo links here.\n');
    expect(await generatorMessages(wiki, 'other.md')).toEqual([
      'Update links to guide → manual moved in Git',
    ]);
  }, 60_000);

  test('a stop during a folder move keeps and commits the pages already rewritten', async () => {
    const wiki = wikiWithRemote('off', {
      'notes/a.md': NOTE_A,
      'notes/b.md': NOTE_B,
      'hub.md': HUB,
      'pic.png': 'png',
    });
    const server = await boot(wiki);
    linkStep.stopWhen = () => read(wiki, 'archive/notes/a.md') !== NOTE_A;
    pushFromSender(wiki, {}, 'Archive the notes', [['notes', 'archive/notes']]);

    expect(await pullNow(server)).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(read(wiki, 'archive/notes/a.md')).toBe(NOTE_A_AFTER_MOVE);
    expect(read(wiki, 'archive/notes/b.md')).toBe(NOTE_B);
    expect(read(wiki, 'hub.md')).toBe(HUB);
    expect(await generatorMessages(wiki, 'archive/notes/a.md')).toEqual([
      'Update links to notes/a → archive/notes/a moved in Git',
    ]);
  }, 60_000);

  test('swapping two pages in Git leaves the links to both alone', async () => {
    const wiki = wikiWithRemote('off', {
      'alpha.md': '# Alpha\n\nFirst page.\n',
      'beta.md': '# Beta\n\nSecond page.\n',
      'hub.md': '# Hub\n\n[[alpha]] and [B](beta.md).\n',
    });
    const server = await boot(wiki);
    pushFromSender(wiki, {}, 'Swap alpha and beta', [
      ['alpha.md', 'swap.md'],
      ['beta.md', 'alpha.md'],
      ['swap.md', 'beta.md'],
    ]);

    expect(await pullNow(server)).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(read(wiki, 'alpha.md')).toBe('# Beta\n\nSecond page.\n');
    expect(read(wiki, 'hub.md')).toBe('# Hub\n\n[[alpha]] and [B](beta.md).\n');
    expect(await generatorMessages(wiki, 'hub.md')).toEqual([]);
    expect(git(['status', '--porcelain'], wiki.project)).toBe('');
  }, 60_000);

  test('a page renamed while a new page takes its old name leaves the links alone', async () => {
    const wiki = wikiWithRemote('off');
    const server = await boot(wiki);
    pushFromSender(wiki, { 'guide.md': '# Guide\n\nA new guide.\n' }, 'Replace the guide', [
      ['guide.md', 'manual.md'],
    ]);

    expect(await pullNow(server)).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(read(wiki, 'manual.md')).toBe(GUIDE);
    expect(read(wiki, 'other.md')).toBe(OTHER);
    expect(await generatorMessages(wiki, 'other.md')).toEqual([]);
    expect(git(['status', '--porcelain'], wiki.project)).toBe('');
  }, 60_000);

  test('a deleted page and a template-similar new page pulled together leave the links alone', async () => {
    const standup = (date: string, yesterday: string): string =>
      `---\ntype: standup\ndate: ${date}\n---\n# Standup ${date}\n\n## Yesterday\n\n- ${yesterday}\n\n## Today\n\n- Review PRs\n\n## Blockers\n\n- None\n`;
    const hub = '# Hub\n\n[[standup-2026-12-01]] and [notes](standup-2026-12-01.md#today).\n';
    const wiki = wikiWithRemote('off', {
      'standup-2026-12-01.md': standup('2026-12-01', 'Fixed the login bug'),
      'hub.md': hub,
    });
    const server = await boot(wiki);
    const oldHead = git(['rev-parse', 'HEAD'], wiki.project);
    git(['rm', '--quiet', 'standup-2026-12-01.md'], wiki.sender);
    git(['commit', '--quiet', '-m', 'Drop the old standup'], wiki.sender);
    pushFromSender(
      wiki,
      { 'standup-2026-12-08.md': standup('2026-12-08', 'Wrote the release notes') },
      'Add this week standup',
    );
    expect(git(['diff', '--name-status', '-M', oldHead, 'main'], wiki.origin)).toMatch(
      /^R\d+\tstandup-2026-12-01\.md\tstandup-2026-12-08\.md$/m,
    );

    expect(await pullNow(server)).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(read(wiki, 'hub.md')).toBe(hub);
    expect(await generatorMessages(wiki, 'hub.md')).toEqual([]);
    expect(git(['status', '--porcelain'], wiki.project)).toBe('');
  }, 60_000);

  test('a page moved into a hidden folder leaves the links alone', async () => {
    const wiki = wikiWithRemote('off');
    const server = await boot(wiki);
    pushFromSender(wiki, {}, 'Hide the guide', [['guide.md', '.archive/guide.md']]);

    expect(await pullNow(server)).toBe('succeeded');
    await server.settleGitMoveLinks();

    expect(read(wiki, 'other.md')).toBe(OTHER);
    expect(await generatorMessages(wiki, 'other.md')).toEqual([]);
    expect(git(['status', '--porcelain'], wiki.project)).toBe('');
  }, 60_000);
});
