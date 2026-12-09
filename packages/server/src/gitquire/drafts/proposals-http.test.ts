import { writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionUser } from '../access-gate.ts';
import type { HostPull } from '../github-pulls.ts';
import { runGitSync } from '../repo-bootstrap.ts';
import { REVIEW_AGENT_HEADER } from '../reviews/http.ts';
import { createReviewService } from '../reviews/service.ts';
import { createReviewStore } from '../reviews/store.ts';
import { createDraftsHttp, type DraftsHttp } from './http.ts';
import { createProposalStore, createProposals, withProposals } from './proposals.ts';
import { plainGitRemote } from './remote.ts';
import { createDraftService } from './service.ts';
import { createDraftStore } from './store.ts';
import { createTestRepos, fakeInstances, git, type TestRepos } from './test-repo.test-helper.ts';

const LENA: SessionUser = { id: 7, login: 'lena', name: 'Lena', avatarUrl: '' };
const BOB: SessionUser = { id: 43, login: 'bob', name: 'Bob B', avatarUrl: '' };
const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
const ANCHOR = { quote: 'First', prefix: '', suffix: '', side: 'new' };

let repos: TestRepos;
let http: DraftsHttp;
let signedIn: SessionUser | undefined;
let pulls: HostPull[];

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

function pushPull(number: number, branch: string | undefined): string {
  const work = join(repos.root, `work-${number}`);
  git(['clone', '--quiet', repos.origin, work], repos.root);
  writeFileSync(join(work, 'hello.md'), '# Hello\n\nFirst paragraph, proposed.\n');
  git(['-c', 'user.name=L', '-c', 'user.email=l@example.com', 'commit', '-qam', 'edit'], work);
  if (branch !== undefined) git(['push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`], work);
  git(['push', '--quiet', 'origin', `HEAD:refs/pull/${number}/head`], work);
  return git(['rev-parse', 'HEAD'], work).trim();
}

function hostPull(number: number, head: string, sha: string, fork: boolean): HostPull {
  return {
    number,
    title: `Change ${number}`,
    url: `https://github.example/o/r/pull/${number}`,
    head,
    headSha: sha,
    headRepo: fork ? 'mvidal/r' : 'o/r',
    base: 'main',
    fork,
    draft: false,
    author: { id: LENA.id, login: LENA.login },
    requested: ['bob'],
    updatedAt: '2026-12-09T10:00:00Z',
  };
}

beforeEach(() => {
  repos = createTestRepos({ 'hello.md': '# Hello\n\nFirst paragraph.\n' });
  const instances = fakeInstances(repos);
  const store = createDraftStore(join(repos.root, 'drafts.json'));
  const drafts = createDraftService({
    projectDir: repos.live,
    store,
    instances,
    remote: plainGitRemote(repos.live, runGitSync, () => ({})),
    runGit: runGitSync,
    authEnv: () => ({}),
    baseBranch: async () => 'main',
    log: silentLog,
  });
  pulls = [
    hostPull(9, 'main', pushPull(9, undefined), true),
    hostPull(12, 'docs/typos', pushPull(12, 'docs/typos'), false),
  ];
  const proposals = createProposals({
    host: 'github',
    client: {
      openPulls: async () => pulls,
      pullFiles: async () => [{ path: 'hello.md', change: 'modified' }],
    },
    store: createProposalStore(join(repos.root, 'proposals.json')),
    drafts: () => store.all(),
    baseBranch: async () => 'main',
    projectDir: repos.live,
    checkoutDir: join(repos.root, 'proposals'),
    runGit: runGitSync,
    authEnv: () => ({}),
    log: silentLog,
    ttlMs: 0,
  });
  const reviewDrafts = withProposals(drafts, proposals);
  const reviews = createReviewService({
    drafts: reviewDrafts,
    store: createReviewStore(join(repos.root, 'reviews.json')),
    draftDir: (slug) => (proposals.has(slug) ? proposals.dir(slug) : instances.dir(slug)),
    runGit: runGitSync,
    log: silentLog,
  });
  signedIn = BOB;
  http = createDraftsHttp({
    service: drafts,
    instances,
    sessionUser: () => signedIn,
    agentOwner: () => undefined,
    log: silentLog,
    reviews,
    proposals,
  });
});

afterEach(() => repos.cleanup());

describe('proposed pull requests over HTTP', () => {
  it('lists proposals with the host and who is asked to review', async () => {
    const answer = await call('/api/gitquire/drafts/proposals');
    expect(answer.status).toBe(200);
    expect(answer.json.host).toBe('github');
    const listed = answer.json.proposals as Array<Record<string, unknown>>;
    expect(listed.map((entry) => [entry.slug, entry.fork, entry.waiting])).toEqual([
      ['pr-12', false, true],
      ['pr-9', true, true],
    ]);
  });

  it('reviews a fork pull request: changes, threads and verdicts, but nothing that writes', async () => {
    const changes = await call('/api/gitquire/drafts/pr-9/changes');
    expect(changes.json.pages).toMatchObject([
      { path: 'hello.md', after: '# Hello\n\nFirst paragraph, proposed.\n' },
    ]);
    const thread = await call('/api/gitquire/drafts/pr-9/threads', {
      method: 'POST',
      body: { path: 'hello.md', anchor: ANCHOR, body: 'Why?' },
    });
    expect(thread.status).toBe(201);
    const id = thread.json.id as string;
    const reply = await call(`/api/gitquire/drafts/pr-9/threads/${id}/comments`, {
      method: 'POST',
      body: { body: 'An assistant replies.' },
      headers: { [REVIEW_AGENT_HEADER]: '1' },
    });
    expect(reply.status).toBe(200);
    const state = await call('/api/gitquire/drafts/pr-9/review-state');
    expect(state.json.threads).toHaveLength(1);
    expect(
      (
        await call(`/api/gitquire/drafts/pr-9/threads/${id}/suggestion`, {
          method: 'POST',
          body: { decision: 'accept' },
        })
      ).json.error,
    ).toBe('review-only');
    expect((await call('/api/gitquire/drafts/pr-9/adopt', { method: 'POST' })).json.error).toBe(
      'review-only',
    );
    expect((await call('/api/gitquire/drafts/pr-9/publish', { method: 'POST' })).json.error).toBe(
      'review-only',
    );
    const verdict = await call('/api/gitquire/drafts/pr-9/review', {
      method: 'POST',
      body: { verdict: 'approved', note: 'Fine' },
    });
    expect(verdict.status).toBe(200);
    expect(verdict.json.verdicts).toMatchObject([{ login: 'bob', verdict: 'approved' }]);
    signedIn = LENA;
    const own = await call('/api/gitquire/drafts/pr-9/review', {
      method: 'POST',
      body: { verdict: 'approved' },
    });
    expect(own.json.error).toBe('own-draft');
  });

  it('opens a same-repository pull request as a draft, keeping its threads', async () => {
    const thread = await call('/api/gitquire/drafts/pr-12/threads', {
      method: 'POST',
      body: { path: 'hello.md', anchor: ANCHOR, body: 'Nice' },
    });
    expect(thread.status).toBe(201);
    const agent = await call('/api/gitquire/drafts/pr-12/adopt', {
      method: 'POST',
      headers: { [REVIEW_AGENT_HEADER]: '1' },
    });
    expect(agent.status).toBe(403);
    const adopted = await call('/api/gitquire/drafts/pr-12/adopt', { method: 'POST' });
    expect(adopted.status).toBe(200);
    expect(adopted.json.draft).toMatchObject({
      slug: 'pr-12',
      branch: 'docs/typos',
      status: 'review',
    });
    const list = await call('/api/gitquire/drafts');
    expect((list.json.drafts as Array<{ slug: string }>).map((draft) => draft.slug)).toEqual([
      'pr-12',
    ]);
    const proposals = await call('/api/gitquire/drafts/proposals');
    expect((proposals.json.proposals as Array<{ slug: string }>).map((p) => p.slug)).toEqual([
      'pr-9',
    ]);
    const state = await call('/api/gitquire/drafts/pr-12/review-state');
    expect(state.json.threads).toHaveLength(1);
  });

  it('answers 404 for a pull request that is not open', async () => {
    expect((await call('/api/gitquire/drafts/pr-77/changes')).status).toBe(404);
  });
});
