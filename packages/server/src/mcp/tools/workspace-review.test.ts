import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createTempDirFactory } from '../../../../../test-support/temp-dir.test-helper.ts';
import type { SessionUser } from '../../gitquire/access-gate.ts';
import { createDraftsHttp, type DraftsHttp } from '../../gitquire/drafts/http.ts';
import { plainGitRemote } from '../../gitquire/drafts/remote.ts';
import { createDraftService, type DraftService } from '../../gitquire/drafts/service.ts';
import { createDraftStore } from '../../gitquire/drafts/store.ts';
import {
  createTestRepos,
  fakeInstances,
  git,
  type TestRepos,
} from '../../gitquire/drafts/test-repo.test-helper.ts';
import { internalRequestHeaders } from '../../gitquire/internal-request.ts';
import { runGitSync } from '../../gitquire/repo-bootstrap.ts';
import {
  encodeProxiedUser,
  PROXIED_PRINCIPAL_HEADER,
  proxiedUser,
} from '../../gitquire/request-person.ts';
import { agentReviewHeaders, type ReviewApi } from '../../gitquire/reviews/agent-api.ts';
import { createReviewService } from '../../gitquire/reviews/service.ts';
import { createReviewStore } from '../../gitquire/reviews/store.ts';
import { register } from './workspace.ts';
import { anchorIn, describeThread } from './workspace-review.ts';

const makeTempDir = createTempDirFactory(afterAll);
const ALICE: SessionUser = { id: 42, login: 'alice', name: 'Alice A', avatarUrl: '' };
const BOB: SessionUser = { id: 43, login: 'bob', name: 'Bob B', avatarUrl: '' };
const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
const PAGE = '# Hello\n\nFirst paragraph, changed.\n\nSecond paragraph.\n';

let repos: TestRepos;
let drafts: DraftService;
let http: DraftsHttp;
let draftDir: string;
let seen: { method: string; path: string; headers: Record<string, string> }[];

const api: ReviewApi = (method, path, person, body) => {
  const headers = { ...agentReviewHeaders(person), 'content-type': 'application/json' };
  seen.push({ method, path, headers });
  const { promise, resolve } = Promise.withResolvers<{ status: number; body: unknown }>();
  let status = 0;
  let text = '';
  const res = {
    headersSent: false,
    setHeader() {},
    writeHead(code: number) {
      status = code;
      res.headersSent = true;
      return res;
    },
    end(chunk?: string) {
      text += chunk ?? '';
      resolve({ status, body: text === '' ? undefined : JSON.parse(text) });
      return res;
    },
  };
  const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  const req = Object.assign(Readable.from(payload), {
    url: path,
    method,
    headers,
  }) as unknown as IncomingMessage;
  http.handleRequest(req, res as unknown as ServerResponse);
  return promise;
};

type Handler = (
  args: Record<string, unknown>,
  extra?: { requestInfo?: { headers: Record<string, string> } },
) => Promise<{
  isError?: boolean;
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
}>;

function liveDir(): string {
  const dir = makeTempDir('gq-workspace-review-');
  execFileSync('git', ['init', '--quiet', '--initial-branch', 'main', dir]);
  return dir;
}

function workspaceHandler(reviewApi: ReviewApi | null = api): Handler {
  let handler: Handler | undefined;
  const cwd = liveDir();
  const server = {
    registerTool(_name: string, _cfg: unknown, registered: Handler) {
      handler = registered;
    },
  };
  register(server as never, {
    resolveCwd: async () => cwd,
    reviewApi: () => reviewApi ?? undefined,
  });
  if (handler === undefined) throw new Error('workspace was not registered');
  return handler;
}

const AS_ALICE = {
  requestInfo: {
    headers: { ...internalRequestHeaders(), [PROXIED_PRINCIPAL_HEADER]: encodeProxiedUser(ALICE) },
  },
};

function reviewOf(result: { structuredContent?: Record<string, unknown> }): {
  thread?: unknown;
  threads?: unknown;
} {
  const review = result.structuredContent?.review;
  if (typeof review !== 'object' || review === null) throw new Error('no review in the result');
  return review as { thread?: unknown; threads?: unknown };
}

async function workspace(args: Record<string, unknown>) {
  const result = await workspaceHandler()({ draft: 'plan', ...args }, AS_ALICE);
  return { ...result, text: result.content.map((part) => part.text).join('\n') };
}

beforeEach(async () => {
  seen = [];
  vi.stubEnv('GITQUIRE_DRAFT', '');
  repos = createTestRepos({ 'hello.md': '# Hello\n\nFirst paragraph.\n\nSecond paragraph.\n' });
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
  http = createDraftsHttp({
    service: drafts,
    instances,
    sessionUser: proxiedUser,
    agentOwner: proxiedUser,
    log: silentLog,
    reviews,
  });
  const draft = await drafts.create(ALICE, 'Plan');
  await instances.ensure(draft);
  draftDir = instances.dir(draft.slug);
  writeFileSync(join(draftDir, 'hello.md'), PAGE);
  git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qam', 'edit'], draftDir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  repos.cleanup();
});

describe('workspace review threads', () => {
  test('without review it still only says where the session works', async () => {
    const result = await workspaceHandler()({}, AS_ALICE);
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ kind: 'live', draft: null });
    expect(result.structuredContent).not.toHaveProperty('review');
    expect(seen).toEqual([]);
  });

  test('comments on a passage as an assistant, without touching the page', async () => {
    const result = await workspace({
      review: 'comment',
      page: 'hello',
      quote: 'changed',
      body: 'Say what changed.',
    });
    expect(result.isError).toBeUndefined();
    const thread = reviewOf(result).thread as Record<string, unknown>;
    expect(thread).toMatchObject({
      draft: 'plan',
      path: 'hello.md',
      anchor: {
        quote: 'changed',
        prefix: '# Hello\n\nFirst paragraph, ',
        suffix: '.\n\nSecond paragraph.\n',
        side: 'new',
        lines: [3, 3],
      },
      comments: [
        { login: 'alice', body: 'Say what changed.', origin: 'gitquire', agent: true, mine: true },
      ],
    });
    expect(result.text).toContain('- an assistant for @alice (the person you work for)');
    expect(seen.every((call) => call.headers['x-gitquire-agent'] === '1')).toBe(true);
    expect(readFileSync(join(draftDir, 'hello.md'), 'utf8')).toBe(PAGE);
  });

  test('suggests a change, replies, and lists threads with their comments', async () => {
    const suggested = await workspace({
      review: 'suggest',
      page: 'hello.md',
      quote: 'Second paragraph.',
      replace: 'Second paragraph, shorter.',
    });
    const id = (reviewOf(suggested).thread as { id: string }).id;
    expect(suggested.text).toContain('suggested change (open): "Second paragraph, shorter."');

    const replied = await workspace({ review: 'reply', thread: id, body: 'I changed the intro.' });
    expect(replied.isError).toBeUndefined();
    expect(replied.text).toContain('Leave resolving the thread to people');

    const listed = await workspace({ review: 'list' });
    const threads = reviewOf(listed).threads as Record<string, unknown>[];
    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({
      id,
      suggestion: { replace: 'Second paragraph, shorter.', status: 'open' },
      comments: [{ body: 'Suggested change.' }, { body: 'I changed the intro.' }],
    });
    expect(listed.text).toContain('1 open, 0 resolved');
    expect(listed.text).toContain('separate from page comments');
    expect(listed.text).toContain('never written into pages');
    expect(listed.text).toContain('- an assistant for @alice (the person you work for)');
    expect(readFileSync(join(draftDir, 'hello.md'), 'utf8')).toBe(PAGE);
  });

  test('cannot accept or reject a suggestion: only people decide', async () => {
    const suggested = await workspace({
      review: 'suggest',
      page: 'hello.md',
      quote: 'Second paragraph.',
      replace: 'Second paragraph, shorter.',
    });
    const id = (reviewOf(suggested).thread as { id: string }).id;
    expect(await workspace({ review: 'accept', thread: id })).toMatchObject({ isError: true });
    for (const decision of ['accept', 'reject']) {
      const answer = await api(
        'POST',
        `/api/gitquire/drafts/plan/threads/${id}/suggestion`,
        ALICE,
        {
          decision,
        },
      );
      expect(answer).toMatchObject({ status: 403, body: { error: 'agents-not-allowed' } });
    }
    const listed = await workspace({ review: 'list' });
    const threads = reviewOf(listed).threads as Record<string, unknown>[];
    expect(threads[0]).toMatchObject({ suggestion: { status: 'open' } });
    expect(threads[0]).not.toHaveProperty('resolved');
    expect(readFileSync(join(draftDir, 'hello.md'), 'utf8')).toBe(PAGE);
  });

  test('uses the draft the session works in when none is named', async () => {
    vi.stubEnv('GITQUIRE_DRAFT', 'plan');
    const result = await workspaceHandler()({ review: 'list' }, AS_ALICE);
    expect(result.structuredContent?.review).toMatchObject({ draft: 'plan', threads: [] });
  });

  test('asks for a draft in the live wiki, and for a person', async () => {
    const live = await workspaceHandler()({ review: 'list' }, AS_ALICE);
    expect(live.isError).toBe(true);
    expect(live.content[0]?.text).toContain('Name the draft');
    const anonymous = await workspaceHandler()({ review: 'list', draft: 'plan' });
    expect(anonymous.isError).toBe(true);
    expect(anonymous.content[0]?.text).toContain('who you work for');
    const noDrafts = await workspaceHandler(null)({ review: 'list', draft: 'plan' }, AS_ALICE);
    expect(noDrafts.isError).toBe(true);
  });

  test('refuses passages it cannot place and pages the draft does not change', async () => {
    const missing = await workspace({
      review: 'comment',
      page: 'hello.md',
      quote: 'nope',
      body: 'x',
    });
    expect(missing.text).toContain('not in the draft’s version');
    const twice = await workspace({
      review: 'comment',
      page: 'hello.md',
      quote: 'paragraph',
      body: 'x',
    });
    expect(twice.text).toContain('appears 2 times');
    const placed = await workspace({
      review: 'comment',
      page: 'hello.md',
      quote: 'paragraph',
      prefix: 'Second ',
      body: 'x',
    });
    expect(placed.isError).toBeUndefined();
    const other = await workspace({ review: 'comment', page: 'other.md', quote: 'x', body: 'x' });
    expect(other.text).toContain('Changed pages: hello.md');
    const unknown = await workspace({ review: 'list', draft: 'nothing' });
    expect(unknown.isError).toBe(true);
  });

  test('says when a passage lies beyond the part of a long page it can see', async () => {
    writeFileSync(join(draftDir, 'hello.md'), `${'word '.repeat(50_000)}\n\nThe very end.\n`);
    git(
      ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qam', 'long'],
      draftDir,
    );
    const result = await workspace({
      review: 'comment',
      page: 'hello.md',
      quote: 'The very end.',
      body: 'x',
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('only its beginning can be quoted');
    writeFileSync(
      join(draftDir, 'hello.md'),
      `${'word '.repeat(39_998)}last one ${'more '.repeat(9)}`,
    );
    git(
      ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qam', 'edge'],
      draftDir,
    );
    const near = await workspace({
      review: 'comment',
      page: 'hello.md',
      quote: 'last one',
      body: 'x',
    });
    expect(near.isError).toBeUndefined();
    const anchor = (reviewOf(near).thread as { anchor: { suffix: string } }).anchor;
    expect(anchor.suffix).toBe(' m');
  });

  test('assistants cannot resolve threads, give verdicts or mark pages viewed', async () => {
    const created = await workspace({
      review: 'comment',
      page: 'hello.md',
      quote: 'changed',
      body: 'Please check.',
    });
    const id = (reviewOf(created).thread as { id: string }).id;
    const resolve = await api('POST', `/api/gitquire/drafts/plan/threads/${id}/resolve`, ALICE, {
      resolved: true,
    });
    expect(resolve.status).toBe(403);
    expect(resolve.body).toMatchObject({ error: 'agents-not-allowed' });
    const verdict = await api('POST', '/api/gitquire/drafts/plan/review', BOB, {
      verdict: 'approved',
      note: '',
    });
    expect(verdict.status).toBe(403);
    expect(verdict.body).toMatchObject({ error: 'agents-not-allowed' });
    const viewed = await api('POST', '/api/gitquire/drafts/plan/viewed', BOB, {
      path: 'hello.md',
      viewed: true,
    });
    expect(viewed.status).toBe(403);
    expect(viewed.body).toMatchObject({ error: 'agents-not-allowed' });

    const server = new McpServer({ name: 'workspace-review-test', version: '1' });
    register(server, { resolveCwd: async () => liveDir(), reviewApi: () => api });
    const client = new Client({ name: 'workspace-review-test', version: '1' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    try {
      for (const action of ['resolve', 'approve', 'accept', 'publish']) {
        const refused = await client.callTool({
          name: 'workspace',
          arguments: { review: action, draft: 'plan', thread: id },
        });
        expect(refused.isError).toBe(true);
      }
    } finally {
      await client.close();
    }
  });
});

describe('describeThread', () => {
  test('tells the assistant’s, the person’s, others’ and host comments apart', () => {
    const at = '2026-12-09T10:00:00.000Z';
    const text = describeThread({
      id: 'r-abcdef',
      draft: 'plan',
      path: 'hello.md',
      anchor: { quote: 'changed', prefix: '', suffix: '', side: 'new', atSha: 'abc' },
      comments: [
        { id: 'rc-000001', login: 'alice', at, body: 'a', origin: 'gitquire', mine: true },
        {
          id: 'rc-000002',
          login: 'alice',
          at,
          body: 'b',
          origin: 'gitquire',
          agent: true,
          mine: true,
        },
        { id: 'rc-000003', login: 'bob', at, body: 'c', origin: 'gitquire', mine: false },
        {
          id: 'rc-000004',
          login: 'bob',
          at,
          body: 'd',
          origin: 'gitquire',
          agent: true,
          mine: false,
        },
        {
          id: 'rc-000005',
          login: 'carol',
          at,
          body: 'e',
          origin: 'host',
          host: { id: 7, url: 'https://example.com/7' },
          mine: false,
        },
      ],
    });
    expect(text.split('\n').slice(2)).toEqual([
      `  - @alice (the person you work for) · ${at} — a`,
      `  - an assistant for @alice (the person you work for) · ${at} — b`,
      `  - @bob · ${at} — c`,
      `  - an assistant for @bob · ${at} — d`,
      `  - @carol on the pull request · ${at} — e`,
    ]);
  });
});

describe('anchorIn', () => {
  test('takes the lines of the whole paragraph around the passage', () => {
    const text = 'Title\n\nOne line\nand two\nand three\n\nEnd\n';
    const placed = anchorIn(text, 'two');
    expect(placed).toMatchObject({ ok: true, anchor: { lines: [3, 5], quote: 'two' } });
  });

  test('keeps given context and refuses an empty quote', () => {
    expect(anchorIn('a b a', 'a', undefined, ' b')).toMatchObject({
      ok: true,
      anchor: { prefix: '', suffix: ' b' },
    });
    expect(anchorIn('text', ' ')).toMatchObject({ ok: false });
  });
});
