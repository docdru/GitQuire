import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionUser } from '../access-gate.ts';
import { fileAt, headSha, lastAuthorLogin } from '../drafts/git-ops.ts';
import type { DraftRecord } from '../drafts/model.ts';
import { type DraftRemote, plainGitRemote } from '../drafts/remote.ts';
import { createDraftService, type DraftService } from '../drafts/service.ts';
import { createDraftStore } from '../drafts/store.ts';
import {
  createTestRepos,
  fakeInstances,
  git,
  type TestRepos,
} from '../drafts/test-repo.test-helper.ts';
import { GitHubUnavailableError } from '../github-app.ts';
import { GitHubRequestError, HostRateLimitError } from '../github-pulls.ts';
import { runGitSync } from '../repo-bootstrap.ts';
import type {
  HostComment,
  HostPlacement,
  HostReviewApi,
  HostThread,
  HostThreadRef,
  HostVerdict,
} from './host.ts';
import { verdictMarker } from './host.ts';
import { createReviewService, type ReviewActor, type ReviewService } from './service.ts';
import { createReviewStore, type ReviewStore } from './store.ts';
import { createReviewSync, type ReviewSync } from './sync.ts';
import { createReviewSyncStore } from './sync-store.ts';

const ANNA: SessionUser = { id: 42, login: 'anna', name: 'Anna', avatarUrl: '' };
const anna: ReviewActor = { user: ANNA, agent: false };
const annasAssistant: ReviewActor = { user: ANNA, agent: true };
const BOB: SessionUser = { id: 43, login: 'bob', name: 'Bob', avatarUrl: '' };
const bob: ReviewActor = { user: BOB, agent: false };
const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
const BOT = 'gitquire[bot]';

const PAGE = '# Hello\n\nFirst paragraph.\n\nSecond paragraph\nhas two lines.\n\nThird.\n';

interface FakeHost extends HostReviewApi {
  hostThreads: HostThread[];
  posted: { placement: HostPlacement; body: string }[];
  verdictBodies: string[];
  hostVerdicts: HostVerdict[];
  failNext: Error[];
  calls: string[];
  personReply: (thread: number, login: string, body: string) => HostComment;
}

function fakeHost(kind: 'github' | 'forgejo', diff: () => string | undefined): FakeHost {
  let nextId = 1000;
  const hostThreads: HostThread[] = [];
  const failNext: Error[] = [];
  const calls: string[] = [];
  const stamp = (n: number) => `2026-12-08T10:${String(n % 60).padStart(2, '0')}:00Z`;
  function comment(login: string, body: string, bot = false): HostComment {
    const id = nextId++;
    return {
      id,
      url: `https://host/pull/7#c${id}`,
      login,
      bot,
      body,
      createdAt: stamp(id),
      updatedAt: stamp(id),
    };
  }
  function find(ref: HostThreadRef): HostThread {
    const thread = hostThreads.find(
      (candidate) =>
        candidate.threadId === ref.threadId ||
        candidate.comments.some((entry) => `comment:${entry.id}` === ref.threadId),
    );
    if (thread === undefined) throw new GitHubRequestError(404, 'no thread');
    return thread;
  }
  function gate(name: string): void {
    calls.push(name);
    if (name === 'threads' || name === 'markedReviews') return;
    const error = failNext.shift();
    if (error !== undefined) throw error;
  }
  const host: FakeHost = {
    kind,
    ranges: kind === 'github',
    fileComments: kind === 'github',
    hostTracksThreads: kind === 'github',
    suggestionBlocks: kind === 'github',
    hostThreads,
    posted: [],
    verdictBodies: [],
    hostVerdicts: [],
    failNext,
    calls,
    personReply: (index, login, body) => {
      const added = comment(login, body);
      hostThreads[index]?.comments.push(added);
      return added;
    },
    diff: async () => diff(),
    postThread: async (_pull, placement, body) => {
      gate('postThread');
      host.posted.push({ placement, body });
      const root = comment(BOT, body, true);
      const threadId =
        kind === 'github' ? `PRRT_${root.id}` : `12:${placement.lines?.[1]}:0:${placement.path}`;
      hostThreads.push({
        threadId,
        path: placement.path,
        side: placement.side,
        file: placement.lines === undefined,
        ...(placement.lines === undefined ? {} : { lines: placement.lines }),
        ...(kind === 'github' ? { outdated: false } : {}),
        resolvedBy: null,
        complete: true,
        comments: [root],
      });
      return {
        threadId: kind === 'github' ? `comment:${root.id}` : threadId,
        comment: { id: root.id, url: root.url, updatedAt: root.updatedAt, login: BOT },
      };
    },
    reply: async (_pull, ref, body) => {
      gate('reply');
      const added = comment(BOT, body, true);
      find(ref).comments.push(added);
      return { id: added.id, url: added.url, updatedAt: added.updatedAt, login: BOT };
    },
    edit: async (_pull, ref, id, body) => {
      gate('edit');
      const target = find(ref).comments.find((entry) => entry.id === id);
      if (target === undefined) throw new GitHubRequestError(404, 'gone');
      target.body = body;
      target.updatedAt = stamp(nextId++);
      return { id, url: target.url, updatedAt: target.updatedAt };
    },
    remove: async (_pull, _ref, id) => {
      gate('remove');
      for (const thread of hostThreads) {
        thread.comments = thread.comments.filter((entry) => entry.id !== id);
      }
    },
    ...(kind === 'github'
      ? {
          resolve: async (_pull: number, ref: HostThreadRef, resolved: boolean) => {
            gate('resolve');
            find(ref).resolvedBy = resolved ? 'gitquire' : null;
          },
        }
      : {}),
    postVerdict: async (_pull, body) => {
      gate('postVerdict');
      host.verdictBodies.push(body);
    },
    threads: async () => {
      gate('threads');
      return structuredClone(hostThreads.filter((thread) => thread.comments.length > 0));
    },
    verdicts: async () => structuredClone(host.hostVerdicts),
    markedReviews: async () => {
      gate('markedReviews');
      return host.verdictBodies.map((body) => ({ login: BOT, bot: true, body }));
    },
  };
  return host;
}

let repos: TestRepos;
let instances: ReturnType<typeof fakeInstances>;
let drafts: DraftService;
let store: ReviewStore;
let reviews: ReviewService;
let sync: ReviewSync | undefined;
let host: FakeHost | undefined;
let clock: number;
let opened: number;
let diffOverride: string | undefined;

function draftDir(slug: string): string {
  return instances.dir(slug);
}

function setup(kind: 'github' | 'forgejo' | 'git'): void {
  repos = createTestRepos({ 'hello.md': '# Hello\n\nFirst paragraph.\n', 'other.md': '# Other\n' });
  instances = fakeInstances(repos);
  opened = 0;
  diffOverride = undefined;
  host =
    kind === 'git'
      ? undefined
      : fakeHost(kind, () => {
          if (diffOverride !== undefined) return diffOverride;
          const draft = drafts.list().find((entry) => entry.status !== 'published');
          if (draft === undefined) return undefined;
          const record = drafts.get(draft.slug);
          return git(['diff', record?.baseSha ?? 'HEAD', 'HEAD'], draftDir(draft.slug));
        });
  const plain = plainGitRemote(repos.live, runGitSync, () => ({}));
  const remote: DraftRemote =
    host === undefined
      ? plain
      : {
          ...plain,
          kind,
          reviews: host,
          openReview: async () => {
            opened++;
            return 7;
          },
        };
  drafts = createDraftService({
    projectDir: repos.live,
    store: createDraftStore(join(repos.root, 'drafts.json')),
    instances,
    remote,
    runGit: runGitSync,
    authEnv: () => ({}),
    baseBranch: async () => 'main',
    log: silentLog,
  });
  store = createReviewStore(join(repos.root, 'reviews.json'));
  clock = Date.parse('2026-12-08T12:00:00Z');
  rebuildSync();
}

function rebuildSync(): void {
  sync?.stop();
  sync = createReviewSync({
    drafts,
    openSlugs: () => drafts.list().map((draft) => draft.slug),
    store,
    syncStore: createReviewSyncStore(join(repos.root, 'review-sync.json')),
    api: host,
    remoteHead: async (branch) => {
      const draft = drafts.list().find((entry) => entry.branch === branch);
      return draft === undefined ? undefined : headSha(runGitSync, draftDir(draft.slug));
    },
    openPull: (slug) => drafts.ensurePull(slug),
    pushDraft: (slug) => drafts.pushDraft(slug),
    localHead: (slug) => headSha(runGitSync, draftDir(slug)),
    fileAt: (slug, sha, path) => fileAt(runGitSync, draftDir(slug), sha, path),
    committedBy: (slug, from, to, path) =>
      lastAuthorLogin(runGitSync, draftDir(slug), from, to, path),
    log: silentLog,
    now: () => clock,
    debounceMs: 60_000,
    backoffMs: [1000, 5000],
  });
  reviews = createReviewService({
    drafts,
    store,
    draftDir,
    runGit: runGitSync,
    log: silentLog,
    mirror: mirror(),
  });
}

async function runThenForget(slug: string): Promise<() => void> {
  const restore = snapshotStores();
  await mirror().run(slug);
  return restore;
}

function restartAfterCrash(snapshot: () => void): void {
  snapshot();
  store = createReviewStore(join(repos.root, 'reviews.json'));
  rebuildSync();
}

function snapshotStores(): () => void {
  const files = ['reviews.json', 'review-sync.json'].map((name) => join(repos.root, name));
  const kept = files.filter((file) => existsSync(file));
  for (const file of kept) copyFileSync(file, `${file}.before`);
  return () => {
    for (const file of files) {
      if (kept.includes(file)) copyFileSync(`${file}.before`, file);
      else rmSync(file, { force: true });
    }
  };
}

function commitInDraft(slug: string, content: string): string {
  const dir = draftDir(slug);
  writeFileSync(join(dir, 'hello.md'), content);
  git(['add', '-A'], dir);
  git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'edit'], dir);
  return git(['rev-parse', 'HEAD'], dir).trim();
}

function commitOnHost(slug: string, content: string, email: string): void {
  const dir = draftDir(slug);
  writeFileSync(join(dir, 'hello.md'), content);
  git(['-c', 'user.name=C', '-c', `user.email=${email}`, 'commit', '-qam', 'Update hello.md'], dir);
}

async function draftWithPage(): Promise<string> {
  const draft = await drafts.create(ANNA, 'Plan');
  await instances.ensure(draft);
  commitInDraft(draft.slug, PAGE);
  return draft.slug;
}

function comment(slug: string, quote: string, body: string) {
  return reviews.createThread(slug, anna, {
    path: 'hello.md',
    anchor: { quote, prefix: '', suffix: '', side: 'new' },
    body,
  });
}

function mirror(): ReviewSync {
  if (sync === undefined) throw new Error('no sync');
  return sync;
}

afterEach(() => {
  sync?.stop();
  sync = undefined;
  repos.cleanup();
});

describe('review mirror on GitHub', () => {
  beforeEach(() => {
    setup('github');
  });

  it('opens the pull request for the first comment and posts it on the paragraph lines', async () => {
    const slug = await draftWithPage();
    const thread = comment(slug, 'has two', 'Too long?');
    expect(thread.host).toEqual({ threadId: '', pull: 0, synced: 'pending' });
    await mirror().run(slug);
    expect(opened).toBe(1);
    expect(drafts.get(slug)?.pull).toBe(7);
    expect(host?.posted).toHaveLength(1);
    expect(host?.posted[0]?.placement).toMatchObject({
      path: 'hello.md',
      side: 'new',
      lines: [5, 6],
    });
    expect(host?.posted[0]?.body).toBe(
      `**@anna** (via GitQuire):\n\nToo long?\n\n<!-- gq:${thread.id} --><!-- gq:${thread.comments[0]?.id} -->`,
    );
    const stored = store.thread(slug, thread.id);
    expect(stored?.host).toEqual({
      threadId: host?.hostThreads[0]?.threadId,
      pull: 7,
      synced: 'yes',
    });
    expect(stored?.comments).toHaveLength(1);
    expect(stored?.comments[0]?.host?.id).toBe(host?.hostThreads[0]?.comments[0]?.id);

    await mirror().run(slug);
    expect(host?.posted).toHaveLength(1);
    expect(store.thread(slug, thread.id)?.comments).toHaveLength(1);
  });

  it('imports replies, edits and deletes from the host, never its own echoes', async () => {
    const slug = await draftWithPage();
    const thread = comment(slug, 'First paragraph', 'Why?');
    await mirror().run(slug);
    const reply = host?.personReply(0, 'bob', 'Because.') as HostComment;
    await mirror().run(slug);
    let stored = store.thread(slug, thread.id);
    expect(stored?.comments.map((entry) => [entry.login, entry.body])).toEqual([
      ['anna', 'Why?'],
      ['bob', 'Because.'],
    ]);
    expect(store.authorOf(stored?.comments[1]?.id as string)).toBeUndefined();

    reply.body = 'Because, edited.';
    reply.updatedAt = '2026-12-08T11:59:00Z';
    await mirror().run(slug);
    stored = store.thread(slug, thread.id);
    expect(stored?.comments[1]).toMatchObject({
      body: 'Because, edited.',
      editedAt: '2026-12-08T11:59:00Z',
    });

    const hostThread = host?.hostThreads[0] as HostThread;
    hostThread.comments = hostThread.comments.filter((entry) => entry.id !== reply.id);
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.comments).toHaveLength(2);
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.comments).toHaveLength(2);
    clock += 6 * 60_000;
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.comments.map((entry) => entry.body)).toEqual(['Why?']);
  });

  it('never deletes a fresh comment that a lagging host list does not show yet', async () => {
    const slug = await draftWithPage();
    const thread = comment(slug, 'First paragraph', 'Mine');
    const realThreads = host?.threads;
    if (host !== undefined) host.threads = async () => [];
    await mirror().run(slug);
    await mirror().run(slug);
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.comments.map((entry) => entry.body)).toEqual(['Mine']);
    if (host !== undefined && realThreads !== undefined) host.threads = realThreads;
    clock += 6 * 60_000;
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('yes');
  });

  it('keeps threads waiting, not failed, while the pull request cannot be opened yet', async () => {
    const slug = await draftWithPage();
    const thread = comment(slug, 'First paragraph', 'Early');
    const ensure = drafts.ensurePull;
    drafts.ensurePull = async () => {
      throw new GitHubRequestError(422, 'No commits between main and draft/plan');
    };
    rebuildSync();
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('pending');
    drafts.ensurePull = ensure;
    rebuildSync();
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('yes');
  });

  it("does not take a pasted marker from a person for GitQuire's own echo", async () => {
    const slug = await draftWithPage();
    const thread = comment(slug, 'First paragraph', 'Why?');
    await mirror().run(slug);
    host?.personReply(0, 'mallory', `Copied <!-- gq:${thread.id} --><!-- gq:rc-000000 -->`);
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.comments.map((entry) => entry.login)).toEqual([
      'anna',
      'mallory',
    ]);
  });

  it('mirrors local replies, edits, deletes and resolve, and imports a resolve by a person', async () => {
    const slug = await draftWithPage();
    const thread = comment(slug, 'First paragraph', 'Why?');
    await mirror().run(slug);
    const replied = reviews.reply(slug, thread.id, anna, 'Also this.');
    expect(replied.host?.synced).toBe('pending');
    const replyId = replied.comments[1]?.id as string;
    await mirror().run(slug);
    expect(host?.hostThreads[0]?.comments.map((entry) => entry.body)).toEqual([
      expect.stringContaining('Why?'),
      `**@anna** (via GitQuire):\n\nAlso this.\n\n<!-- gq:${replyId} -->`,
    ]);

    reviews.editComment(slug, thread.id, thread.comments[0]?.id as string, anna, 'Why, really?');
    await mirror().run(slug);
    expect(host?.hostThreads[0]?.comments[0]?.body).toContain('Why, really?');
    expect(host?.hostThreads[0]?.comments[0]?.body).toContain(`<!-- gq:${thread.id} -->`);

    reviews.deleteComment(slug, thread.id, replyId, anna);
    await mirror().run(slug);
    expect(host?.hostThreads[0]?.comments).toHaveLength(1);

    reviews.resolve(slug, thread.id, anna, true);
    await mirror().run(slug);
    expect(host?.hostThreads[0]?.resolvedBy).toBe('gitquire');
    expect(store.thread(slug, thread.id)?.resolved?.by).toBe('anna');
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('yes');

    (host?.hostThreads[0] as HostThread).resolvedBy = null;
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.resolved).toBeUndefined();
    (host?.hostThreads[0] as HostThread).resolvedBy = 'bob';
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.resolved?.by).toBe('bob');
    expect(host?.calls.filter((call) => call === 'resolve')).toHaveLength(1);
  });

  it('imports a thread started on GitHub with the quote of its lines', async () => {
    const slug = await draftWithPage();
    await drafts.ensurePull(slug);
    host?.hostThreads.push({
      threadId: 'PRRT_people',
      path: 'hello.md',
      side: 'new',
      file: false,
      lines: [8, 8],
      outdated: false,
      resolvedBy: null,
      complete: true,
      comments: [
        {
          id: 5,
          url: 'https://host/5',
          login: 'carol',
          bot: false,
          body: 'Nice ending.',
          createdAt: '2026-12-08T09:00:00Z',
          updatedAt: '2026-12-08T09:00:00Z',
        },
      ],
    });
    await mirror().run(slug);
    const [thread] = store.threadsOf(slug);
    expect(thread).toMatchObject({
      path: 'hello.md',
      anchor: { quote: 'Third.', side: 'new', lines: [8, 8] },
      host: { threadId: 'PRRT_people', pull: 7, synced: 'yes' },
      comments: [{ login: 'carol', body: 'Nice ending.', host: { id: 5 } }],
    });
    expect(host?.posted).toHaveLength(0);
  });

  it('follows the host outdated flag and moved lines (RG15)', async () => {
    const slug = await draftWithPage();
    const thread = comment(slug, 'Third', 'Hm');
    await mirror().run(slug);
    const hostThread = host?.hostThreads[0] as HostThread;
    hostThread.lines = [10, 10];
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.anchor.lines).toEqual([10, 10]);
    hostThread.outdated = true;
    delete hostThread.lines;
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.outdated).toBe(true);
  });

  it('falls back to a file comment that quotes a passage outside the diff (RG5)', async () => {
    const slug = await draftWithPage();
    diffOverride = [
      '--- a/hello.md',
      '+++ b/hello.md',
      '@@ -1,1 +1,1 @@',
      '-# Hi',
      '+# Hello',
      '',
    ].join('\n');
    const thread = comment(slug, 'Third', 'Late');
    await mirror().run(slug);
    expect(host?.posted[0]?.placement.lines).toBeUndefined();
    expect(host?.posted[0]?.body).toContain('> Third\n\nLate');
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('yes');
  });

  it('keeps commenting while the host is down, retries with backoff and marks the thread', async () => {
    const slug = await draftWithPage();
    await drafts.ensurePull(slug);
    host?.failNext.push(new GitHubUnavailableError('GitHub answered HTTP 502.'));
    const thread = comment(slug, 'First', 'Down?');
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('failed');
    await mirror().run(slug);
    expect(host?.calls.filter((call) => call === 'postThread')).toHaveLength(1);
    clock += 1500;
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('yes');
    expect(host?.posted).toHaveLength(1);
  });

  it('gives up retrying a refused thread until it changes', async () => {
    const slug = await draftWithPage();
    await drafts.ensurePull(slug);
    const thread = comment(slug, 'First', 'Refused');
    for (let n = 0; n < 6; n++) {
      host?.failNext.push(new GitHubRequestError(422, 'Validation Failed'));
      await mirror().run(slug);
      clock += 10_000;
    }
    const tries = host?.calls.filter((call) => call === 'postThread').length;
    expect(tries).toBe(5);
    host?.failNext.splice(0);
    reviews.editComment(slug, thread.id, thread.comments[0]?.id as string, anna, 'Refused, again');
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('yes');
  });

  it('pauses for a rate limit until the time the host names', async () => {
    const slug = await draftWithPage();
    await drafts.ensurePull(slug);
    host?.failNext.push(new HostRateLimitError('limit', clock + 60_000));
    const thread = comment(slug, 'First', 'Slow');
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('failed');
    await mirror().run(slug);
    expect(host?.calls.filter((call) => call !== 'threads')).toEqual(['postThread']);
    clock += 61_000;
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('yes');
  });

  it('posts verdicts once as comments and shows host approvals as host verdicts', async () => {
    const slug = await draftWithPage();
    await drafts.ensurePull(slug);
    const verdict = reviews.verdict(slug, bob, 'approved', 'Looks good');
    const head = headSha(runGitSync, draftDir(slug));
    const at = verdict.draft.reviews.find((entry) => entry.login === 'bob')?.at as string;
    host?.hostVerdicts.push({
      id: 1,
      login: 'carol',
      verdict: 'changes',
      body: 'Fix the title',
      at: '2026-12-08T13:00:00Z',
      commitId: head,
    });
    await mirror().run(slug);
    await mirror().run(slug);
    expect(host?.verdictBodies).toEqual([
      `**@bob** (via GitQuire):\n\nApproved this draft.\n\nLooks good\n\n<!-- gq:${verdictMarker(`bob|${at}`)} -->`,
    ]);
    const verdicts = reviews.verdicts(drafts.get(slug) as DraftRecord);
    expect(verdicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ login: 'bob', verdict: 'approved', source: 'gitquire' }),
        expect.objectContaining({
          login: 'carol',
          verdict: 'changes',
          note: 'Fix the title',
          source: 'host',
          stale: false,
        }),
      ]),
    );
  });

  it('does not post a verdict again when its key is already on the host after a crash', async () => {
    const slug = await draftWithPage();
    await drafts.ensurePull(slug);
    await mirror().run(slug);
    reviews.verdict(slug, bob, 'changes', 'Fix it');
    restartAfterCrash(await runThenForget(slug));
    await mirror().run(slug);
    await mirror().run(slug);
    expect(host?.verdictBodies).toHaveLength(1);
    expect(host?.calls.filter((call) => call === 'postVerdict')).toHaveLength(1);
  });

  it('adopts a comment posted just before a crash instead of posting it twice', async () => {
    const slug = await draftWithPage();
    await drafts.ensurePull(slug);
    const thread = comment(slug, 'First paragraph', 'Once only');
    restartAfterCrash(await runThenForget(slug));
    expect(store.thread(slug, thread.id)?.host?.threadId).toBe('');
    await mirror().run(slug);
    expect(host?.calls.filter((call) => call === 'postThread')).toHaveLength(1);
    const stored = store.thread(slug, thread.id);
    expect(stored?.host).toEqual({
      threadId: host?.hostThreads[0]?.threadId,
      pull: 7,
      synced: 'yes',
    });
    expect(stored?.comments[0]?.host?.id).toBe(host?.hostThreads[0]?.comments[0]?.id);

    const replied = reviews.reply(slug, thread.id, anna, 'And a reply');
    restartAfterCrash(await runThenForget(slug));
    await mirror().run(slug);
    expect(host?.calls.filter((call) => call === 'reply')).toHaveLength(1);
    expect(store.thread(slug, thread.id)?.comments.map((entry) => entry.id)).toEqual([
      thread.comments[0]?.id,
      replied.comments[1]?.id,
    ]);
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('yes');
  });

  it('pushes the draft branch before it opens the pull request and places a comment', async () => {
    const slug = await draftWithPage();
    const branch = drafts.get(slug)?.branch as string;
    comment(slug, 'First paragraph', 'Pushed?');
    await mirror().run(slug);
    const local = headSha(runGitSync, draftDir(slug));
    expect(git(['rev-parse', `refs/heads/${branch}`], repos.origin).trim()).toBe(local);
    const later = commitInDraft(slug, `${PAGE}\nMore.\n`);
    comment(slug, 'More.', 'New line');
    await mirror().run(slug);
    expect(git(['rev-parse', `refs/heads/${branch}`], repos.origin).trim()).toBe(later);
    expect(host?.posted[1]?.placement.commitId).toBe(later);
  });

  it('waits with backoff, not every tick, while the host has no commits to compare', async () => {
    const slug = await draftWithPage();
    const thread = comment(slug, 'First paragraph', 'Early');
    let tries = 0;
    const ensure = drafts.ensurePull;
    drafts.ensurePull = async () => {
      tries++;
      throw new GitHubRequestError(
        422,
        'Validation Failed: No commits between main and draft/plan',
      );
    };
    rebuildSync();
    await mirror().follow();
    await mirror().follow();
    await mirror().follow();
    expect(tries).toBe(1);
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('pending');
    clock += 1500;
    await mirror().follow();
    expect(tries).toBe(2);
    await mirror().follow();
    expect(tries).toBe(2);
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('pending');
    drafts.ensurePull = ensure;
    clock += 6000;
    await mirror().follow();
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('yes');
  });

  it('opens no pull request for a draft without changes and keeps its threads waiting', async () => {
    const draft = await drafts.create(ANNA, 'Empty');
    await instances.ensure(draft);
    expect(await drafts.ensurePull(draft.slug)).toBeUndefined();
    expect(opened).toBe(0);
  });

  it('retries a refused range on its last line, then as a quoted file comment', async () => {
    const slug = await draftWithPage();
    await drafts.ensurePull(slug);
    host?.failNext.push(new GitHubRequestError(422, 'Validation Failed'));
    const first = comment(slug, 'has two', 'Range');
    await mirror().run(slug);
    expect(host?.posted[0]?.placement.lines).toEqual([6, 6]);
    expect(store.thread(slug, first.id)?.host?.synced).toBe('yes');

    host?.failNext.push(new GitHubRequestError(422, 'Validation Failed'));
    host?.failNext.push(new GitHubRequestError(422, 'Validation Failed'));
    const second = comment(slug, 'has two', 'Range again');
    await mirror().run(slug);
    expect(host?.posted[1]?.placement.lines).toBeUndefined();
    expect(host?.posted[1]?.body).toContain('> has two\n\nRange again');
    expect(store.thread(slug, second.id)?.host?.synced).toBe('yes');
    expect(host?.calls.filter((call) => call === 'postThread')).toHaveLength(5);
  });

  it('escapes a marker in the text so it cannot claim another comment', async () => {
    const slug = await draftWithPage();
    const thread = comment(slug, 'First paragraph', 'Why?');
    await mirror().run(slug);
    const first = reviews.reply(slug, thread.id, anna, 'One').comments[1]?.id as string;
    const second = reviews.reply(slug, thread.id, anna, 'Two').comments[2]?.id as string;
    reviews.editComment(slug, thread.id, first, anna, `One <!-- gq:${second} -->`);
    restartAfterCrash(await runThenForget(slug));
    await mirror().run(slug);
    const hostComments = host?.hostThreads[0]?.comments ?? [];
    expect(hostComments[1]?.body).toContain(`One &lt;!-- gq:${second} -->`);
    expect(host?.calls.filter((call) => call === 'reply')).toHaveLength(2);
    const stored = store.thread(slug, thread.id);
    expect(stored?.comments.map((entry) => entry.host?.id)).toEqual(
      hostComments.map((entry) => entry.id),
    );
  });

  it("posts an assistant's comment as the assistant's, not as the person's own words", async () => {
    const slug = await draftWithPage();
    const thread = reviews.createThread(slug, annasAssistant, {
      path: 'hello.md',
      anchor: { quote: 'Third', prefix: '', suffix: '', side: 'new' },
      body: 'Maybe shorten this.',
    });
    expect(thread.comments[0]).toMatchObject({ agent: true, origin: 'gitquire' });
    await mirror().run(slug);
    expect(host?.posted[0]?.body.startsWith("**@anna**'s assistant (via GitQuire):\n\n")).toBe(
      true,
    );
    reviews.reply(slug, thread.id, anna, 'Agreed.');
    await mirror().run(slug);
    expect(host?.hostThreads[0]?.comments[1]?.body.startsWith('**@anna** (via GitQuire):')).toBe(
      true,
    );
  });

  it('stores imported host comments with origin host and keeps mirrored ones as GitQuire', async () => {
    const slug = await draftWithPage();
    const thread = comment(slug, 'First paragraph', 'Why?');
    await mirror().run(slug);
    host?.personReply(0, 'bob', 'Because.');
    await mirror().run(slug);
    const stored = store.thread(slug, thread.id);
    expect(stored?.comments.map((entry) => [entry.origin, entry.host !== undefined])).toEqual([
      ['gitquire', true],
      ['host', true],
    ]);
    const state = reviews.state(slug, ANNA);
    expect(state.threads[0]?.comments.map((entry) => entry.mine)).toEqual([true, false]);
  });
});

describe('review mirror on Forgejo', () => {
  beforeEach(() => {
    setup('forgejo');
  });

  it('posts one line, writes a plain reply for resolve, and marks outdated itself (RV3, RV7, RV10)', async () => {
    const slug = await draftWithPage();
    const thread = comment(slug, 'has two', 'Check');
    await mirror().run(slug);
    expect(host?.posted[0]?.placement.lines).toEqual([6, 6]);
    const reply = host?.personReply(0, 'bob', 'Checked.') as HostComment;
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.comments.map((entry) => entry.body)).toEqual([
      'Check',
      'Checked.',
    ]);
    expect(reply.id).toBeGreaterThan(0);

    reviews.resolve(slug, thread.id, anna, true);
    await mirror().run(slug);
    expect(host?.hostThreads[0]?.comments.at(-1)?.body).toBe(
      'Resolved in GitQuire by @anna.\n\n<!-- gq:note -->',
    );
    expect(store.thread(slug, thread.id)?.resolved?.by).toBe('anna');
    expect(store.thread(slug, thread.id)?.comments).toHaveLength(2);

    commitInDraft(slug, '# Hello\n\nInserted.\n\nFirst paragraph.\n\nThird.\n');
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.outdated).toBe(true);
  });

  it('remaps a moved passage to its new lines', async () => {
    const slug = await draftWithPage();
    const thread = comment(slug, 'Third', 'Here');
    await mirror().run(slug);
    commitInDraft(slug, `# Hello\n\nNew one.\n\n${PAGE.slice('# Hello\n\n'.length)}`);
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.anchor.lines).toEqual([10, 10]);
    expect(store.thread(slug, thread.id)?.outdated).toBeUndefined();
  });

  it('picks up a host resolve by a person from the first comment', async () => {
    const slug = await draftWithPage();
    const thread = comment(slug, 'Third', 'Here');
    await mirror().run(slug);
    (host?.hostThreads[0] as HostThread).resolvedBy = 'bob';
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.resolved?.by).toBe('bob');
  });
});

describe('plain Git remote', () => {
  beforeEach(() => {
    setup('git');
  });

  it('has no mirror and leaves threads without host state, but still remaps anchors (V2, V6)', async () => {
    const slug = await draftWithPage();
    const thread = comment(slug, 'Third', 'Here');
    expect(thread.host).toBeUndefined();
    expect(mirror().mirrored).toBe(false);
    commitInDraft(slug, '# Hello\n\nOnly this.\n');
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.outdated).toBe(true);
    expect(store.thread(slug, thread.id)?.host).toBeUndefined();
  });
});

function suggest(slug: string, quote: string, replace: string, body = 'Suggested change.') {
  return reviews.createThread(slug, anna, {
    path: 'hello.md',
    anchor: { quote, prefix: '', suffix: '', side: 'new' },
    body,
    suggestion: { replace },
  });
}

function personThread(lines: [number, number], body: string): HostThread {
  return {
    threadId: 'PRRT_suggested',
    path: 'hello.md',
    side: 'new',
    file: false,
    lines,
    outdated: false,
    resolvedBy: null,
    complete: true,
    comments: [
      {
        id: 5,
        url: 'https://host/5',
        login: 'carol',
        bot: false,
        body,
        createdAt: '2026-12-08T09:00:00Z',
        updatedAt: '2026-12-08T09:00:00Z',
      },
    ],
  };
}

describe('suggestions on GitHub', () => {
  beforeEach(() => {
    setup('github');
  });

  it('posts a suggestion block with the whole new wording of the commented lines', async () => {
    const slug = await draftWithPage();
    const thread = suggest(slug, 'has two', 'holds two', 'Better verb');
    await mirror().run(slug);
    const root = thread.comments[0]?.id as string;
    expect(host?.posted[0]?.placement.lines).toEqual([5, 6]);
    expect(host?.posted[0]?.body).toBe(
      `**@anna** (via GitQuire):\n\nBetter verb\n\n\`\`\`suggestion\nSecond paragraph\nholds two lines.\n\`\`\`\n\n<!-- gq:${thread.id} --><!-- gq:${root} -->`,
    );

    reviews.editComment(slug, thread.id, root, anna, 'Better verb, I think');
    await mirror().run(slug);
    expect(host?.hostThreads[0]?.comments[0]?.body).toContain(
      'Better verb, I think\n\n```suggestion\nSecond paragraph\nholds two lines.\n```',
    );
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('yes');
  });

  it('writes the suggestion as plain text when the passage is not on the commented lines', async () => {
    const slug = await draftWithPage();
    diffOverride = [
      '--- a/hello.md',
      '+++ b/hello.md',
      '@@ -1,1 +1,1 @@',
      '-# Hi',
      '+# Hello',
      '',
    ].join('\n');
    suggest(slug, 'Third', 'Last');
    await mirror().run(slug);
    expect(host?.posted[0]?.placement.lines).toBeUndefined();
    const body = host?.posted[0]?.body ?? '';
    expect(body).toContain(
      '> Third\n\nSuggested change.\n\nSuggests replacing the quoted passage with:\n\n> Last',
    );
    expect(body).not.toContain('```suggestion');
  });

  it('mirrors an accept as one reply and resolves the thread on the host', async () => {
    const slug = await draftWithPage();
    const thread = suggest(slug, 'Third', 'Fourth');
    await mirror().run(slug);
    await reviews.decideSuggestion(slug, thread.id, bob, 'accept');
    await mirror().run(slug);
    await mirror().run(slug);
    const comments = host?.hostThreads[0]?.comments ?? [];
    expect(comments).toHaveLength(2);
    expect(comments[1]?.body).toBe(
      `**@bob** (via GitQuire):\n\nAccepted the suggestion. It is now in the draft.\n\n<!-- gq:s:${thread.id} -->`,
    );
    expect(host?.hostThreads[0]?.resolvedBy).toBe('gitquire');
    const stored = store.thread(slug, thread.id);
    expect(stored?.comments).toHaveLength(1);
    expect(stored?.host?.synced).toBe('yes');
  });

  it('does not post a decision twice after a crash right after posting it', async () => {
    const slug = await draftWithPage();
    const thread = suggest(slug, 'Third', 'Fourth');
    await mirror().run(slug);
    await reviews.decideSuggestion(slug, thread.id, bob, 'reject');
    restartAfterCrash(await runThenForget(slug));
    await mirror().run(slug);
    await mirror().run(slug);
    const replies = host?.hostThreads[0]?.comments.slice(1) ?? [];
    expect(replies.map((entry) => entry.body)).toEqual([
      `**@bob** (via GitQuire):\n\nRejected the suggestion.\n\n<!-- gq:s:${thread.id} -->`,
    ]);
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('yes');
  });

  it('imports a suggestion block from the host as an open suggestion on its lines', async () => {
    const slug = await draftWithPage();
    await drafts.ensurePull(slug);
    host?.hostThreads.push(
      personThread([5, 6], 'Shorter:\n\n```suggestion\nThe second paragraph.\n```'),
    );
    await mirror().run(slug);
    const [thread] = store.threadsOf(slug);
    expect(thread).toMatchObject({
      anchor: { quote: 'Second paragraph\nhas two lines.', lines: [5, 6] },
      suggestion: { replace: 'The second paragraph.', status: 'open' },
      comments: [{ login: 'carol', origin: 'host' }],
    });

    await reviews.decideSuggestion(slug, thread?.id as string, anna, 'accept');
    expect(readFileSync(join(draftDir(slug), 'hello.md'), 'utf8')).toBe(
      '# Hello\n\nFirst paragraph.\n\nThe second paragraph.\n\nThird.\n',
    );
    await mirror().run(slug);
    expect(host?.hostThreads[0]?.comments.at(-1)?.body).toContain(
      `Accepted the suggestion. It is now in the draft.\n\n<!-- gq:s:${thread?.id} -->`,
    );
  });

  it('takes a suggestion committed on GitHub as accepted by the committer, without a reply', async () => {
    const slug = await draftWithPage();
    const thread = suggest(slug, 'has two', 'holds two');
    await mirror().run(slug);
    commitOnHost(slug, PAGE.replace('has two', 'holds two'), '9+carol@users.noreply.github.com');
    await mirror().run(slug);
    const stored = store.thread(slug, thread.id);
    expect(stored?.suggestion).toMatchObject({ status: 'accepted', decidedBy: 'carol' });
    expect(stored?.suggestion?.decidedAt).toBe(stored?.resolved?.at);
    expect(stored?.resolved?.by).toBe('carol');
    expect(stored?.host?.synced).toBe('yes');
    expect(host?.hostThreads[0]?.comments).toHaveLength(1);
    expect(host?.hostThreads[0]?.resolvedBy).toBe('gitquire');
    await mirror().run(slug);
    expect(host?.hostThreads[0]?.comments).toHaveLength(1);
    await expect(reviews.decideSuggestion(slug, thread.id, bob, 'accept')).rejects.toMatchObject({
      code: 'suggestion-decided',
    });
  });

  it('names the host when the committer cannot be told', async () => {
    const slug = await draftWithPage();
    const thread = suggest(slug, 'has two', 'holds two');
    await mirror().run(slug);
    commitOnHost(slug, PAGE.replace('has two', 'holds two'), 'carol@example.com');
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.suggestion).toMatchObject({
      status: 'accepted',
      decidedBy: 'GitHub',
    });
  });

  it('leaves a suggestion open when the passage changed some other way', async () => {
    const slug = await draftWithPage();
    const thread = suggest(slug, 'has two', 'holds two');
    await mirror().run(slug);
    commitOnHost(slug, PAGE.replace('has two', 'had two'), '9+carol@users.noreply.github.com');
    await mirror().run(slug);
    expect(store.thread(slug, thread.id)?.suggestion?.status).toBe('open');
    expect(store.thread(slug, thread.id)?.resolved).toBeUndefined();
  });

  it('takes a committed suggestion imported from GitHub as accepted after a restart', async () => {
    const slug = await draftWithPage();
    await drafts.ensurePull(slug);
    host?.hostThreads.push(
      personThread([5, 6], 'Shorter:\n\n```suggestion\nThe second paragraph.\n```'),
    );
    await mirror().run(slug);
    commitOnHost(
      slug,
      PAGE.replace('Second paragraph\nhas two lines.', 'The second paragraph.'),
      '7+dave@users.noreply.github.com',
    );
    rebuildSync();
    await mirror().run(slug);
    const [thread] = store.threadsOf(slug);
    expect(thread?.suggestion).toMatchObject({ status: 'accepted', decidedBy: 'dave' });
    expect(host?.hostThreads[0]?.comments).toHaveLength(1);
    expect(host?.hostThreads[0]?.resolvedBy).toBe('gitquire');
  });

  it('imports no suggestion for a file comment or a text that stays the same', async () => {
    const slug = await draftWithPage();
    await drafts.ensurePull(slug);
    const block = '```suggestion\nThird.\n```';
    host?.hostThreads.push({ ...personThread([8, 8], block), threadId: 'PRRT_same' });
    host?.hostThreads.push({
      ...personThread([8, 8], '```suggestion\nOther.\n```'),
      threadId: 'PRRT_file',
      file: true,
      comments: [
        {
          ...(personThread([8, 8], 'x').comments[0] as HostComment),
          id: 6,
          body: '```suggestion\nOther.\n```',
        },
      ],
    });
    await mirror().run(slug);
    expect(store.threadsOf(slug)).toHaveLength(2);
    expect(store.threadsOf(slug).every((thread) => thread.suggestion === undefined)).toBe(true);
  });
});

describe('suggestions on Forgejo', () => {
  beforeEach(() => {
    setup('forgejo');
  });

  it('writes the suggestion as plain text and mirrors a reject as the only reply', async () => {
    const slug = await draftWithPage();
    const thread = suggest(slug, 'has two', 'holds two');
    await mirror().run(slug);
    const body = host?.posted[0]?.body ?? '';
    expect(body).toContain(
      'Suggested change.\n\nSuggests replacing:\n\n> has two\n\nwith:\n\n> holds two',
    );
    expect(body).not.toContain('```suggestion');

    await reviews.decideSuggestion(slug, thread.id, bob, 'reject');
    await mirror().run(slug);
    await mirror().run(slug);
    expect(host?.hostThreads[0]?.comments.slice(1).map((entry) => entry.body)).toEqual([
      `**@bob** (via GitQuire):\n\nRejected the suggestion.\n\n<!-- gq:s:${thread.id} -->`,
    ]);
    expect(store.thread(slug, thread.id)?.resolved?.by).toBe('bob');
    expect(store.thread(slug, thread.id)?.host?.synced).toBe('yes');
  });

  it('imports a suggestion block written on Forgejo', async () => {
    const slug = await draftWithPage();
    await drafts.ensurePull(slug);
    host?.hostThreads.push({
      ...personThread([8, 8], '```suggestion\nThe end.\n```'),
      threadId: '30:8:0:hello.md',
    });
    await mirror().run(slug);
    expect(store.threadsOf(slug)[0]?.suggestion).toEqual({ replace: 'The end.', status: 'open' });
  });
});

describe('verdicts on a pull request not made in GitQuire', () => {
  beforeEach(() => {
    setup('github');
  });

  it('names a pull request instead of a draft and keeps the note', async () => {
    const slug = await draftWithPage();
    await drafts.ensurePull(slug);
    const verdict = reviews.verdict(slug, bob, 'comment', 'Read it all');
    const at = verdict.draft.reviews.find((entry) => entry.login === 'bob')?.at as string;
    const real = mirror();
    real.stop();
    sync = createReviewSync({
      drafts: {
        get: (wanted) => {
          const record = drafts.get(wanted);
          return record === undefined ? undefined : { ...record, adopted: true };
        },
      },
      openSlugs: () => [slug],
      store,
      syncStore: createReviewSyncStore(join(repos.root, 'review-sync.json')),
      api: host,
      remoteHead: async () => headSha(runGitSync, draftDir(slug)),
      openPull: async () => 7,
      localHead: () => headSha(runGitSync, draftDir(slug)),
      fileAt: (_slug, sha, path) => fileAt(runGitSync, draftDir(slug), sha, path),
      log: silentLog,
      now: () => clock,
      debounceMs: 60_000,
    });
    await mirror().run(slug);
    await mirror().run(slug);
    expect(host?.verdictBodies).toEqual([
      `**@bob** (via GitQuire):\n\nCommented on this pull request.\n\nRead it all\n\n<!-- gq:${verdictMarker(`bob|${at}`)} -->`,
    ]);
  });
});
