import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionUser } from '../access-gate.ts';
import { createDraftsHttp, type DraftsHttp } from '../drafts/http.ts';
import type { DraftRecord } from '../drafts/model.ts';
import { plainGitRemote } from '../drafts/remote.ts';
import { createDraftService, type DraftService } from '../drafts/service.ts';
import { createDraftStore } from '../drafts/store.ts';
import {
  createTestRepos,
  fakeInstances,
  git,
  type TestRepos,
} from '../drafts/test-repo.test-helper.ts';
import { HostRateLimitError } from '../github-pulls.ts';
import { runGitSync } from '../repo-bootstrap.ts';
import type { HostReviewApi, MarkedReview } from './host.ts';
import { REVIEW_AGENT_HEADER } from './http.ts';
import type { Verdict } from './model.ts';
import {
  createPublishing,
  type PublishDecision,
  projectRequiredApprovals,
  publishChecks,
  publishSummary,
  requiredApprovalsIn,
  SUMMARY_GIVE_UP_MS,
} from './publish.ts';
import { createReviewService } from './service.ts';
import { createReviewStore } from './store.ts';
import { createSummaryStore, type PendingSummaryStore } from './summary-store.ts';

const ALICE: SessionUser = { id: 42, login: 'alice', name: 'Alice A', avatarUrl: '' };
const BOB: SessionUser = { id: 43, login: 'bob', name: 'Bob B', avatarUrl: '' };
const CAROL: SessionUser = { id: 44, login: 'carol', avatarUrl: '' };
const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
const ANCHOR = { quote: 'First', prefix: '', suffix: '', side: 'new' };

function verdict(login: string, kind: Verdict['verdict'], stale = false): Verdict {
  return { login, verdict: kind, note: '', at: '2026-12-01T00:00:00Z', source: 'gitquire', stale };
}

describe('publishChecks', () => {
  it('splits current and stale approvals, changes and threads', () => {
    const checks = publishChecks(
      [
        verdict('ben', 'approved'),
        verdict('dani', 'approved', true),
        verdict('chris', 'changes', true),
        verdict('eve', 'comment'),
      ],
      [
        {},
        { outdated: true },
        { resolved: { by: 'ben', at: '2026-12-01T00:00:00Z' } },
        { outdated: true, resolved: { by: 'ben', at: '2026-12-01T00:00:00Z' } },
      ],
      2,
    );
    expect(checks).toEqual({
      required: 2,
      approvals: ['ben'],
      staleApprovals: ['dani'],
      changes: [{ login: 'chris', stale: true }],
      openThreads: 1,
      outdatedThreads: 1,
    });
  });
});

describe('publishSummary', () => {
  it('names approvals, changes, open threads and an override', () => {
    const text = publishSummary(
      {
        required: 2,
        approvals: ['ben'],
        staleApprovals: ['dani'],
        changes: [
          { login: 'chris', stale: true },
          { login: 'fay', stale: false },
        ],
        openThreads: 1,
        outdatedThreads: 1,
      },
      true,
    );
    expect(text).toBe(
      [
        'Published this draft to the live wiki.',
        '',
        '- Approved by @ben.',
        '- Approved an earlier version: @dani.',
        '- Asked for changes: @fay.',
        '- Asked for changes before the draft last changed: @chris.',
        '- 2 review threads were still open, 1 of them outdated. They stay on this pull request and were not copied into the pages.',
        '- Published without the 2 approvals this wiki asks for (1 given).',
      ].join('\n'),
    );
  });

  it('says so when nobody approved', () => {
    const text = publishSummary(
      {
        required: 0,
        approvals: [],
        staleApprovals: [],
        changes: [],
        openThreads: 0,
        outdatedThreads: 0,
      },
      false,
    );
    expect(text).toBe('Published this draft to the live wiki.\n\n- Nobody approved it.');
  });
});

describe('the per-wiki setting', () => {
  it('reads drafts.requiredApprovals and defaults to 0', () => {
    expect(requiredApprovalsIn('')).toBe(0);
    expect(requiredApprovalsIn('validation:\n  links: error\n')).toBe(0);
    expect(requiredApprovalsIn('drafts:\n  requiredApprovals: 2\n')).toBe(2);
  });

  it('refuses values that are not a whole number from 0 to 20', () => {
    expect(requiredApprovalsIn('drafts:\n  requiredApprovals: -1\n')).toBeUndefined();
    expect(requiredApprovalsIn('drafts:\n  requiredApprovals: 1.5\n')).toBeUndefined();
    expect(requiredApprovalsIn('drafts:\n  requiredApprovals: 21\n')).toBeUndefined();
    expect(requiredApprovalsIn('drafts:\n  requiredApprovals: two\n')).toBeUndefined();
    expect(requiredApprovalsIn('drafts: [\n')).toBeUndefined();
  });

  it('is read from the wiki config file on each call', () => {
    const repos = createTestRepos({ 'hello.md': '# Hello\n' });
    try {
      const read = projectRequiredApprovals(repos.live, silentLog);
      expect(read()).toBe(0);
      mkdirSync(join(repos.live, '.gitquire'), { recursive: true });
      writeFileSync(
        join(repos.live, '.gitquire', 'config.yml'),
        'drafts:\n  requiredApprovals: 3\n',
      );
      expect(read()).toBe(3);
      writeFileSync(
        join(repos.live, '.gitquire', 'config.yml'),
        'drafts:\n  requiredApprovals: x\n',
      );
      expect(read()).toBe(0);
    } finally {
      repos.cleanup();
    }
  });
});

function fakeApi(marked: MarkedReview[] = [], failures = 0) {
  const posted: { pull: number; body: string }[] = [];
  let left = failures;
  const api = {
    kind: 'github',
    markedReviews: async () => marked,
    postVerdict: async (pull: number, body: string) => {
      if (left > 0) {
        left -= 1;
        throw new Error('GitHub is down');
      }
      posted.push({ pull, body });
      marked.push({ login: 'gitquire[bot]', bot: true, body });
    },
  } as unknown as HostReviewApi;
  return { api, posted };
}

const DECISION: PublishDecision = {
  checks: {
    required: 0,
    approvals: ['ben'],
    staleApprovals: [],
    changes: [],
    openThreads: 0,
    outdatedThreads: 0,
  },
  overridden: false,
  pull: 7,
};

const DRAFT = { slug: 'plan' } as DraftRecord;

describe('the publish summary on the pull request', () => {
  let dir: string;
  let clock: number;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'gq-summary-'));
    clock = Date.parse('2026-12-08T12:00:00Z');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function summaries(): PendingSummaryStore {
    return createSummaryStore(join(dir, 'publish-summaries.json'));
  }

  function publishing(api: HostReviewApi | undefined, pending = summaries()) {
    return createPublishing({
      reviews: { state: () => ({ verdicts: [], threads: [] }) },
      requiredApprovals: () => 0,
      api,
      log: silentLog,
      pending,
      now: () => clock,
    });
  }

  it('is posted once, by the publisher, with the published marker', async () => {
    const { api, posted } = fakeApi();
    await publishing(api).published(DRAFT, ALICE, DECISION);
    await publishing(api).published(DRAFT, ALICE, DECISION);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.pull).toBe(7);
    expect(posted[0]?.body.startsWith('**@alice** (via GitQuire):')).toBe(true);
    expect(posted[0]?.body).toContain('- Approved by @ben.');
    expect(posted[0]?.body.trimEnd().endsWith('<!-- gq:published -->')).toBe(true);
  });

  it('names a pull request, not a draft, when the pull request was not made in GitQuire', async () => {
    const { api, posted } = fakeApi();
    const adopted = { slug: 'pr-12', adopted: true } as DraftRecord;
    const decision: PublishDecision = {
      ...DECISION,
      checks: { ...DECISION.checks, changes: [{ login: 'chris', stale: true }] },
    };
    await publishing(api).published(adopted, ALICE, decision);
    expect(posted[0]?.body).toContain('Published this pull request to the live wiki.');
    expect(posted[0]?.body).toContain(
      '- Asked for changes before the pull request last changed: @chris.',
    );
    expect(posted[0]?.body).not.toContain('draft');
  });

  it('is not posted again when the pull request already has it', async () => {
    const { api, posted } = fakeApi([
      { login: 'gitquire[bot]', bot: true, body: 'x\n\n<!-- gq:published -->' },
    ]);
    await publishing(api).published(DRAFT, ALICE, DECISION);
    expect(posted).toHaveLength(0);
  });

  it('is kept on disk and retried from the follow loop with backoff until it posts', async () => {
    const { api, posted } = fakeApi([], 3);
    const publisher = publishing(api);
    await publisher.published(DRAFT, ALICE, DECISION);
    expect(posted).toHaveLength(0);
    expect(summaries().all()).toMatchObject([{ slug: 'plan', pull: 7, attempts: 1 }]);
    await publisher.follow();
    expect(summaries().all()[0]?.attempts).toBe(1);
    clock += 30_000;
    await publisher.follow();
    expect(summaries().all()[0]?.attempts).toBe(2);
    clock += 60_000;
    await publisher.follow();
    expect(summaries().all()[0]?.attempts).toBe(2);
    clock += 60_000;
    await publisher.follow();
    expect(summaries().all()[0]).toMatchObject({ attempts: 3, nextAt: clock + 300_000 });
    clock += 300_000;
    await publisher.follow();
    expect(posted).toHaveLength(1);
    expect(posted[0]?.body.trimEnd().endsWith('<!-- gq:published -->')).toBe(true);
    expect(summaries().all()).toEqual([]);
    clock += 3_600_000;
    await publisher.follow();
    expect(posted).toHaveLength(1);
  });

  it('is posted after the server restarts', async () => {
    const { api, posted } = fakeApi([], 1);
    await publishing(api).published(DRAFT, ALICE, DECISION);
    expect(posted).toHaveLength(0);
    clock += 120_000;
    const restarted = publishing(api);
    await restarted.follow();
    expect(posted).toHaveLength(1);
    expect(posted[0]?.body.startsWith('**@alice** (via GitQuire):')).toBe(true);
    expect(summaries().all()).toEqual([]);
  });

  it('is not posted twice when the server restarts after posting it but before noting it', async () => {
    const { api, posted } = fakeApi([
      { login: 'gitquire[bot]', bot: true, body: 'x\n\n<!-- gq:published -->' },
    ]);
    summaries().put({
      slug: 'plan',
      pull: 7,
      body: 'Published.\n\n<!-- gq:published -->',
      since: clock,
      attempts: 1,
      nextAt: clock,
    });
    await publishing(api).follow();
    expect(posted).toHaveLength(0);
    expect(summaries().all()).toEqual([]);
  });

  it('waits out a rate limit the host names', async () => {
    const { api } = fakeApi();
    const limited = {
      ...api,
      markedReviews: async () => {
        throw new HostRateLimitError('slow down', clock + 900_000);
      },
    } as HostReviewApi;
    await publishing(limited).published(DRAFT, ALICE, DECISION);
    expect(summaries().all()[0]?.nextAt).toBe(clock + 900_000);
  });

  it('is given up after a day of failures', async () => {
    const { api, posted } = fakeApi([], 1000);
    const publisher = publishing(api);
    await publisher.published(DRAFT, ALICE, DECISION);
    while (summaries().all().length > 0) {
      clock = summaries().all()[0]?.nextAt ?? clock;
      await publisher.follow();
    }
    expect(posted).toHaveLength(0);
    expect(clock - Date.parse('2026-12-08T12:00:00Z')).toBeGreaterThanOrEqual(SUMMARY_GIVE_UP_MS);
    expect(clock - Date.parse('2026-12-08T12:00:00Z')).toBeLessThan(SUMMARY_GIVE_UP_MS + 3_600_000);
  });

  it('is not posted without a pull request or a host', async () => {
    const { api, posted } = fakeApi();
    await publishing(api).published(DRAFT, ALICE, { ...DECISION, pull: undefined });
    await publishing(undefined).published(DRAFT, ALICE, DECISION);
    expect(posted).toHaveLength(0);
  });
});

let repos: TestRepos;
let drafts: DraftService;
let http: DraftsHttp;
let signedIn: SessionUser;
let slug: string;
let required: number;
let draftDir: string;
let summaries: PublishDecision[];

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

function commit(content: string): void {
  writeFileSync(join(draftDir, 'hello.md'), content);
  git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qam', 'edit'], draftDir);
}

async function approveAs(user: SessionUser): Promise<void> {
  signedIn = user;
  const answer = await call(`${base()}/review`, {
    method: 'POST',
    body: { verdict: 'approved', note: '' },
  });
  expect(answer.status).toBe(200);
  signedIn = ALICE;
}

beforeEach(async () => {
  required = 0;
  summaries = [];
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
  const publishing = createPublishing({
    reviews,
    requiredApprovals: () => required,
    api: undefined,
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
    publishing: {
      ...publishing,
      published: async (draft, user, decision) => {
        summaries.push(decision);
        await publishing.published(draft, user, decision);
      },
    },
  });
  const draft = await drafts.create(ALICE, 'Plan');
  slug = draft.slug;
  await instances.ensure(draft);
  draftDir = instances.dir(slug);
  commit('# Hello\n\nFirst paragraph, changed.\n');
});

afterEach(() => repos.cleanup());

describe('publishing with the approval rule', () => {
  it('reports the rule in the drafts list', async () => {
    required = 2;
    const list = await call('/api/gitquire/drafts');
    expect(list.json.requiredApprovals).toBe(2);
  });

  it('publishes as before when the wiki needs no approvals', async () => {
    const answer = await call(`${base()}/publish`, { method: 'POST' });
    expect(answer.status).toBe(200);
    expect(answer.json.draft).toMatchObject({ status: 'published' });
    expect(summaries[0]).toMatchObject({ overridden: false, checks: { required: 0 } });
  });

  it('refuses with approvals-needed until enough current approvals are given', async () => {
    required = 2;
    await approveAs(BOB);
    const refused = await call(`${base()}/publish`, { method: 'POST' });
    expect(refused.status).toBe(409);
    expect(refused.json.error).toBe('approvals-needed');
    expect(drafts.get(slug)?.status).toBe('draft');
    await approveAs(CAROL);
    const answer = await call(`${base()}/publish`, { method: 'POST' });
    expect(answer.status).toBe(200);
    expect(summaries[0]?.checks.approvals.sort()).toEqual(['bob', 'carol']);
  });

  it('does not count an approval of an earlier version', async () => {
    required = 1;
    await approveAs(BOB);
    commit('# Hello\n\nFirst paragraph, changed again.\n');
    const refused = await call(`${base()}/publish`, { method: 'POST' });
    expect(refused.json.error).toBe('approvals-needed');
  });

  it('publishes anyway when the person asks, and says so in the summary', async () => {
    required = 1;
    const thread = await call(`${base()}/threads`, {
      method: 'POST',
      body: { path: 'hello.md', anchor: ANCHOR, body: 'Is this right?' },
    });
    expect(thread.status).toBe(201);
    const answer = await call(`${base()}/publish`, { method: 'POST', body: { force: true } });
    expect(answer.status).toBe(200);
    expect(summaries[0]).toMatchObject({
      overridden: true,
      checks: { required: 1, approvals: [], openThreads: 1 },
    });
  });

  it('never lets an assistant publish, with or without force', async () => {
    for (const body of [{}, { force: true }]) {
      const answer = await call(`${base()}/publish`, {
        method: 'POST',
        body,
        headers: { [REVIEW_AGENT_HEADER]: '1' },
      });
      expect(answer.status).toBe(403);
      expect(answer.json.error).toBe('agents-not-allowed');
    }
    expect(drafts.get(slug)?.status).toBe('draft');
  });

  it('refuses a force flag that is not a boolean', async () => {
    required = 1;
    const answer = await call(`${base()}/publish`, { method: 'POST', body: { force: 'yes' } });
    expect(answer.status).toBe(400);
  });
});
