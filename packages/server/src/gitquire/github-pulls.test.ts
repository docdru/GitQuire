import { describe, expect, it } from 'vitest';
import { GitHubUnavailableError } from './github-app.ts';
import { createGitHubPullsClient, GitHubRequestError } from './github-pulls.ts';

interface Seen {
  url: string;
  method: string;
  auth: string | null;
  body: unknown;
}

function fakeFetch(answers: Array<{ status: number; body?: unknown }>) {
  const seen: Seen[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seen.push({
      url: String(input),
      method: init?.method ?? 'GET',
      auth: headers.get('authorization'),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    const next = answers.shift();
    if (next === undefined) throw new Error('no more answers');
    const text = next.body === undefined ? '' : JSON.stringify(next.body);
    return new Response(text === '' ? null : text, { status: next.status });
  };
  return { fetch: impl as typeof fetch, seen };
}

const repo = { owner: 'acme', name: 'notes' };
const noRetry = { delaysMs: [] };

const rawPull = {
  number: 3,
  title: 'Q3 report',
  html_url: 'https://github.com/acme/notes/pull/3',
  head: { ref: 'report/q3' },
  base: { ref: 'main' },
  draft: false,
  user: { login: 'alice' },
  updated_at: '2026-11-10T09:00:00Z',
};

describe('createGitHubPullsClient', () => {
  it('lists open pull requests with the installation token', async () => {
    const { fetch, seen } = fakeFetch([{ status: 200, body: [rawPull, { number: 'bad' }] }]);
    const client = createGitHubPullsClient(repo, { token: () => 'ghs_x', fetch, retry: noRetry });
    expect(await client.listOpenPullRequests()).toEqual([
      {
        number: 3,
        title: 'Q3 report',
        url: 'https://github.com/acme/notes/pull/3',
        head: 'report/q3',
        base: 'main',
        draft: false,
        author: 'alice',
        updatedAt: '2026-11-10T09:00:00Z',
      },
    ]);
    expect(seen[0]?.url).toBe(
      'https://api.github.com/repos/acme/notes/pulls?state=open&per_page=50',
    );
    expect(seen[0]?.auth).toBe('Bearer ghs_x');
  });

  it('creates a pull request that maintainers can modify', async () => {
    const { fetch, seen } = fakeFetch([{ status: 201, body: rawPull }]);
    const client = createGitHubPullsClient(repo, {
      token: () => 'ghs_x',
      fetch,
      apiUrl: 'https://ghe.example.com/api/v3/',
      retry: noRetry,
    });
    const pull = await client.createPullRequest({
      title: 'Q3 report',
      body: 'Please review.',
      head: 'report/q3',
      base: 'main',
    });
    expect(pull.number).toBe(3);
    expect(seen[0]?.url).toBe('https://ghe.example.com/api/v3/repos/acme/notes/pulls');
    expect(seen[0]?.method).toBe('POST');
    expect(seen[0]?.body).toEqual({
      title: 'Q3 report',
      body: 'Please review.',
      head: 'report/q3',
      base: 'main',
      draft: false,
      maintainer_can_modify: true,
    });
  });

  it('reports validation failures with GitHub details', async () => {
    const { fetch } = fakeFetch([
      {
        status: 422,
        body: {
          message: 'Validation Failed',
          errors: [{ message: 'A pull request already exists for acme:report/q3.' }],
        },
      },
    ]);
    const client = createGitHubPullsClient(repo, { token: () => 'ghs_x', fetch, retry: noRetry });
    const attempt = client.createPullRequest({ title: 't', body: '', head: 'a', base: 'main' });
    await expect(attempt).rejects.toBeInstanceOf(GitHubRequestError);
    await expect(attempt).rejects.toThrow(/already exists/);
  });

  it('checks branches and caches the default branch', async () => {
    const { fetch, seen } = fakeFetch([
      { status: 200, body: { name: 'report/q3' } },
      { status: 404, body: { message: 'Branch not found' } },
      { status: 200, body: { default_branch: 'trunk' } },
    ]);
    const client = createGitHubPullsClient(repo, { token: () => 'ghs_x', fetch, retry: noRetry });
    expect(await client.branchExists('report/q3')).toBe(true);
    expect(await client.branchExists('nope')).toBe(false);
    expect(await client.defaultBranch()).toBe('trunk');
    expect(await client.defaultBranch()).toBe('trunk');
    expect(seen).toHaveLength(3);
    expect(seen[0]?.url).toBe('https://api.github.com/repos/acme/notes/branches/report%2Fq3');
  });

  it('treats missing tokens and server errors as GitHub being unavailable', async () => {
    const missing = createGitHubPullsClient(repo, {
      token: () => undefined,
      fetch: fakeFetch([]).fetch,
      retry: noRetry,
    });
    await expect(missing.listOpenPullRequests()).rejects.toBeInstanceOf(GitHubUnavailableError);

    const { fetch } = fakeFetch([{ status: 502 }, { status: 200, body: [] }]);
    const retried = createGitHubPullsClient(repo, {
      token: () => 'ghs_x',
      fetch,
      retry: { delaysMs: [1], sleep: async () => {} },
    });
    expect(await retried.listOpenPullRequests()).toEqual([]);
  });
});

describe('pull requests proposed on GitHub', () => {
  const fullPull = {
    number: 12,
    title: 'Fix typos',
    html_url: 'https://github.com/acme/notes/pull/12',
    head: { ref: 'docs/typos', sha: 'f'.repeat(40), repo: { id: 5, full_name: 'acme/notes' } },
    base: { ref: 'main', repo: { id: 5 } },
    user: { id: 77, login: 'lena' },
    requested_reviewers: [{ login: 'bob' }, null],
    updated_at: '2026-12-09T09:00:00Z',
  };

  it('lists open pull requests with head, author, fork and requested reviewers', async () => {
    const fork = {
      ...fullPull,
      number: 15,
      head: { ref: 'main', sha: 'e'.repeat(40), repo: { id: 9, full_name: 'mvidal/notes' } },
    };
    const gone = { ...fullPull, number: 16, head: { ref: 'x', sha: 'd'.repeat(40), repo: null } };
    const { fetch, seen } = fakeFetch([{ status: 200, body: [fullPull, fork, gone, rawPull] }]);
    const client = createGitHubPullsClient(repo, { token: () => 'ghs_x', fetch, retry: noRetry });
    const pulls = (await client.openPulls?.()) ?? [];
    expect(pulls.map((pull) => [pull.number, pull.fork, pull.headRepo])).toEqual([
      [12, false, 'acme/notes'],
      [15, true, 'mvidal/notes'],
      [16, true, ''],
    ]);
    expect(pulls[0]).toMatchObject({ author: { id: 77, login: 'lena' }, requested: ['bob'] });
    expect(seen[0]?.url).toBe(
      'https://api.github.com/repos/acme/notes/pulls?state=open&per_page=100',
    );
  });

  it('reads the changed files of a pull request as pages', async () => {
    const { fetch } = fakeFetch([
      {
        status: 200,
        body: [
          { filename: 'a.md', status: 'added' },
          { filename: 'b.md', status: 'removed' },
          { filename: 'c.md', status: 'modified' },
          { filename: 'new.md', status: 'renamed', previous_filename: 'old.md' },
        ],
      },
    ]);
    const client = createGitHubPullsClient(repo, { token: () => 'ghs_x', fetch, retry: noRetry });
    expect(await client.pullFiles?.(12)).toEqual([
      { path: 'a.md', change: 'added' },
      { path: 'b.md', change: 'deleted' },
      { path: 'c.md', change: 'modified' },
      { path: 'old.md', change: 'deleted' },
      { path: 'new.md', change: 'added' },
    ]);
  });

  it('squash-merges a pull request and reports a refusal as a conflict', async () => {
    const { fetch, seen } = fakeFetch([
      { status: 200, body: { sha: 'm'.repeat(40), merged: true } },
      { status: 405, body: { message: 'Pull Request is not mergeable' } },
    ]);
    const client = createGitHubPullsClient(repo, { token: () => 'ghs_x', fetch, retry: noRetry });
    expect(await client.mergePull?.(12, { title: 'Fix typos (#12)', sha: 'f'.repeat(40) })).toEqual(
      { ok: true, sha: 'm'.repeat(40) },
    );
    expect(seen[0]).toMatchObject({
      method: 'PUT',
      url: 'https://api.github.com/repos/acme/notes/pulls/12/merge',
      body: { merge_method: 'squash', commit_title: 'Fix typos (#12)', sha: 'f'.repeat(40) },
    });
    expect(await client.mergePull?.(12, { title: 'Fix typos (#12)' })).toEqual({
      ok: false,
      reason: 'conflict',
      message: 'Pull Request is not mergeable',
    });
  });
});
