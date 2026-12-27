import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionUser } from '../access-gate.ts';
import { plainGitRemote } from '../drafts/remote.ts';
import { createDraftService, DraftError, type DraftService } from '../drafts/service.ts';
import { createDraftStore } from '../drafts/store.ts';
import {
  createTestRepos,
  fakeInstances,
  git,
  type TestRepos,
} from '../drafts/test-repo.test-helper.ts';
import { runGitSync } from '../repo-bootstrap.ts';
import { COMMENT_ID_RE, THREAD_ID_RE } from './model.ts';
import { createReviewService, type ReviewActor, type ReviewService } from './service.ts';
import { createReviewStore } from './store.ts';

const ALICE: SessionUser = { id: 42, login: 'alice', name: 'Alice A', avatarUrl: '' };
const BOB: SessionUser = { id: 43, login: 'bob', name: 'bob', avatarUrl: '' };
const alice: ReviewActor = { user: ALICE, agent: false };
const bob: ReviewActor = { user: BOB, agent: false };
const aliceAgent: ReviewActor = { user: ALICE, agent: true };
const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
const ANCHOR = { quote: 'First', prefix: '', suffix: ' paragraph.', side: 'new' as const };

let repos: TestRepos;
let instances: ReturnType<typeof fakeInstances>;
let drafts: DraftService;
let reviews: ReviewService;
let reviewsFile: string;

function makeReviews(): ReviewService {
  return createReviewService({
    drafts,
    store: createReviewStore(reviewsFile),
    draftDir: (slug) => instances.dir(slug),
    runGit: runGitSync,
    log: silentLog,
  });
}

beforeEach(() => {
  repos = createTestRepos({
    'hello.md': '# Hello\n\nFirst paragraph.\n',
    'other.md': '# Other\n',
    'same.md': '# Same\n',
  });
  instances = fakeInstances(repos);
  drafts = createDraftService({
    projectDir: repos.live,
    store: createDraftStore(join(repos.root, 'drafts.json')),
    instances,
    remote: plainGitRemote(repos.live, runGitSync, () => ({})),
    runGit: runGitSync,
    authEnv: () => ({}),
    baseBranch: async () => 'main',
    log: silentLog,
  });
  reviewsFile = join(repos.root, 'reviews.json');
  reviews = makeReviews();
});

afterEach(() => repos.cleanup());

function commitInDraft(slug: string, edits: Record<string, string>): string {
  const dir = instances.dir(slug);
  for (const [path, content] of Object.entries(edits)) writeFileSync(join(dir, path), content);
  git(['add', '-A'], dir);
  git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'edit'], dir);
  return git(['rev-parse', 'HEAD'], dir).trim();
}

async function draftWith(edits: Record<string, string>) {
  const draft = await drafts.create(ALICE, 'Plan');
  await instances.ensure(draft);
  const sha = commitInDraft(draft.slug, edits);
  return { slug: draft.slug, sha };
}

describe('review threads', () => {
  it('creates a thread on a changed page, anchored at the draft head, and never touches pages', async () => {
    const { slug, sha } = await draftWith({ 'hello.md': '# Hello\n\nFirst paragraph!\n' });
    const thread = reviews.createThread(slug, bob, {
      path: 'hello.md',
      anchor: ANCHOR,
      body: 'Why the exclamation mark?',
      suggestion: { replace: 'First paragraph.' },
    });
    expect(thread.id).toMatch(THREAD_ID_RE);
    expect(thread.comments[0]?.id).toMatch(COMMENT_ID_RE);
    expect(thread).toMatchObject({
      draft: slug,
      path: 'hello.md',
      anchor: { ...ANCHOR, atSha: sha },
      suggestion: { replace: 'First paragraph.', status: 'open' },
      comments: [{ login: 'bob', body: 'Why the exclamation mark?' }],
    });
    expect(thread.comments[0]?.name).toBeUndefined();
    expect(readFileSync(join(instances.dir(slug), 'hello.md'), 'utf8')).toBe(
      '# Hello\n\nFirst paragraph!\n',
    );
    expect(git(['status', '--porcelain'], instances.dir(slug))).toBe('');
    expect(makeReviews().state(slug, BOB).threads).toEqual([thread]);
  });

  it('marks comments written in GitQuire, and says per person which are theirs', async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    const thread = reviews.createThread(slug, alice, {
      path: 'hello.md',
      anchor: ANCHOR,
      body: 'A',
    });
    expect(thread.comments[0]).toMatchObject({ origin: 'gitquire', mine: true });
    expect(thread.comments[0]).not.toHaveProperty('agent');
    const replied = reviews.reply(slug, thread.id, bob, 'B');
    expect(replied.comments.map((comment) => comment.mine)).toEqual([false, true]);
    expect(reviews.state(slug, ALICE).threads[0]?.comments.map((c) => c.mine)).toEqual([
      true,
      false,
    ]);
    const stored = JSON.parse(readFileSync(reviewsFile, 'utf8'));
    expect(stored.threads[0].comments[0]).not.toHaveProperty('mine');
    expect(stored.threads[0].comments[0].origin).toBe('gitquire');
  });

  it('reads comments stored before origin existed as written in GitQuire', async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    const thread = reviews.createThread(slug, alice, {
      path: 'hello.md',
      anchor: ANCHOR,
      body: 'Old',
    });
    const stored = JSON.parse(readFileSync(reviewsFile, 'utf8'));
    delete stored.threads[0].comments[0].origin;
    writeFileSync(reviewsFile, JSON.stringify(stored));

    const fresh = makeReviews();
    expect(fresh.state(slug, ALICE).threads[0]?.comments[0]).toMatchObject({
      origin: 'gitquire',
      mine: true,
    });
    expect(fresh.state(slug, BOB).threads[0]?.comments[0]?.mine).toBe(false);
    const first = thread.comments[0]?.id as string;
    expect(fresh.editComment(slug, thread.id, first, alice, 'Edited').comments[0]).toMatchObject({
      body: 'Edited',
      origin: 'gitquire',
    });
  });

  it("never counts a comment from the host as anyone's own", async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    const thread = reviews.createThread(slug, alice, {
      path: 'hello.md',
      anchor: ANCHOR,
      body: 'A',
    });
    const stored = JSON.parse(readFileSync(reviewsFile, 'utf8'));
    stored.threads[0].comments[0].origin = 'host';
    writeFileSync(reviewsFile, JSON.stringify(stored));

    const fresh = makeReviews();
    expect(fresh.state(slug, ALICE).threads[0]?.comments[0]).toMatchObject({
      origin: 'host',
      mine: false,
    });
    const first = thread.comments[0]?.id as string;
    expect(() => fresh.editComment(slug, thread.id, first, alice, 'x')).toThrow(
      expect.objectContaining({ status: 403 }),
    );
  });

  it('refuses a page the draft does not change, or a path that is not a page', async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    for (const path of ['other.md', '../hello.md', '.gitquire/x.md', '']) {
      expect(() => reviews.createThread(slug, alice, { path, anchor: ANCHOR, body: 'x' })).toThrow(
        DraftError,
      );
    }
  });

  it('lets anyone reply, but only the writer edit or delete a comment', async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    const thread = reviews.createThread(slug, alice, {
      path: 'hello.md',
      anchor: ANCHOR,
      body: 'First',
    });
    const first = thread.comments[0]?.id as string;
    const replied = reviews.reply(slug, thread.id, bob, 'Second');
    const second = replied.comments[1]?.id as string;
    expect(replied.comments.map((comment) => comment.body)).toEqual(['First', 'Second']);

    expect(() => reviews.editComment(slug, thread.id, first, bob, 'hijack')).toThrow(
      expect.objectContaining({ status: 403 }),
    );
    expect(() => reviews.deleteComment(slug, thread.id, first, bob)).toThrow(
      expect.objectContaining({ status: 403 }),
    );
    const edited = reviews.editComment(slug, thread.id, first, alice, 'First, edited');
    expect(edited.comments[0]).toMatchObject({
      body: 'First, edited',
      editedAt: expect.any(String),
    });

    reviews.deleteComment(slug, thread.id, first, alice);
    expect(reviews.state(slug, ALICE).threads[0]?.comments.map((c) => c.id)).toEqual([second]);
    reviews.deleteComment(slug, thread.id, second, bob);
    expect(reviews.state(slug, ALICE).threads).toEqual([]);
  });

  it('knows the writer by person id, not by a login someone else may take later', async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    const thread = reviews.createThread(slug, alice, {
      path: 'hello.md',
      anchor: ANCHOR,
      body: 'Mine',
    });
    const first = thread.comments[0]?.id as string;
    const newAlice: ReviewActor = { user: { ...ALICE, id: 99, login: 'Alice' }, agent: false };
    expect(() => makeReviews().editComment(slug, thread.id, first, newAlice, 'taken')).toThrow(
      expect.objectContaining({ status: 403 }),
    );
    expect(
      makeReviews().editComment(slug, thread.id, first, alice, 'still mine').comments[0]?.body,
    ).toBe('still mine');
  });

  it('refuses new comments once the store is full', async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    const small = createReviewService({
      drafts,
      store: createReviewStore(reviewsFile, 4000),
      draftDir: (name) => instances.dir(name),
      runGit: runGitSync,
      log: silentLog,
    });
    const thread = small.createThread(slug, alice, { path: 'hello.md', anchor: ANCHOR, body: 'x' });
    expect(() => small.reply(slug, thread.id, bob, 'y'.repeat(5000))).toThrow(
      expect.objectContaining({ status: 507, code: 'reviews-full' }),
    );
    expect(small.state(slug, ALICE).threads[0]?.comments).toHaveLength(1);
  });

  it('lets agents change only comments an agent wrote for the same person', async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    const thread = reviews.createThread(slug, alice, {
      path: 'hello.md',
      anchor: ANCHOR,
      body: 'By hand',
    });
    const own = thread.comments[0]?.id as string;
    const byAgent = reviews.reply(slug, thread.id, aliceAgent, 'By an agent');
    const agentComment = byAgent.comments[1]?.id as string;
    expect(byAgent.comments[1]).toMatchObject({ origin: 'gitquire', agent: true, mine: true });
    const bobAgent: ReviewActor = { user: BOB, agent: true };
    const bobsAgentReply = reviews.reply(slug, thread.id, bobAgent, 'Bob agent').comments[2];

    expect(() => reviews.editComment(slug, thread.id, own, aliceAgent, 'x')).toThrow(
      expect.objectContaining({ status: 403, code: 'agents-not-allowed' }),
    );
    expect(() => reviews.deleteComment(slug, thread.id, own, aliceAgent)).toThrow(
      expect.objectContaining({ status: 403, code: 'agents-not-allowed' }),
    );
    expect(() =>
      reviews.editComment(slug, thread.id, bobsAgentReply?.id as string, aliceAgent, 'x'),
    ).toThrow(expect.objectContaining({ status: 403, code: 'not-your-comment' }));

    const edited = reviews.editComment(slug, thread.id, agentComment, aliceAgent, 'Agent, edited');
    expect(edited.comments[1]).toMatchObject({ body: 'Agent, edited', agent: true });
    reviews.deleteComment(slug, thread.id, agentComment, aliceAgent);
    expect(reviews.state(slug, ALICE).threads[0]?.comments.map((c) => c.body)).toEqual([
      'By hand',
      'Bob agent',
    ]);
  });

  it('lets people resolve and reopen threads, but not agents', async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    const thread = reviews.createThread(slug, aliceAgent, {
      path: 'hello.md',
      anchor: ANCHOR,
      body: 'An agent may comment',
    });
    reviews.reply(slug, thread.id, aliceAgent, 'and reply');
    expect(() => reviews.resolve(slug, thread.id, aliceAgent, true)).toThrow(
      expect.objectContaining({ status: 403, code: 'agents-not-allowed' }),
    );
    expect(reviews.resolve(slug, thread.id, bob, true).resolved).toMatchObject({ by: 'bob' });
    expect(reviews.resolve(slug, thread.id, bob, false).resolved).toBeUndefined();
  });

  it('keeps threads after the draft is closed, read-only', async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    const thread = reviews.createThread(slug, alice, {
      path: 'hello.md',
      anchor: ANCHOR,
      body: 'Kept',
    });
    await drafts.discard(slug, ALICE);
    expect(reviews.state(slug, ALICE).threads).toEqual([thread]);
    expect(() => reviews.reply(slug, thread.id, bob, 'late')).toThrow(
      expect.objectContaining({ status: 409 }),
    );
    expect(() => reviews.resolve(slug, thread.id, bob, true)).toThrow(
      expect.objectContaining({ status: 409 }),
    );
    expect(() => reviews.setViewed(slug, bob, 'hello.md', true)).toThrow(
      expect.objectContaining({ status: 409 }),
    );
    expect(() => reviews.state('nothing', ALICE)).toThrow(expect.objectContaining({ status: 404 }));
  });
});

describe('viewed marks', () => {
  it('marks pages per person and notices only pages that changed since', async () => {
    const { slug, sha } = await draftWith({
      'hello.md': 'changed\n',
      'other.md': 'changed too\n',
      'same.md': 'changed as well\n',
    });
    expect(reviews.setViewed(slug, bob, 'hello.md', true)).toEqual({
      viewed: { 'hello.md': sha },
      changedSinceViewed: [],
    });
    reviews.setViewed(slug, bob, 'other.md', true);
    reviews.setViewed(slug, bob, 'same.md', true);
    const later = commitInDraft(slug, { 'hello.md': 'changed again\n', 'same.md': '# Same\n' });
    commitInDraft(slug, { 'same.md': 'changed as well\n' });

    const state = reviews.state(slug, BOB);
    expect(state.headSha).not.toBe(later);
    expect(state.changedSinceViewed).toEqual(['hello.md']);
    expect(reviews.state(slug, ALICE)).toMatchObject({ viewed: {}, changedSinceViewed: [] });

    const again = reviews.setViewed(slug, bob, 'hello.md', true);
    expect(again.changedSinceViewed).toEqual([]);
    expect(reviews.setViewed(slug, bob, 'other.md', false).viewed).not.toHaveProperty('other.md');
    expect(() => reviews.setViewed(slug, bob, 'nope.md', true)).toThrow(DraftError);
  });

  it('refuses viewed marks from agents', async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    for (const viewed of [true, false]) {
      expect(() => reviews.setViewed(slug, aliceAgent, 'hello.md', viewed)).toThrow(
        expect.objectContaining({ status: 403, code: 'agents-not-allowed' }),
      );
    }
    expect(reviews.state(slug, ALICE).viewed).toEqual({});
  });
});

describe('verdicts', () => {
  it('records the head with a verdict and turns stale when the pages change', async () => {
    const { slug, sha } = await draftWith({ 'hello.md': 'changed\n' });
    const first = reviews.verdict(slug, bob, 'approved', ' Looks good ');
    expect(first.verdicts).toEqual([
      {
        login: 'bob',
        name: 'bob',
        verdict: 'approved',
        note: 'Looks good',
        at: expect.any(String),
        atSha: sha,
        source: 'gitquire',
        stale: false,
      },
    ]);
    expect(first.draft.reviews[0]?.atSha).toBe(sha);

    commitInDraft(slug, { 'hello.md': 'changed again\n' });
    expect(reviews.state(slug, ALICE).verdicts[0]).toMatchObject({ stale: true });

    const comment = reviews.verdict(slug, bob, 'comment', 'One more thing');
    expect(comment.verdicts).toEqual([
      expect.objectContaining({ login: 'bob', verdict: 'comment', stale: false }),
    ]);
  });

  it('turns stale when a page with spaces and umlauts in its name changes', async () => {
    const { slug } = await draftWith({ 'Größe und Maße.md': 'first\n' });
    reviews.verdict(slug, bob, 'approved', '');
    commitInDraft(slug, { 'Größe und Maße.md': 'second\n' });
    expect(reviews.state(slug, ALICE).verdicts[0]).toMatchObject({ stale: true });
  });

  it('is not stale when the head moved without changing the draft pages', async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    reviews.verdict(slug, bob, 'changes', 'Please fix');
    const dir = instances.dir(slug);
    git(
      [
        '-c',
        'user.name=T',
        '-c',
        'user.email=t@example.com',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'x',
      ],
      dir,
    );
    expect(reviews.state(slug, ALICE).verdicts[0]).toMatchObject({
      verdict: 'changes',
      stale: false,
    });
  });

  it('shows verdicts stored before reviews existed, without a sha and never stale', async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    drafts.review(slug, BOB, 'approved', 'old style');
    commitInDraft(slug, { 'hello.md': 'changed again\n' });
    const [verdict] = reviews.state(slug, ALICE).verdicts;
    expect(verdict).toMatchObject({ login: 'bob', source: 'gitquire', stale: false });
    expect(verdict).not.toHaveProperty('atSha');
  });

  it('never hands a stored sha that is not a commit id to git', async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    drafts.review(slug, BOB, 'approved', 'odd', '--output=leak.txt');
    const [verdict] = reviews.state(slug, ALICE).verdicts;
    expect(verdict).toMatchObject({ login: 'bob', stale: true });
    expect(existsSync(join(instances.dir(slug), 'leak.txt'))).toBe(false);
  });

  it('refuses a verdict from the draft author on their own draft', async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    for (const kind of ['approved', 'changes', 'comment'] as const) {
      expect(() => reviews.verdict(slug, alice, kind, '')).toThrow(
        expect.objectContaining({ status: 403, code: 'own-draft' }),
      );
    }
    expect(drafts.get(slug)?.reviews).toEqual([]);
  });

  it('refuses verdicts from agents', async () => {
    const { slug } = await draftWith({ 'hello.md': 'changed\n' });
    expect(() => reviews.verdict(slug, aliceAgent, 'approved', '')).toThrow(
      expect.objectContaining({ status: 403 }),
    );
    expect(drafts.get(slug)?.reviews).toEqual([]);
  });
});

describe('review overview and notifications', () => {
  it('counts an approval given before the pages changed as stale', async () => {
    const { slug } = await draftWith({ 'hello.md': '# Hello\n\nFirst paragraph!\n' });
    await drafts.markReady(slug, ALICE, ['bob'], '');
    reviews.verdict(slug, bob, 'approved', '');
    const record = () => {
      const found = drafts.get(slug);
      if (found === undefined) throw new Error('The draft is gone.');
      return found;
    };
    expect(reviews.overview(record(), ALICE)).toMatchObject({ approvals: 1, staleApprovals: 0 });
    commitInDraft(slug, { 'hello.md': '# Hello\n\nFirst paragraph?\n' });
    expect(reviews.overview(record(), ALICE)).toMatchObject({ approvals: 0, staleApprovals: 1 });
  });

  it('lists review activity for every draft the store knows', async () => {
    const { slug } = await draftWith({ 'hello.md': '# Hello\n\nFirst paragraph!\n' });
    const store = createReviewStore(reviewsFile);
    const withMentions = createReviewService({
      drafts,
      store,
      draftDir: (name) => instances.dir(name),
      runGit: runGitSync,
      log: silentLog,
      allDrafts: () => drafts.list().flatMap((entry) => drafts.get(entry.slug) ?? []),
      idPrefix: () => 'github-',
    });
    withMentions.createThread(slug, bob, { path: 'hello.md', anchor: ANCHOR, body: 'Hm @carol' });
    expect(withMentions.mentions()).toEqual([
      expect.objectContaining({
        logins: ['alice', 'carol'],
        author: { id: 'github-43', login: 'bob' },
        review: expect.objectContaining({ slug, event: 'thread', mentioned: ['carol'] }),
      }),
    ]);
  });
});
