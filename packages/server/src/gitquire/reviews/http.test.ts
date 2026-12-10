import { writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionUser } from '../access-gate.ts';
import { createDraftsHttp, type DraftsHttp } from '../drafts/http.ts';
import { servedByLive } from '../drafts/model.ts';
import { plainGitRemote } from '../drafts/remote.ts';
import { createDraftService, type DraftService } from '../drafts/service.ts';
import { createDraftStore } from '../drafts/store.ts';
import {
  createTestRepos,
  fakeInstances,
  git,
  type TestRepos,
} from '../drafts/test-repo.test-helper.ts';
import { runGitSync } from '../repo-bootstrap.ts';
import { REVIEW_AGENT_HEADER } from './http.ts';
import { createReviewService } from './service.ts';
import { createReviewStore } from './store.ts';

const ALICE: SessionUser = { id: 42, login: 'alice', name: 'Alice A', avatarUrl: '' };
const BOB: SessionUser = { id: 43, login: 'bob', name: 'Bob B', avatarUrl: '' };
const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
const ANCHOR = { quote: 'First', prefix: '', suffix: '', side: 'new' };

let repos: TestRepos;
let drafts: DraftService;
let http: DraftsHttp;
let signedIn: SessionUser | undefined;
let slug: string;

interface Answer {
  status: number;
  json: Record<string, unknown>;
}

function call(
  url: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Answer> {
  const { promise, resolve } = Promise.withResolvers<Answer>();
  let status = 0;
  let body = '';
  const res = {
    headersSent: false,
    setHeader() {},
    writeHead(code: number) {
      status = code;
      res.headersSent = true;
      return res;
    },
    end(chunk?: string) {
      body += chunk ?? '';
      resolve({ status, json: body === '' ? {} : (JSON.parse(body) as Record<string, unknown>) });
      return res;
    },
  };
  const payload = init.body === undefined ? [] : [Buffer.from(JSON.stringify(init.body))];
  const req = Object.assign(Readable.from(payload), {
    url,
    method: init.method ?? 'GET',
    headers: { 'content-type': 'application/json', ...init.headers },
  }) as unknown as IncomingMessage;
  expect(http.handleRequest(req, res as unknown as ServerResponse)).toBe(true);
  return promise;
}

const base = () => `/api/gitquire/drafts/${slug}`;

beforeEach(async () => {
  repos = createTestRepos({ 'hello.md': '# Hello\n\nFirst paragraph.\n' });
  const instances = fakeInstances(repos);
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
  const reviews = createReviewService({
    drafts,
    store: createReviewStore(join(repos.root, 'reviews.json')),
    draftDir: (name) => instances.dir(name),
    runGit: runGitSync,
    log: silentLog,
  });
  signedIn = ALICE;
  http = createDraftsHttp({
    service: drafts,
    instances,
    sessionUser: () => signedIn,
    agentOwner: () => undefined,
    log: silentLog,
    reviews,
  });
  const draft = await drafts.create(ALICE, 'Plan');
  slug = draft.slug;
  await instances.ensure(draft);
  const dir = instances.dir(slug);
  writeFileSync(join(dir, 'hello.md'), '# Hello\n\nFirst paragraph, changed.\n');
  git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qam', 'edit'], dir);
});

afterEach(() => repos.cleanup());

describe('review HTTP', () => {
  it('is served by the live process', () => {
    expect(servedByLive('/api/gitquire/drafts/plan/review-state')).toBe(true);
    expect(servedByLive('/api/gitquire/drafts/plan/threads/r-abcdef/comments/rc-abcdef')).toBe(
      true,
    );
  });

  it('needs a signed-in person and refuses cross-origin changes', async () => {
    signedIn = undefined;
    expect((await call(`${base()}/review-state`)).status).toBe(401);
    signedIn = ALICE;
    const cross = await call(`${base()}/threads`, {
      method: 'POST',
      body: { path: 'hello.md', anchor: ANCHOR, body: 'x' },
      headers: { origin: 'https://evil.example', host: 'wiki.example' },
    });
    expect(cross.status).toBe(403);
  });

  it('runs a whole thread: create, reply, edit, resolve, delete', async () => {
    const created = await call(`${base()}/threads`, {
      method: 'POST',
      body: { path: 'hello.md', anchor: ANCHOR, body: 'Nice change' },
    });
    expect(created.status).toBe(201);
    const id = created.json.id as string;
    const first = (created.json.comments as { id: string }[])[0]?.id as string;

    signedIn = BOB;
    const replied = await call(`${base()}/threads/${id}/comments`, {
      method: 'POST',
      body: { body: 'Agreed' },
    });
    expect(replied.status).toBe(200);
    const second = (replied.json.comments as { id: string }[])[1]?.id as string;

    const notMine = await call(`${base()}/threads/${id}/comments/${first}`, {
      method: 'PATCH',
      body: { body: 'changed' },
    });
    expect([notMine.status, notMine.json.error]).toEqual([403, 'not-your-comment']);
    const edited = await call(`${base()}/threads/${id}/comments/${second}`, {
      method: 'PATCH',
      body: { body: 'Agreed!' },
    });
    expect((edited.json.comments as { body: string }[])[1]?.body).toBe('Agreed!');

    const resolved = await call(`${base()}/threads/${id}/resolve`, {
      method: 'POST',
      body: { resolved: true },
    });
    expect(resolved.json.resolved).toMatchObject({ by: 'bob' });

    const deleted = await call(`${base()}/threads/${id}/comments/${second}`, { method: 'DELETE' });
    expect(deleted.json).toEqual({ ok: true });
    signedIn = ALICE;
    await call(`${base()}/threads/${id}/comments/${first}`, { method: 'DELETE' });
    const state = await call(`${base()}/review-state`);
    expect(state.json).toMatchObject({ slug, threads: [], verdicts: [], viewed: {} });
  });

  it('validates bodies, anchors and pages', async () => {
    const cases: unknown[] = [
      { path: 'hello.md', anchor: ANCHOR, body: '' },
      { path: 'hello.md', anchor: ANCHOR, body: 'x'.repeat(10_001) },
      { path: 'hello.md', anchor: { ...ANCHOR, side: 'left' }, body: 'x' },
      { path: 'hello.md', anchor: { ...ANCHOR, lines: [3, 1] }, body: 'x' },
      { path: 'hello.md', body: 'x' },
      { path: 'missing.md', anchor: ANCHOR, body: 'x' },
      { path: 'hello.md', anchor: ANCHOR, body: 'x', suggestion: { replace: 5 } },
    ];
    for (const body of cases) {
      const out = await call(`${base()}/threads`, { method: 'POST', body });
      expect(out.status).toBe(400);
    }
    const missing = await call(`${base()}/threads/r-000000/comments`, {
      method: 'POST',
      body: { body: 'x' },
    });
    expect(missing.status).toBe(404);
  });

  it('validates suggestions: wording, length and side', async () => {
    const cases: unknown[] = [
      { replace: '' },
      { replace: '   ' },
      { replace: 'x'.repeat(10_001) },
      {},
    ];
    for (const suggestion of cases) {
      const out = await call(`${base()}/threads`, {
        method: 'POST',
        body: { path: 'hello.md', anchor: ANCHOR, body: 'x', suggestion },
      });
      expect([out.status, out.json.error]).toEqual([400, 'invalid-suggestion']);
    }
    const old = await call(`${base()}/threads`, {
      method: 'POST',
      body: {
        path: 'hello.md',
        anchor: { ...ANCHOR, side: 'old' },
        body: 'x',
        suggestion: { replace: 'Last' },
      },
    });
    expect([old.status, old.json.error]).toEqual([400, 'invalid-suggestion']);
  });

  it('decides on a suggestion, and refuses assistants and odd decisions', async () => {
    const created = await call(`${base()}/threads`, {
      method: 'POST',
      body: { path: 'hello.md', anchor: ANCHOR, body: 'x', suggestion: { replace: 'Last' } },
    });
    const id = created.json.id as string;
    const path = `${base()}/threads/${id}/suggestion`;
    const odd = await call(path, { method: 'POST', body: { decision: 'maybe' } });
    expect([odd.status, odd.json.error]).toEqual([400, 'invalid-decision']);
    expect((await call(path)).status).toBe(405);
    const agent = await call(path, {
      method: 'POST',
      body: { decision: 'accept' },
      headers: { [REVIEW_AGENT_HEADER]: '1' },
    });
    expect([agent.status, agent.json.error]).toEqual([403, 'agents-not-allowed']);
    signedIn = BOB;
    const rejected = await call(path, { method: 'POST', body: { decision: 'reject' } });
    expect(rejected.status).toBe(200);
    expect(rejected.json).toMatchObject({
      suggestion: { status: 'rejected', decidedBy: 'bob' },
      resolved: { by: 'bob' },
    });
  });

  it('records viewed marks per person', async () => {
    const out = await call(`${base()}/viewed`, {
      method: 'POST',
      body: { path: 'hello.md', viewed: true },
    });
    expect(out.status).toBe(200);
    expect(out.json).toMatchObject({ viewed: { 'hello.md': expect.any(String) } });
    signedIn = BOB;
    expect((await call(`${base()}/review-state`)).json.viewed).toEqual({});
  });

  it('accepts a comment verdict with a sha and returns the verdicts', async () => {
    signedIn = BOB;
    const out = await call(`${base()}/review`, {
      method: 'POST',
      body: { verdict: 'comment', note: 'Some thoughts' },
    });
    expect(out.status).toBe(200);
    expect(out.json.draft).toMatchObject({ reviews: [{ login: 'bob', verdict: 'comment' }] });
    expect(out.json.verdicts).toEqual([
      expect.objectContaining({ verdict: 'comment', atSha: expect.any(String), stale: false }),
    ]);
    const bad = await call(`${base()}/review`, { method: 'POST', body: { verdict: 'maybe' } });
    expect(bad.status).toBe(400);
  });

  it('lets agents comment but not resolve or give verdicts', async () => {
    const agent = { [REVIEW_AGENT_HEADER]: '1' };
    const created = await call(`${base()}/threads`, {
      method: 'POST',
      body: { path: 'hello.md', anchor: ANCHOR, body: 'From an assistant' },
      headers: agent,
    });
    expect(created.status).toBe(201);
    const resolve = await call(`${base()}/threads/${created.json.id as string}/resolve`, {
      method: 'POST',
      body: { resolved: true },
      headers: agent,
    });
    expect(resolve.status).toBe(403);
    const verdict = await call(`${base()}/review`, {
      method: 'POST',
      body: { verdict: 'approved' },
      headers: agent,
    });
    expect(verdict.status).toBe(403);
    const viewed = await call(`${base()}/viewed`, {
      method: 'POST',
      body: { path: 'hello.md', viewed: true },
      headers: agent,
    });
    expect(viewed.status).toBe(403);
  });

  it('lets agents change only comments an agent wrote, and tells each person which are theirs', async () => {
    const agent = { [REVIEW_AGENT_HEADER]: '1' };
    const created = await call(`${base()}/threads`, {
      method: 'POST',
      body: { path: 'hello.md', anchor: ANCHOR, body: 'By hand' },
    });
    const id = created.json.id as string;
    const own = (created.json.comments as { id: string }[])[0]?.id as string;
    const replied = await call(`${base()}/threads/${id}/comments`, {
      method: 'POST',
      body: { body: 'By an assistant' },
      headers: agent,
    });
    expect(replied.json.comments).toEqual([
      expect.objectContaining({ origin: 'gitquire', mine: true }),
      expect.objectContaining({ origin: 'gitquire', agent: true, mine: true }),
    ]);
    const byAgent = (replied.json.comments as { id: string }[])[1]?.id as string;

    const edit = await call(`${base()}/threads/${id}/comments/${own}`, {
      method: 'PATCH',
      body: { body: 'changed by an assistant' },
      headers: agent,
    });
    expect(edit.status).toBe(403);
    const remove = await call(`${base()}/threads/${id}/comments/${own}`, {
      method: 'DELETE',
      headers: agent,
    });
    expect(remove.status).toBe(403);
    const editAgent = await call(`${base()}/threads/${id}/comments/${byAgent}`, {
      method: 'PATCH',
      body: { body: 'tidied' },
      headers: agent,
    });
    expect(editAgent.status).toBe(200);

    signedIn = BOB;
    const state = await call(`${base()}/review-state`);
    const comments = (state.json.threads as { comments: { mine: boolean }[] }[])[0]?.comments;
    expect(comments?.map((comment) => comment.mine)).toEqual([false, false]);
  });

  it('refuses a verdict from the draft author', async () => {
    const out = await call(`${base()}/review`, { method: 'POST', body: { verdict: 'approved' } });
    expect(out.status).toBe(403);
    expect(out.json).toMatchObject({ error: 'own-draft' });
  });

  it('keeps threads readable after the draft is discarded, but refuses changes', async () => {
    const created = await call(`${base()}/threads`, {
      method: 'POST',
      body: { path: 'hello.md', anchor: ANCHOR, body: 'Keep me' },
    });
    await drafts.discard(slug, ALICE);
    const state = await call(`${base()}/review-state`);
    expect((state.json.threads as unknown[]).length).toBe(1);
    const reply = await call(`${base()}/threads/${created.json.id as string}/comments`, {
      method: 'POST',
      body: { body: 'late' },
    });
    expect(reply.status).toBe(409);
  });

  it('sums up the review state on each open draft for the signed-in person', async () => {
    await drafts.markReady(slug, ALICE, ['bob'], '');
    signedIn = BOB;
    let list = await call('/api/gitquire/drafts');
    let draft = (list.json.drafts as Array<Record<string, unknown>>)[0];
    expect(draft?.review).toEqual({
      approvals: 0,
      staleApprovals: 0,
      changes: 0,
      openThreads: 0,
      requested: true,
    });
    await call(`${base()}/threads`, {
      method: 'POST',
      body: { path: 'hello.md', anchor: ANCHOR, body: 'Hm' },
    });
    await call(`${base()}/review`, { method: 'POST', body: { verdict: 'approved' } });
    list = await call('/api/gitquire/drafts');
    draft = (list.json.drafts as Array<Record<string, unknown>>)[0];
    expect(draft?.review).toEqual({
      approvals: 1,
      staleApprovals: 0,
      changes: 0,
      openThreads: 1,
      requested: false,
    });
    signedIn = ALICE;
    list = await call('/api/gitquire/drafts');
    draft = (list.json.drafts as Array<Record<string, unknown>>)[0];
    expect(draft?.review).toMatchObject({ approvals: 1, requested: false });
  });

  it('lets the author ask a reviewer to look again', async () => {
    const early = await call(`${base()}/again`, { method: 'POST', body: { logins: ['bob'] } });
    expect(early.status).toBe(409);
    await drafts.markReady(slug, ALICE, [], '');
    signedIn = BOB;
    await call(`${base()}/review`, { method: 'POST', body: { verdict: 'changes', note: 'No' } });
    const notAuthor = await call(`${base()}/again`, { method: 'POST', body: { logins: ['bob'] } });
    expect(notAuthor.status).toBe(403);
    signedIn = ALICE;
    const agent = await call(`${base()}/again`, {
      method: 'POST',
      body: { logins: ['bob'] },
      headers: { [REVIEW_AGENT_HEADER]: '1' },
    });
    expect(agent.status).toBe(403);
    const empty = await call(`${base()}/again`, { method: 'POST', body: { logins: [] } });
    expect(empty.status).toBe(400);
    const out = await call(`${base()}/again`, { method: 'POST', body: { logins: ['@Bob'] } });
    expect(out.status).toBe(200);
    const requests = (out.json.draft as { requests: Array<Record<string, unknown>> }).requests;
    expect(requests.at(-1)).toMatchObject({ logins: ['bob'], again: true });
    signedIn = BOB;
    const list = await call('/api/gitquire/drafts');
    const draft = (list.json.drafts as Array<Record<string, unknown>>)[0];
    expect(draft?.review).toMatchObject({ changes: 1, requested: true });
  });
});
