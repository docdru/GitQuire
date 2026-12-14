import type { ChangedPage } from './drafts/model.ts';
import { GitHubUnavailableError, type RetryOptions, retryWhileUnavailable } from './github-app.ts';
import { createGitHubReviews } from './github-reviews.ts';
import type { GitHubRepoRef } from './repo-ref.ts';
import type { HostReviewApi } from './reviews/host.ts';

const GITHUB_API_VERSION = '2022-11-28';

export class GitHubRequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'GitHubRequestError';
    this.status = status;
  }
}

export class HostRateLimitError extends GitHubUnavailableError {
  readonly untilMs: number;
  constructor(message: string, untilMs: number) {
    super(message);
    this.name = 'HostRateLimitError';
    this.untilMs = untilMs;
  }
}

export interface HostCallInit {
  method?: string;
  body?: unknown;
  accept?: string;
  url?: string;
}

export interface HostAnswer {
  status: number;
  body: unknown;
  text: string;
}

export type HostCall = (path: string, init?: HostCallInit) => Promise<HostAnswer>;

const SECONDARY_LIMIT_MS = 60_000;

export function rateLimitUntil(
  status: number,
  headers: Headers,
  text: string,
  nowMs: number,
): number | undefined {
  if (status !== 403 && status !== 429) return undefined;
  const retryAfter = Number(headers.get('retry-after') ?? '');
  if (Number.isFinite(retryAfter) && retryAfter > 0) return nowMs + retryAfter * 1000;
  if (headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(headers.get('x-ratelimit-reset') ?? '');
    return Number.isFinite(reset) && reset > 0 ? reset * 1000 : nowMs + SECONDARY_LIMIT_MS;
  }
  if (/rate limit/i.test(text) || status === 429) return nowMs + SECONDARY_LIMIT_MS;
  return undefined;
}

export interface PullRequestSummary {
  number: number;
  title: string;
  url: string;
  head: string;
  base: string;
  draft: boolean;
  author: string;
  updatedAt: string;
}

export interface CreatePullRequestInput {
  title: string;
  body: string;
  head: string;
  base: string;
  draft?: boolean;
}

export interface PullRequestState {
  number: number;
  state: 'open' | 'closed';
  merged: boolean;
  mergeable: boolean | null;
}

export interface GitHubPullsClient {
  listOpenPullRequests: () => Promise<PullRequestSummary[]>;
  createPullRequest: (input: CreatePullRequestInput) => Promise<PullRequestSummary>;
  branchExists: (branch: string) => Promise<boolean>;
  defaultBranch: () => Promise<string>;
  mergedPullHeads?: (branch: string) => Promise<string[]>;
  collaborators?: () => Promise<RepoCollaborator[]>;
}

export interface RepoCollaborator {
  id: number;
  login: string;
  avatarUrl: string;
}

export interface HostPull {
  number: number;
  title: string;
  url: string;
  head: string;
  headSha: string;
  headRepo: string;
  base: string;
  fork: boolean;
  draft: boolean;
  author: { id: number; login: string };
  requested: string[];
  updatedAt: string;
}

export type MergeResult =
  | { ok: true; sha?: string }
  | { ok: false; reason: 'conflict'; message: string };

export interface MergeInput {
  title: string;
  sha?: string;
}

export interface GitHubDraftsClient extends GitHubPullsClient {
  branchSha: (branch: string) => Promise<string | undefined>;
  createBranchAt: (branch: string, sha: string) => Promise<void>;
  deleteBranch: (branch: string) => Promise<void>;
  pullState: (number: number) => Promise<PullRequestState>;
  closePull: (number: number) => Promise<void>;
  openPulls?: () => Promise<HostPull[]>;
  pullFiles?: (number: number) => Promise<ChangedPage[]>;
  mergePull?: (number: number, input: MergeInput) => Promise<MergeResult>;
  reviews?: HostReviewApi;
}

export interface GitHubPullsDeps {
  token: () => string | undefined;
  apiUrl?: string;
  fetch?: typeof fetch;
  retry?: RetryOptions;
}

export function toSummary(raw: Record<string, unknown>): PullRequestSummary | undefined {
  const head = raw.head as { ref?: unknown } | undefined;
  const base = raw.base as { ref?: unknown } | undefined;
  const user = raw.user as { login?: unknown } | undefined;
  if (
    typeof raw.number !== 'number' ||
    typeof raw.title !== 'string' ||
    typeof raw.html_url !== 'string' ||
    typeof head?.ref !== 'string' ||
    typeof base?.ref !== 'string'
  ) {
    return undefined;
  }
  return {
    number: raw.number,
    title: raw.title,
    url: raw.html_url,
    head: head.ref,
    base: base.ref,
    draft: raw.draft === true,
    author: typeof user?.login === 'string' ? user.login : '',
    updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : '',
  };
}

export function toHostPull(raw: Record<string, unknown>): HostPull | undefined {
  const head = raw.head as
    | { ref?: unknown; sha?: unknown; repo?: { id?: unknown; full_name?: unknown } | null }
    | undefined;
  const base = raw.base as { ref?: unknown; repo?: { id?: unknown } | null } | undefined;
  const user = raw.user as { id?: unknown; login?: unknown } | undefined;
  if (
    typeof raw.number !== 'number' ||
    typeof raw.title !== 'string' ||
    typeof raw.html_url !== 'string' ||
    typeof head?.ref !== 'string' ||
    typeof head.sha !== 'string' ||
    typeof base?.ref !== 'string' ||
    typeof user?.id !== 'number' ||
    typeof user.login !== 'string'
  ) {
    return undefined;
  }
  const headRepoId = head.repo?.id;
  const sameRepo = typeof headRepoId === 'number' && headRepoId === base.repo?.id;
  const reviewers = Array.isArray(raw.requested_reviewers) ? raw.requested_reviewers : [];
  return {
    number: raw.number,
    title: raw.title,
    url: raw.html_url,
    head: head.ref,
    headSha: head.sha,
    headRepo: typeof head.repo?.full_name === 'string' ? head.repo.full_name : '',
    base: base.ref,
    fork: !sameRepo,
    draft: raw.draft === true,
    author: { id: user.id, login: user.login },
    requested: reviewers.flatMap((entry) => {
      const login = (entry as { login?: unknown } | null)?.login;
      return typeof login === 'string' ? [login] : [];
    }),
    updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : '',
  };
}

export function pullFilePages(body: readonly unknown[]): ChangedPage[] {
  const pages: ChangedPage[] = [];
  for (const raw of body) {
    const file = raw as { filename?: unknown; status?: unknown; previous_filename?: unknown };
    if (typeof file.filename !== 'string') continue;
    const status = file.status;
    if (status === 'renamed' && typeof file.previous_filename === 'string') {
      pages.push({ path: file.previous_filename, change: 'deleted' });
      pages.push({ path: file.filename, change: 'added' });
      continue;
    }
    const change =
      status === 'added'
        ? 'added'
        : status === 'removed' || status === 'deleted'
          ? 'deleted'
          : 'modified';
    pages.push({ path: file.filename, change });
  }
  return pages;
}

export function createGitHubPullsClient(
  repo: GitHubRepoRef,
  deps: GitHubPullsDeps,
): GitHubDraftsClient {
  const doFetch = deps.fetch ?? fetch;
  const apiUrl = (deps.apiUrl ?? 'https://api.github.com').replace(/\/+$/, '');
  const repoPath = `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;

  async function call(path: string, init: HostCallInit = {}): Promise<HostAnswer> {
    const token = deps.token();
    if (token === undefined) {
      throw new GitHubUnavailableError('No GitHub App installation token is available yet.');
    }
    let response: Response;
    try {
      response = await doFetch(init.url ?? `${apiUrl}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          Accept: init.accept ?? 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'User-Agent': 'GitQuire',
          'X-GitHub-Api-Version': GITHUB_API_VERSION,
          ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
    } catch (err) {
      throw new GitHubUnavailableError(
        `Could not reach GitHub: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (response.status >= 500) {
      throw new GitHubUnavailableError(`GitHub answered HTTP ${response.status}.`);
    }
    const text = await response.text();
    const until = rateLimitUntil(response.status, response.headers, text, Date.now());
    if (until !== undefined) {
      throw new HostRateLimitError(`GitHub rate limit (HTTP ${response.status}).`, until);
    }
    let body: unknown;
    try {
      body = text === '' ? undefined : JSON.parse(text);
    } catch {
      body = undefined;
    }
    return { status: response.status, body, text };
  }

  function fail(status: number, body: unknown, what: string): never {
    const raw = (body as { message?: unknown } | undefined)?.message;
    const message = typeof raw === 'string' ? raw : 'no message';
    const errors = (body as { errors?: Array<{ message?: unknown }> } | undefined)?.errors;
    const detail = Array.isArray(errors)
      ? errors
          .map((e) => (typeof e.message === 'string' ? e.message : ''))
          .filter((m) => m !== '')
          .join('; ')
      : '';
    throw new GitHubRequestError(
      status,
      `${what} failed (HTTP ${status}: ${message}${detail === '' ? '' : ` — ${detail}`}).`,
    );
  }

  async function listOpenPullRequests(): Promise<PullRequestSummary[]> {
    const { status, body } = await call(`${repoPath}/pulls?state=open&per_page=50`);
    if (status !== 200 || !Array.isArray(body)) fail(status, body, 'Listing pull requests');
    return body
      .map((raw) => toSummary(raw as Record<string, unknown>))
      .filter((pr): pr is PullRequestSummary => pr !== undefined);
  }

  async function openPulls(): Promise<HostPull[]> {
    const { status, body } = await call(`${repoPath}/pulls?state=open&per_page=100`);
    if (status !== 200 || !Array.isArray(body)) fail(status, body, 'Listing pull requests');
    return body
      .map((raw) => toHostPull(raw as Record<string, unknown>))
      .filter((pr): pr is HostPull => pr !== undefined);
  }

  async function pullFiles(number: number): Promise<ChangedPage[]> {
    const { status, body } = await call(`${repoPath}/pulls/${number}/files?per_page=100`);
    if (status !== 200 || !Array.isArray(body)) fail(status, body, 'Listing changed files');
    return pullFilePages(body);
  }

  async function mergePull(number: number, input: MergeInput): Promise<MergeResult> {
    const { status, body } = await call(`${repoPath}/pulls/${number}/merge`, {
      method: 'PUT',
      body: {
        merge_method: 'squash',
        commit_title: input.title,
        ...(input.sha === undefined ? {} : { sha: input.sha }),
      },
    });
    if (status === 200) {
      const sha = (body as { sha?: unknown } | undefined)?.sha;
      return typeof sha === 'string' ? { ok: true, sha } : { ok: true };
    }
    if (status === 405 || status === 409) {
      const raw = (body as { message?: unknown } | undefined)?.message;
      return {
        ok: false,
        reason: 'conflict',
        message:
          typeof raw === 'string' && raw !== '' ? raw : 'GitHub cannot merge this pull request.',
      };
    }
    return fail(status, body, 'Merging the pull request');
  }

  async function createPullRequest(input: CreatePullRequestInput): Promise<PullRequestSummary> {
    const { status, body } = await call(`${repoPath}/pulls`, {
      method: 'POST',
      body: {
        title: input.title,
        body: input.body,
        head: input.head,
        base: input.base,
        draft: input.draft ?? false,
        maintainer_can_modify: true,
      },
    });
    const summary =
      status === 201 && typeof body === 'object' && body !== null
        ? toSummary(body as Record<string, unknown>)
        : undefined;
    if (summary === undefined) fail(status, body, 'Opening the pull request');
    return summary;
  }

  async function branchExists(branch: string): Promise<boolean> {
    const { status, body } = await call(`${repoPath}/branches/${encodeURIComponent(branch)}`);
    if (status === 200) return true;
    if (status === 404) return false;
    return fail(status, body, 'Checking the branch');
  }

  async function mergedPullHeads(branch: string): Promise<string[]> {
    const head = encodeURIComponent(`${repo.owner}:${branch}`);
    const { status, body } = await call(`${repoPath}/pulls?state=closed&head=${head}&per_page=20`);
    if (status !== 200 || !Array.isArray(body)) fail(status, body, 'Listing merged pull requests');
    const heads: string[] = [];
    for (const raw of body as Array<{ merged_at?: unknown; head?: { sha?: unknown } }>) {
      if (typeof raw.merged_at === 'string' && typeof raw.head?.sha === 'string') {
        heads.push(raw.head.sha);
      }
    }
    return heads;
  }

  function branchPath(branch: string): string {
    return branch.split('/').map(encodeURIComponent).join('/');
  }

  async function branchSha(branch: string): Promise<string | undefined> {
    const { status, body } = await call(`${repoPath}/git/ref/heads/${branchPath(branch)}`);
    if (status === 404) return undefined;
    const sha = (body as { object?: { sha?: unknown } } | undefined)?.object?.sha;
    if (status !== 200 || typeof sha !== 'string') fail(status, body, 'Reading the branch');
    return sha;
  }

  async function createBranchAt(branch: string, sha: string): Promise<void> {
    const { status, body } = await call(`${repoPath}/git/refs`, {
      method: 'POST',
      body: { ref: `refs/heads/${branch}`, sha },
    });
    if (status !== 201) fail(status, body, 'Creating the branch');
  }

  async function deleteBranch(branch: string): Promise<void> {
    const { status, body } = await call(`${repoPath}/git/refs/heads/${branchPath(branch)}`, {
      method: 'DELETE',
    });
    if (status !== 204 && status !== 404 && status !== 422) {
      fail(status, body, 'Deleting the branch');
    }
  }

  async function pullState(number: number): Promise<PullRequestState> {
    const { status, body } = await call(`${repoPath}/pulls/${number}`);
    const raw = body as { state?: unknown; merged?: unknown; mergeable?: unknown } | undefined;
    if (status !== 200 || raw === undefined) fail(status, body, 'Reading the pull request');
    return {
      number,
      state: raw.state === 'closed' ? 'closed' : 'open',
      merged: raw.merged === true,
      mergeable: typeof raw.mergeable === 'boolean' ? raw.mergeable : null,
    };
  }

  async function closePull(number: number): Promise<void> {
    const { status, body } = await call(`${repoPath}/pulls/${number}`, {
      method: 'PATCH',
      body: { state: 'closed' },
    });
    if (status !== 200) fail(status, body, 'Closing the pull request');
  }

  let cachedDefault: string | undefined;
  async function defaultBranch(): Promise<string> {
    if (cachedDefault !== undefined) return cachedDefault;
    const { status, body } = await call(repoPath);
    const name = (body as { default_branch?: unknown } | undefined)?.default_branch;
    if (status !== 200 || typeof name !== 'string') fail(status, body, 'Reading the repository');
    cachedDefault = name;
    return name;
  }

  async function collaborators(): Promise<RepoCollaborator[]> {
    const { status, body } = await call(
      `${repoPath}/collaborators?affiliation=all&permission=push&per_page=100`,
    );
    if (status !== 200 || !Array.isArray(body)) fail(status, body, 'Listing collaborators');
    return body.flatMap((raw): RepoCollaborator[] => {
      const user = raw as { id?: unknown; login?: unknown; avatar_url?: unknown; type?: unknown };
      if (typeof user.id !== 'number' || typeof user.login !== 'string') return [];
      if (user.type === 'Bot') return [];
      return [
        {
          id: user.id,
          login: user.login,
          avatarUrl: typeof user.avatar_url === 'string' ? user.avatar_url : '',
        },
      ];
    });
  }

  return {
    defaultBranch: () => retryWhileUnavailable(defaultBranch, deps.retry),
    collaborators,
    listOpenPullRequests: () => retryWhileUnavailable(listOpenPullRequests, deps.retry),
    createPullRequest: (input) => retryWhileUnavailable(() => createPullRequest(input), deps.retry),
    branchExists: (branch) => retryWhileUnavailable(() => branchExists(branch), deps.retry),
    mergedPullHeads,
    branchSha: (branch) => retryWhileUnavailable(() => branchSha(branch), deps.retry),
    createBranchAt: (branch, sha) =>
      retryWhileUnavailable(() => createBranchAt(branch, sha), deps.retry),
    deleteBranch: (branch) => retryWhileUnavailable(() => deleteBranch(branch), deps.retry),
    pullState: (number) => retryWhileUnavailable(() => pullState(number), deps.retry),
    closePull: (number) => retryWhileUnavailable(() => closePull(number), deps.retry),
    openPulls: () => retryWhileUnavailable(openPulls, deps.retry),
    pullFiles: (number) => retryWhileUnavailable(() => pullFiles(number), deps.retry),
    mergePull: (number, input) => mergePull(number, input),
    reviews: createGitHubReviews(call, repo, graphqlUrl(apiUrl)),
  };
}

function graphqlUrl(apiUrl: string): string {
  return apiUrl.endsWith('/api/v3') ? `${apiUrl.slice(0, -2)}graphql` : `${apiUrl}/graphql`;
}
