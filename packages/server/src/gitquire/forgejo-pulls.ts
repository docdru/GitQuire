import type { ChangedPage } from './drafts/model.ts';
import { createForgejoReviews } from './forgejo-reviews.ts';
import { GitHubUnavailableError, type RetryOptions, retryWhileUnavailable } from './github-app.ts';
import {
  type CreatePullRequestInput,
  type GitHubDraftsClient,
  GitHubRequestError,
  type HostAnswer,
  type HostCallInit,
  type HostPull,
  HostRateLimitError,
  type MergeInput,
  type MergeResult,
  type PullRequestState,
  type PullRequestSummary,
  pullFilePages,
  type RepoCollaborator,
  rateLimitUntil,
  toHostPull,
  toSummary,
} from './github-pulls.ts';
import type { HostRepo } from './host/types.ts';

export interface ForgejoPullsDeps {
  token: () => string | undefined;
  apiUrl: string;
  fetch?: typeof fetch;
  retry?: RetryOptions;
  mergeWaitMs?: number;
}

const MERGE_TRIES = 5;
const MERGE_WAIT_MS = 1000;

function segments(branch: string): string {
  return branch.split('/').map(encodeURIComponent).join('/');
}

export function createForgejoPullsClient(
  repo: HostRepo,
  deps: ForgejoPullsDeps,
): GitHubDraftsClient {
  const doFetch = deps.fetch ?? fetch;
  const apiUrl = deps.apiUrl.replace(/\/+$/, '');
  const repoPath = `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;

  async function call(path: string, init: HostCallInit = {}): Promise<HostAnswer> {
    const token = deps.token();
    if (token === undefined) {
      throw new GitHubUnavailableError('No Forgejo token is available yet.');
    }
    let response: Response;
    try {
      response = await doFetch(init.url ?? `${apiUrl}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          Accept: init.accept ?? 'application/json',
          Authorization: `token ${token}`,
          'User-Agent': 'GitQuire',
          ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
    } catch (err) {
      throw new GitHubUnavailableError(
        `Could not reach Forgejo: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (response.status >= 500) {
      throw new GitHubUnavailableError(`Forgejo answered HTTP ${response.status}.`);
    }
    const text = await response.text();
    const until = rateLimitUntil(response.status, response.headers, text, Date.now());
    if (until !== undefined) {
      throw new HostRateLimitError(`Forgejo rate limit (HTTP ${response.status}).`, until);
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
    const message = typeof raw === 'string' && raw !== '' ? raw : 'no message';
    throw new GitHubRequestError(status, `${what} failed (HTTP ${status}: ${message}).`);
  }

  async function listOpenPullRequests(): Promise<PullRequestSummary[]> {
    const { status, body } = await call(`${repoPath}/pulls?state=open&limit=50`);
    if (status !== 200 || !Array.isArray(body)) fail(status, body, 'Listing pull requests');
    return body
      .map((raw) => toSummary(raw as Record<string, unknown>))
      .filter((pr): pr is PullRequestSummary => pr !== undefined);
  }

  async function openPulls(): Promise<HostPull[]> {
    const { status, body } = await call(`${repoPath}/pulls?state=open&limit=50`);
    if (status !== 200 || !Array.isArray(body)) fail(status, body, 'Listing pull requests');
    return body
      .map((raw) => toHostPull(raw as Record<string, unknown>))
      .filter((pr): pr is HostPull => pr !== undefined);
  }

  async function pullFiles(number: number): Promise<ChangedPage[]> {
    const { status, body } = await call(`${repoPath}/pulls/${number}/files?limit=100`);
    if (status !== 200 || !Array.isArray(body)) fail(status, body, 'Listing changed files');
    return pullFilePages(body);
  }

  async function mergePull(number: number, input: MergeInput): Promise<MergeResult> {
    const wait = deps.mergeWaitMs ?? MERGE_WAIT_MS;
    for (let attempt = 0; attempt < MERGE_TRIES; attempt++) {
      if (attempt > 0) await new Promise((done) => setTimeout(done, wait));
      const { status, body } = await call(`${repoPath}/pulls/${number}/merge`, {
        method: 'POST',
        body: {
          Do: 'squash',
          MergeTitleField: input.title,
          ...(input.sha === undefined ? {} : { head_commit_id: input.sha }),
        },
      });
      if (status === 200 || status === 204) return { ok: true };
      if (status === 409) {
        return { ok: false, reason: 'conflict', message: 'The pull request changed meanwhile.' };
      }
      if (status !== 405) fail(status, body, 'Merging the pull request');
    }
    const state = await readPull(number);
    if (state.merged) return { ok: true };
    return { ok: false, reason: 'conflict', message: 'Forgejo cannot merge this pull request.' };
  }

  async function createPullRequest(input: CreatePullRequestInput): Promise<PullRequestSummary> {
    const { status, body } = await call(`${repoPath}/pulls`, {
      method: 'POST',
      body: { title: input.title, body: input.body, head: input.head, base: input.base },
    });
    const summary =
      status === 201 && typeof body === 'object' && body !== null
        ? toSummary(body as Record<string, unknown>)
        : undefined;
    if (summary === undefined) fail(status, body, 'Opening the pull request');
    return summary;
  }

  async function branchSha(branch: string): Promise<string | undefined> {
    const { status, body } = await call(`${repoPath}/branches/${segments(branch)}`);
    if (status === 404) return undefined;
    const sha = (body as { commit?: { id?: unknown } } | undefined)?.commit?.id;
    if (status !== 200 || typeof sha !== 'string') fail(status, body, 'Reading the branch');
    return sha;
  }

  async function branchExists(branch: string): Promise<boolean> {
    return (await branchSha(branch)) !== undefined;
  }

  async function mergedPullHeads(branch: string): Promise<string[]> {
    const { status, body } = await call(`${repoPath}/pulls?state=closed&limit=50`);
    if (status !== 200 || !Array.isArray(body)) fail(status, body, 'Listing merged pull requests');
    const heads: string[] = [];
    for (const raw of body as Array<{
      merged?: unknown;
      head?: { ref?: unknown; sha?: unknown };
    }>) {
      if (raw.merged === true && raw.head?.ref === branch && typeof raw.head.sha === 'string') {
        heads.push(raw.head.sha);
      }
    }
    return heads;
  }

  async function createBranchAt(branch: string, sha: string): Promise<void> {
    const { status, body } = await call(`${repoPath}/branches`, {
      method: 'POST',
      body: { new_branch_name: branch, old_ref_name: sha },
    });
    if (status !== 201) fail(status, body, 'Creating the branch');
  }

  async function deleteBranch(branch: string): Promise<void> {
    const { status, body } = await call(`${repoPath}/branches/${segments(branch)}`, {
      method: 'DELETE',
    });
    if (status !== 204 && status !== 404) fail(status, body, 'Deleting the branch');
  }

  async function readPull(number: number): Promise<PullRequestState> {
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
    if (status !== 200 && status !== 201) fail(status, body, 'Closing the pull request');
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
    const { status, body } = await call(`${repoPath}/collaborators?limit=50`);
    if (status !== 200 || !Array.isArray(body)) fail(status, body, 'Listing collaborators');
    return body.flatMap((raw): RepoCollaborator[] => {
      const user = raw as { id?: unknown; login?: unknown; avatar_url?: unknown };
      if (typeof user.id !== 'number' || typeof user.login !== 'string') return [];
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
    pullState: (number) => retryWhileUnavailable(() => readPull(number), deps.retry),
    closePull: (number) => retryWhileUnavailable(() => closePull(number), deps.retry),
    openPulls: () => retryWhileUnavailable(openPulls, deps.retry),
    pullFiles: (number) => retryWhileUnavailable(() => pullFiles(number), deps.retry),
    mergePull: (number, input) => mergePull(number, input),
    reviews: createForgejoReviews(call, repo),
  };
}
