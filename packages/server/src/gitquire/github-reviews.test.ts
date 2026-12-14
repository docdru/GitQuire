import { describe, expect, it } from 'vitest';
import { createGitHubPullsClient, GitHubRequestError, HostRateLimitError } from './github-pulls.ts';
import type { HostReviewApi } from './reviews/host.ts';

interface Seen {
  url: string;
  method: string;
  accept: string | null;
  body: Record<string, unknown> | undefined;
}

interface Answer {
  status: number;
  body?: unknown;
  text?: string;
  headers?: Record<string, string>;
}

function github(answers: Answer[], apiUrl?: string): { api: HostReviewApi; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer ghs_app');
    seen.push({
      url: String(input),
      method: init?.method ?? 'GET',
      accept: headers.get('accept'),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    const next = answers.shift();
    if (next === undefined) throw new Error('no more answers');
    const text = next.text ?? (next.body === undefined ? '' : JSON.stringify(next.body));
    return new Response(text === '' ? null : text, {
      status: next.status,
      ...(next.headers === undefined ? {} : { headers: next.headers }),
    });
  }) as typeof fetch;
  const client = createGitHubPullsClient(
    { owner: 'docdru', name: 'wiki' },
    { token: () => 'ghs_app', fetch, retry: { delaysMs: [] }, ...(apiUrl ? { apiUrl } : {}) },
  );
  if (client.reviews === undefined) throw new Error('no review api');
  return { api: client.reviews, seen };
}

const POSTED = {
  id: 2601,
  html_url: 'https://github.com/docdru/wiki/pull/6#discussion_r2601',
  updated_at: '2026-12-08T10:00:00Z',
  user: { login: 'gitquire[bot]' },
  line: 12,
  side: 'RIGHT',
  pull_request_review_id: 77,
};

const THREAD_NODE = {
  id: 'PRRT_kwDOA',
  isResolved: true,
  isOutdated: false,
  path: 'rabbit-story.md',
  line: 35,
  startLine: 33,
  originalLine: 35,
  originalStartLine: 33,
  diffSide: 'RIGHT',
  subjectType: 'LINE',
  resolvedBy: { login: 'docdru' },
  comments: {
    totalCount: 2,
    nodes: [
      {
        databaseId: 2601,
        body: '**@anna** (via GitQuire):\n\nHi\n\n<!-- gq:r-aaaaaa --><!-- gq:rc-bbbbbb -->',
        url: 'https://github.com/docdru/wiki/pull/6#discussion_r2601',
        createdAt: '2026-12-08T10:00:00Z',
        updatedAt: '2026-12-08T10:00:00Z',
        author: { login: 'gitquire', __typename: 'Bot' },
        originalCommit: { oid: 'aaa111' },
      },
      {
        databaseId: 2602,
        body: 'Fixed.',
        url: 'https://github.com/docdru/wiki/pull/6#discussion_r2602',
        createdAt: '2026-12-08T10:05:00Z',
        updatedAt: '2026-12-08T10:06:00Z',
        author: { login: 'docdru', __typename: 'User' },
        originalCommit: { oid: 'aaa111' },
      },
    ],
  },
};

function threadsPage(nodes: unknown[], hasNextPage = false, endCursor: string | null = null) {
  return {
    status: 200,
    body: {
      data: {
        repository: {
          pullRequest: { reviewThreads: { pageInfo: { hasNextPage, endCursor }, nodes } },
        },
      },
    },
  };
}

describe('GitHub review mirror', () => {
  it('posts a range comment with line, start_line and side, never position (RG1, RG3)', async () => {
    const { api, seen } = github([{ status: 201, body: POSTED }]);
    const posted = await api.postThread(
      6,
      { path: 'rabbit-story.md', side: 'new', lines: [33, 35], commitId: 'head1' },
      'body',
    );
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: 'https://api.github.com/repos/docdru/wiki/pulls/6/comments',
      body: {
        body: 'body',
        commit_id: 'head1',
        path: 'rabbit-story.md',
        start_line: 33,
        start_side: 'RIGHT',
        line: 35,
        side: 'RIGHT',
      },
    });
    expect(posted).toEqual({
      threadId: 'comment:2601',
      comment: {
        id: 2601,
        url: POSTED.html_url,
        updatedAt: POSTED.updated_at,
        login: 'gitquire[bot]',
      },
    });
  });

  it('sends a suggestion block byte for byte on the lines it replaces (RG11)', async () => {
    const { api, seen } = github([{ status: 201, body: POSTED }]);
    expect(api.suggestionBlocks).toBe(true);
    const body = 'Better:\n\n```suggestion\nLine one\nline two.\n```\n\n<!-- gq:r-aaaaaa -->';
    await api.postThread(
      6,
      { path: 'rabbit-story.md', side: 'new', lines: [33, 34], commitId: 'head1' },
      body,
    );
    expect(seen[0]?.body).toMatchObject({ body, start_line: 33, line: 34, side: 'RIGHT' });
  });

  it('posts a single old-side line as LEFT and a whole page as a file comment (RG2, RG4)', async () => {
    const { api, seen } = github([
      { status: 201, body: POSTED },
      { status: 201, body: POSTED },
    ]);
    await api.postThread(6, { path: 'a.md', side: 'old', lines: [12, 12], commitId: 'h' }, 'x');
    await api.postThread(6, { path: 'a.md', side: 'new', commitId: 'h' }, 'y');
    expect(seen[0]?.body).toEqual({
      body: 'x',
      commit_id: 'h',
      path: 'a.md',
      line: 12,
      side: 'LEFT',
    });
    expect(seen[1]?.body).toEqual({
      body: 'y',
      commit_id: 'h',
      path: 'a.md',
      subject_type: 'file',
    });
  });

  it('turns a 422 for a line outside the diff into a refusal (RG5)', async () => {
    const { api } = github([
      {
        status: 422,
        body: {
          message: 'Validation Failed',
          errors: [
            { resource: 'PullRequestReviewComment', field: 'pull_request_review_thread.line' },
          ],
        },
      },
    ]);
    await expect(
      api.postThread(6, { path: 'a.md', side: 'new', lines: [60, 60], commitId: 'h' }, 'x'),
    ).rejects.toMatchObject({ name: 'GitHubRequestError', status: 422 });
  });

  it('replies to the root comment, edits and deletes by comment id (RG6, RG8)', async () => {
    const { api, seen } = github([
      { status: 201, body: { ...POSTED, id: 2603 } },
      { status: 200, body: { ...POSTED, body: 'new' } },
      { status: 204 },
      { status: 404, body: { message: 'Not Found' } },
    ]);
    const ref = { threadId: 'PRRT_kwDOA', path: 'a.md', rootCommentId: 2601 };
    expect((await api.reply(6, ref, 'r')).id).toBe(2603);
    await api.edit(6, ref, 2601, 'new');
    await api.remove(6, ref, 2601);
    await api.remove(6, ref, 2601);
    expect(
      seen.map((call) => `${call.method} ${call.url.replace('https://api.github.com', '')}`),
    ).toEqual([
      'POST /repos/docdru/wiki/pulls/6/comments/2601/replies',
      'PATCH /repos/docdru/wiki/pulls/comments/2601',
      'DELETE /repos/docdru/wiki/pulls/comments/2601',
      'DELETE /repos/docdru/wiki/pulls/comments/2601',
    ]);
  });

  it('reads threads through GraphQL, paging, with resolved, outdated and REST ids (RG13, RG15)', async () => {
    const outdated = {
      ...THREAD_NODE,
      id: 'PRRT_2',
      isResolved: false,
      isOutdated: true,
      line: null,
      startLine: null,
      originalLine: 12,
      originalStartLine: null,
      resolvedBy: null,
      comments: { totalCount: 101, nodes: [THREAD_NODE.comments.nodes[1]] },
    };
    const file = { ...THREAD_NODE, id: 'PRRT_3', subjectType: 'FILE', line: 1, isResolved: false };
    const { api, seen } = github([
      threadsPage([THREAD_NODE], true, 'c1'),
      threadsPage([outdated, file]),
    ]);
    const threads = await api.threads(6);
    expect(seen[0]?.url).toBe('https://api.github.com/graphql');
    expect(seen[1]?.body?.variables).toMatchObject({ number: 6, after: 'c1' });
    expect(threads[0]).toMatchObject({
      threadId: 'PRRT_kwDOA',
      side: 'new',
      lines: [33, 35],
      outdated: false,
      resolvedBy: 'docdru',
      complete: true,
      originalSha: 'aaa111',
    });
    expect(threads[0]?.comments.map((comment) => [comment.id, comment.login, comment.bot])).toEqual(
      [
        [2601, 'gitquire', true],
        [2602, 'docdru', false],
      ],
    );
    expect(threads[1]).toMatchObject({
      outdated: true,
      originalLines: [12, 12],
      resolvedBy: null,
      complete: false,
    });
    expect(threads[1]?.lines).toBeUndefined();
    expect(threads[2]).toMatchObject({ file: true });
    expect(threads[2]?.lines).toBeUndefined();
  });

  it('uses the GraphQL address of GitHub Enterprise', async () => {
    const { api, seen } = github([threadsPage([])], 'https://ghe.example/api/v3');
    await api.threads(1);
    expect(seen[0]?.url).toBe('https://ghe.example/api/graphql');
  });

  it('resolves through GraphQL, finding the thread of a freshly posted comment (RG14)', async () => {
    const { api, seen } = github([
      threadsPage([THREAD_NODE]),
      { status: 200, body: { data: { resolveReviewThread: { thread: { id: 'PRRT_kwDOA' } } } } },
      { status: 200, body: { data: { unresolveReviewThread: { thread: { id: 'PRRT_kwDOA' } } } } },
    ]);
    await api.resolve?.(6, { threadId: 'comment:2601', path: 'a.md' }, true);
    await api.resolve?.(6, { threadId: 'PRRT_kwDOA', path: 'a.md' }, false);
    expect(String(seen[1]?.body?.query)).toContain('resolveReviewThread');
    expect(seen[1]?.body?.variables).toEqual({ id: 'PRRT_kwDOA' });
    expect(String(seen[2]?.body?.query)).toContain('unresolveReviewThread');
  });

  it('reports GraphQL errors as refusals', async () => {
    const { api } = github([
      {
        status: 200,
        body: { errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible' }] },
      },
    ]);
    await expect(api.threads(6)).rejects.toBeInstanceOf(GitHubRequestError);
  });

  it('posts a verdict only as a COMMENT review and imports approvals by people (RG9, RG10)', async () => {
    const { api, seen } = github([
      { status: 200, body: { id: 1, state: 'COMMENTED' } },
      {
        status: 200,
        body: [
          { id: 1, state: 'COMMENTED', body: '', user: { login: 'bob', type: 'User' } },
          {
            id: 2,
            state: 'APPROVED',
            body: 'Fine',
            user: { login: 'bob', type: 'User' },
            submitted_at: '2026-12-08T11:00:00Z',
            commit_id: 'head2',
          },
          { id: 3, state: 'CHANGES_REQUESTED', body: '', user: { login: 'app', type: 'Bot' } },
          { id: 4, state: 'CHANGES_REQUESTED', body: 'No', user: { login: 'carol', type: 'User' } },
        ],
      },
    ]);
    await api.postVerdict(6, 'verdict', undefined);
    expect(seen[0]?.body).toEqual({ event: 'COMMENT', body: 'verdict' });
    expect(await api.verdicts(6)).toEqual([
      {
        id: 2,
        login: 'bob',
        verdict: 'approved',
        body: 'Fine',
        at: '2026-12-08T11:00:00Z',
        commitId: 'head2',
      },
      { id: 4, login: 'carol', verdict: 'changes', body: 'No', at: '' },
    ]);
  });

  it('lists reviews that carry GitQuire markers with who posted them', async () => {
    const { api } = github([
      {
        status: 200,
        body: [
          { id: 1, state: 'COMMENTED', body: 'plain', user: { login: 'bob', type: 'User' } },
          {
            id: 2,
            state: 'COMMENTED',
            body: 'Approved.\n\n<!-- gq:v:anna%7Ct1 -->',
            user: { login: 'app[bot]', type: 'Bot' },
          },
        ],
      },
    ]);
    expect(await api.markedReviews(6)).toEqual([
      { login: 'app[bot]', bot: true, body: 'Approved.\n\n<!-- gq:v:anna%7Ct1 -->' },
    ]);
  });

  it('reads the diff as text and gives up quietly on a diff that is too large', async () => {
    const { api, seen } = github([
      { status: 200, text: 'diff --git a/a.md b/a.md\n' },
      { status: 406, body: { message: 'too large' } },
    ]);
    expect(await api.diff(6)).toBe('diff --git a/a.md b/a.md\n');
    expect(seen[0]?.accept).toBe('application/vnd.github.diff');
    expect(await api.diff(6)).toBeUndefined();
  });

  it('stops at a rate limit with the time GitHub names (RG18)', async () => {
    const { api } = github([
      {
        status: 403,
        body: { message: 'API rate limit exceeded' },
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' },
      },
    ]);
    const err = await api.threads(6).catch((caught: unknown) => caught);
    expect(err).toBeInstanceOf(HostRateLimitError);
    expect((err as HostRateLimitError).untilMs).toBe(1_800_000_000_000);
  });
});
