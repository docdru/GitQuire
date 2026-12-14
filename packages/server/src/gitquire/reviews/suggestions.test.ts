import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionUser } from '../access-gate.ts';
import { BOARD_CLIENT_NAME } from '../board-identity.ts';
import type { InstanceAnswer, InstanceRequest } from '../drafts/page-edit.ts';
import { plainGitRemote } from '../drafts/remote.ts';
import { createDraftService, type DraftService } from '../drafts/service.ts';
import { createDraftStore } from '../drafts/store.ts';
import {
  createTestRepos,
  fakeInstances,
  git,
  type TestRepos,
} from '../drafts/test-repo.test-helper.ts';
import { isInternalRequest } from '../internal-request.ts';
import { runGitSync } from '../repo-bootstrap.ts';
import {
  PROXIED_CO_AUTHOR_HEADER,
  PROXIED_PRINCIPAL_HEADER,
  proxiedCoAuthor,
  proxiedUser,
} from '../request-person.ts';
import {
  createReviewService,
  locatePassage,
  type ReviewActor,
  type ReviewService,
} from './service.ts';
import { createReviewStore } from './store.ts';

const ALICE: SessionUser = { id: 42, login: 'alice', name: 'Alice A', avatarUrl: '' };
const BOB: SessionUser = { id: 43, login: 'bob', name: 'Bob B', avatarUrl: '' };
const CAROL: SessionUser = { id: 44, login: 'carol', name: 'Carol C', avatarUrl: '' };
const alice: ReviewActor = { user: ALICE, agent: false };
const bob: ReviewActor = { user: BOB, agent: false };
const carol: ReviewActor = { user: CAROL, agent: false };
const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
const CHANGED = '# Hello\n\nFirst paragraph, changed.\n\nSecond paragraph.\n';
const ANCHOR = { quote: 'changed', prefix: 'First paragraph, ', suffix: '.', side: 'new' as const };

interface Sent {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | undefined;
}

let repos: TestRepos;
let instances: ReturnType<typeof fakeInstances>;
let drafts: DraftService;
let reviews: ReviewService;
let running: boolean;
let sent: Sent[];
let liveText: string;
let patchAnswer: InstanceAnswer;

const instanceRequest: InstanceRequest = async (_socket, method, path, headers, body) => {
  sent.push({
    method,
    path,
    headers,
    body: body === undefined ? undefined : (JSON.parse(body) as Record<string, unknown>),
  });
  if (method === 'GET') {
    return { status: 200, body: JSON.stringify({ docName: 'hello', content: liveText }) };
  }
  return patchAnswer;
};

beforeEach(() => {
  repos = createTestRepos({ 'hello.md': '# Hello\n\nFirst paragraph.\n\nSecond paragraph.\n' });
  running = false;
  sent = [];
  liveText = CHANGED;
  patchAnswer = { status: 200, body: '{}' };
  instances = { ...fakeInstances(repos), isRunning: () => running };
  drafts = createDraftService({
    projectDir: repos.live,
    store: createDraftStore(join(repos.root, 'drafts.json')),
    instances,
    remote: plainGitRemote(repos.live, runGitSync, () => ({})),
    runGit: runGitSync,
    authEnv: () => ({}),
    baseBranch: async () => 'main',
    log: silentLog,
    instanceRequest,
  });
  reviews = createReviewService({
    drafts,
    store: createReviewStore(join(repos.root, 'reviews.json')),
    draftDir: (slug) => instances.dir(slug),
    runGit: runGitSync,
    log: silentLog,
  });
});

afterEach(() => repos.cleanup());

async function suggested(replace = 'improved', by: ReviewActor = bob) {
  const draft = await drafts.create(ALICE, 'Plan');
  await instances.ensure(draft);
  const dir = instances.dir(draft.slug);
  writeFileSync(join(dir, 'hello.md'), CHANGED);
  git(['add', '-A'], dir);
  git(['-c', 'user.name=Alice A', '-c', 'user.email=a@example.com', 'commit', '-qm', 'edit'], dir);
  const thread = reviews.createThread(draft.slug, by, {
    path: 'hello.md',
    anchor: ANCHOR,
    body: 'Better word',
    suggestion: { replace },
  });
  return { slug: draft.slug, dir, thread };
}

function page(dir: string): string {
  return readFileSync(join(dir, 'hello.md'), 'utf8');
}

describe('locating the suggested passage', () => {
  it('takes the only match, or the one match that fits prefix and suffix', () => {
    const anchor = { quote: 'cat', prefix: 'the ', suffix: ' sat' };
    expect(locatePassage('a cat', anchor)).toEqual({ start: 2, end: 5 });
    expect(locatePassage('my cat ran; the cat sat', anchor)).toEqual({ start: 16, end: 19 });
    expect(locatePassage('the cat sat, the cat sat', anchor)).toBeUndefined();
    expect(locatePassage('a dog', anchor)).toBeUndefined();
    expect(locatePassage('a cat', { ...anchor, quote: '' })).toBeUndefined();
  });
});

describe('accepting a suggestion without an open editor', () => {
  it('writes the new wording as the accepting person, credits the suggester and resolves', async () => {
    const { slug, dir, thread } = await suggested();
    const decided = await reviews.decideSuggestion(slug, thread.id, alice, 'accept');
    expect(page(dir)).toBe('# Hello\n\nFirst paragraph, improved.\n\nSecond paragraph.\n');
    expect(decided.suggestion).toMatchObject({
      replace: 'improved',
      status: 'accepted',
      decidedBy: 'alice',
      decidedAt: expect.any(String),
    });
    expect(decided.resolved).toMatchObject({ by: 'alice' });
    expect(git(['log', '-1', '--format=%an%n%B'], dir)).toMatch(
      /^Alice A\nAccept @bob's suggestion on hello\.md\n\nCo-authored-by: Bob B <[^>]+>/,
    );
    expect(git(['status', '--porcelain'], dir)).toBe('');
    expect(git(['rev-parse', 'draft/plan'], repos.origin).trim()).toBe(
      git(['rev-parse', 'HEAD'], dir).trim(),
    );
    expect(reviews.state(slug, BOB).threads[0]?.suggestion?.status).toBe('accepted');
  });

  it('keeps the suggester as co-author in the published commit', async () => {
    const { slug, thread } = await suggested();
    await reviews.decideSuggestion(slug, thread.id, carol, 'accept');
    await drafts.publish(slug, ALICE);
    const message = git(['log', '-1', '--format=%B', 'main'], repos.origin);
    expect(message).toContain('Co-authored-by: Bob B');
    expect(message).toContain('Co-authored-by: Carol C');
  });

  it('keeps a co-author name on one trailer line', async () => {
    const sly: ReviewActor = {
      user: {
        id: 45,
        login: 'sly',
        name: 'Sly\nCo-authored-by: Eve <eve@example.com>',
        avatarUrl: '',
      },
      agent: false,
    };
    const { slug, dir, thread } = await suggested('improved', sly);
    await reviews.decideSuggestion(slug, thread.id, alice, 'accept');
    const message = git(['log', '-1', '--format=%B'], dir);
    expect(message.match(/^Co-authored-by:/gm)).toHaveLength(1);
    expect(message).toContain('Co-authored-by: Sly Co-authored-by: Eve');
  });

  it('keeps the accepted edit when the draft branch cannot be pushed yet', async () => {
    const { slug, dir, thread } = await suggested();
    git(['remote', 'set-url', 'origin', join(repos.root, 'gone.git')], dir);
    const decided = await reviews.decideSuggestion(slug, thread.id, alice, 'accept');
    expect(decided.suggestion?.status).toBe('accepted');
    expect(page(dir)).toContain('First paragraph, improved.');
    expect(git(['status', '--porcelain'], dir)).toBe('');
  });

  it('adds no co-author when people accept their own suggestion', async () => {
    const { slug, dir, thread } = await suggested();
    await reviews.decideSuggestion(slug, thread.id, bob, 'accept');
    expect(git(['log', '-1', '--format=%an%n%B'], dir).trim()).toBe(
      "Bob B\nAccept @bob's suggestion on hello.md",
    );
  });

  it('answers suggestion-outdated and marks nothing when the passage changed', async () => {
    const { slug, dir, thread } = await suggested();
    writeFileSync(join(dir, 'hello.md'), '# Hello\n\nAll new.\n');
    git(['-c', 'user.name=A', '-c', 'user.email=a@example.com', 'commit', '-qam', 'rewrite'], dir);
    const head = git(['rev-parse', 'HEAD'], dir);
    await expect(reviews.decideSuggestion(slug, thread.id, alice, 'accept')).rejects.toMatchObject({
      status: 409,
      code: 'suggestion-outdated',
    });
    expect(git(['rev-parse', 'HEAD'], dir)).toBe(head);
    const stored = reviews.state(slug, ALICE).threads[0];
    expect(stored?.suggestion?.status).toBe('open');
    expect(stored?.resolved).toBeUndefined();
  });

  it('answers suggestion-outdated when the passage now appears twice in the same words', async () => {
    const { slug, dir, thread } = await suggested();
    writeFileSync(join(dir, 'hello.md'), `${CHANGED}\nFirst paragraph, changed.\n`);
    await expect(reviews.decideSuggestion(slug, thread.id, alice, 'accept')).rejects.toMatchObject({
      code: 'suggestion-outdated',
    });
  });
});

describe('accepting a suggestion that is already in the page', () => {
  it('marks it accepted without changing the page again', async () => {
    const { slug, dir, thread } = await suggested();
    writeFileSync(join(dir, 'hello.md'), CHANGED.replace('changed', 'improved'));
    git(['-c', 'user.name=C', '-c', 'user.email=c@example.com', 'commit', '-qam', 'commit'], dir);
    const head = git(['rev-parse', 'HEAD'], dir);
    const decided = await reviews.decideSuggestion(slug, thread.id, alice, 'accept');
    expect(decided.suggestion).toMatchObject({ status: 'accepted', decidedBy: 'alice' });
    expect(decided.resolved?.by).toBe('alice');
    expect(git(['rev-parse', 'HEAD'], dir)).toBe(head);
    expect(page(dir)).toBe(CHANGED.replace('changed', 'improved'));
  });

  it('still answers suggestion-outdated when the passage was rewritten some other way', async () => {
    const { slug, dir, thread } = await suggested();
    writeFileSync(join(dir, 'hello.md'), CHANGED.replace('changed', 'reworded'));
    await expect(reviews.decideSuggestion(slug, thread.id, alice, 'accept')).rejects.toMatchObject({
      code: 'suggestion-outdated',
    });
  });
});

describe('accepting a suggestion while the draft is open in an editor', () => {
  it('sends the edit through the draft process as the accepting person', async () => {
    const { slug, dir, thread } = await suggested();
    running = true;
    await reviews.decideSuggestion(slug, thread.id, alice, 'accept');
    expect(page(dir)).toBe(CHANGED);
    expect(sent.map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      'GET /api/document?docName=hello',
      'POST /api/agent-patch',
    ]);
    const patch = sent[1] as Sent;
    expect(patch.body).toEqual({
      docName: 'hello',
      find: 'changed',
      replace: 'improved',
      offset: CHANGED.indexOf('changed'),
      summary: "Accept @bob's suggestion on hello.md",
      clientName: BOARD_CLIENT_NAME,
    });
    const headers = { headers: patch.headers };
    expect(isInternalRequest(headers)).toBe(true);
    expect(proxiedUser(headers)).toMatchObject({ id: 42, login: 'alice' });
    expect(proxiedCoAuthor(headers)).toMatchObject({ id: 43, login: 'bob', name: 'Bob B' });
    expect(patch.headers[PROXIED_PRINCIPAL_HEADER]).toBeDefined();
    expect(reviews.state(slug, ALICE).threads[0]?.suggestion?.status).toBe('accepted');
  });

  it('reads the open text, so unsaved edits count', async () => {
    const { slug, thread } = await suggested();
    running = true;
    liveText = '# Hello\n\nRewritten while open.\n';
    await expect(reviews.decideSuggestion(slug, thread.id, alice, 'accept')).rejects.toMatchObject({
      code: 'suggestion-outdated',
    });
    expect(sent).toHaveLength(1);
    expect(reviews.state(slug, ALICE).threads[0]?.suggestion?.status).toBe('open');
  });

  it('treats a text that moved under the patch as outdated', async () => {
    const { slug, thread } = await suggested();
    running = true;
    patchAnswer = { status: 409, body: JSON.stringify({ title: 'stale' }) };
    await expect(reviews.decideSuggestion(slug, thread.id, alice, 'accept')).rejects.toMatchObject({
      code: 'suggestion-outdated',
    });
    expect(reviews.state(slug, ALICE).threads[0]?.suggestion?.status).toBe('open');
  });

  it('passes on why the draft refused the edit', async () => {
    const { slug, thread } = await suggested();
    running = true;
    patchAnswer = { status: 400, body: JSON.stringify({ detail: 'Frontmatter edits differ.' }) };
    await expect(reviews.decideSuggestion(slug, thread.id, alice, 'accept')).rejects.toMatchObject({
      status: 409,
      code: 'suggestion-failed',
      message: 'Frontmatter edits differ.',
    });
  });

  it('sends no co-author header when nobody else suggested it', async () => {
    const { slug, thread } = await suggested();
    running = true;
    await reviews.decideSuggestion(slug, thread.id, bob, 'accept');
    expect(sent[1]?.headers[PROXIED_CO_AUTHOR_HEADER]).toBeUndefined();
  });
});

describe('deciding on suggestions', () => {
  it('records a rejection without touching the page', async () => {
    const { slug, dir, thread } = await suggested();
    const head = git(['rev-parse', 'HEAD'], dir);
    const decided = await reviews.decideSuggestion(slug, thread.id, carol, 'reject');
    expect(decided.suggestion).toMatchObject({ status: 'rejected', decidedBy: 'carol' });
    expect(decided.resolved).toMatchObject({ by: 'carol' });
    expect(page(dir)).toBe(CHANGED);
    expect(git(['rev-parse', 'HEAD'], dir)).toBe(head);
  });

  it('decides once', async () => {
    const { slug, thread } = await suggested();
    await reviews.decideSuggestion(slug, thread.id, alice, 'reject');
    await expect(reviews.decideSuggestion(slug, thread.id, alice, 'accept')).rejects.toMatchObject({
      status: 409,
      code: 'suggestion-decided',
    });
  });

  it('refuses assistants, threads without a suggestion and closed drafts', async () => {
    const { slug, thread } = await suggested();
    for (const decision of ['accept', 'reject'] as const) {
      await expect(
        reviews.decideSuggestion(slug, thread.id, { user: ALICE, agent: true }, decision),
      ).rejects.toMatchObject({ status: 403, code: 'agents-not-allowed' });
    }
    const plain = reviews.createThread(slug, bob, { path: 'hello.md', anchor: ANCHOR, body: 'x' });
    await expect(reviews.decideSuggestion(slug, plain.id, alice, 'accept')).rejects.toMatchObject({
      status: 404,
      code: 'no-suggestion',
    });
    await drafts.discard(slug, ALICE);
    await expect(reviews.decideSuggestion(slug, thread.id, alice, 'accept')).rejects.toMatchObject({
      status: 409,
      code: 'draft-closed',
    });
  });
});

describe('creating suggestions', () => {
  it('accepts suggestions only on the new text of a page, with different wording', async () => {
    const { slug } = await suggested();
    const make =
      (anchor: typeof ANCHOR | ({ side: 'old' } & Omit<typeof ANCHOR, 'side'>), replace: string) =>
      () =>
        reviews.createThread(slug, bob, {
          path: 'hello.md',
          anchor,
          body: 'x',
          suggestion: { replace },
        });
    expect(make({ ...ANCHOR, side: 'old' }, 'better')).toThrow(
      expect.objectContaining({ status: 400, code: 'invalid-suggestion' }),
    );
    expect(make(ANCHOR, 'changed')).toThrow(
      expect.objectContaining({ status: 400, code: 'invalid-suggestion' }),
    );
    expect(make({ ...ANCHOR, quote: ' ' }, 'better')).toThrow(
      expect.objectContaining({ status: 400, code: 'invalid-suggestion' }),
    );
    expect(make(ANCHOR, 'better')).not.toThrow();
  });
});
