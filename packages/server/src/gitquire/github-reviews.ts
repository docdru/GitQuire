import { GitHubRequestError, type HostAnswer, type HostCall } from './github-pulls.ts';
import type { GitHubRepoRef } from './repo-ref.ts';
import {
  type HostComment,
  type HostPlacement,
  type HostReviewApi,
  type HostThread,
  type HostThreadRef,
  type HostVerdict,
  hasMarker,
  type MarkedReview,
  type PostedComment,
} from './reviews/host.ts';

const COMMENT_THREAD_PREFIX = 'comment:';

export function refused(answer: HostAnswer, what: string): never {
  const raw = (answer.body as { message?: unknown } | undefined)?.message;
  const message = typeof raw === 'string' && raw !== '' ? raw : 'no message';
  throw new GitHubRequestError(
    answer.status,
    `${what} failed (HTTP ${answer.status}: ${message}).`,
  );
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function postedFrom(raw: unknown): PostedComment | undefined {
  const comment = record(raw);
  if (typeof comment.id !== 'number') return undefined;
  const login = record(comment.user).login;
  return {
    id: comment.id,
    url: text(comment.html_url),
    updatedAt: text(comment.updated_at),
    ...(typeof login === 'string' ? { login } : {}),
  };
}

const THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 50, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated path line startLine originalLine originalStartLine
          diffSide subjectType resolvedBy { login }
          comments(first: 100) {
            totalCount
            nodes { databaseId body url createdAt updatedAt author { login __typename } originalCommit { oid } }
          }
        }
      }
    }
  }
}`;

const RESOLVE_MUTATION = `mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id isResolved } } }`;
const UNRESOLVE_MUTATION = `mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { id isResolved } } }`;

const MAX_THREAD_PAGES = 20;

function range(start: unknown, end: unknown): [number, number] | undefined {
  if (typeof end !== 'number') return undefined;
  const first = typeof start === 'number' ? start : end;
  return first <= end ? [first, end] : [end, first];
}

function threadFrom(raw: unknown): HostThread | undefined {
  const node = record(raw);
  if (typeof node.id !== 'string' || typeof node.path !== 'string') return undefined;
  const comments = record(node.comments);
  const nodes = Array.isArray(comments.nodes) ? comments.nodes : [];
  const list: HostComment[] = nodes.flatMap((entry): HostComment[] => {
    const comment = record(entry);
    if (typeof comment.databaseId !== 'number') return [];
    const author = record(comment.author);
    return [
      {
        id: comment.databaseId,
        url: text(comment.url),
        login: text(author.login),
        bot: author.__typename === 'Bot',
        body: text(comment.body),
        createdAt: text(comment.createdAt),
        updatedAt: text(comment.updatedAt),
      },
    ];
  });
  const file = node.subjectType === 'FILE';
  const lines = file ? undefined : range(node.startLine, node.line);
  const originalLines = file ? undefined : range(node.originalStartLine, node.originalLine);
  const originalSha = record(record(nodes[0]).originalCommit).oid;
  const total = typeof comments.totalCount === 'number' ? comments.totalCount : list.length;
  return {
    threadId: node.id,
    path: node.path,
    side: node.diffSide === 'LEFT' ? 'old' : 'new',
    file,
    ...(lines === undefined ? {} : { lines }),
    ...(originalLines === undefined ? {} : { originalLines }),
    ...(typeof originalSha === 'string' ? { originalSha } : {}),
    outdated: node.isOutdated === true,
    resolvedBy: node.isResolved === true ? text(record(node.resolvedBy).login) : null,
    complete: total <= list.length,
    comments: list,
  };
}

export function createGitHubReviews(
  call: HostCall,
  repo: GitHubRepoRef,
  graphql: string,
): HostReviewApi {
  const repoPath = `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;

  async function query(source: string, variables: Record<string, unknown>): Promise<unknown> {
    const answer = await call('', {
      method: 'POST',
      url: graphql,
      body: { query: source, variables },
    });
    const body = record(answer.body);
    if (answer.status !== 200) refused(answer, 'The GitHub GraphQL request');
    if (Array.isArray(body.errors) && body.errors.length > 0) {
      const first = record(body.errors[0]);
      throw new GitHubRequestError(
        answer.status,
        `The GitHub GraphQL request failed (${text(first.type) || 'error'}: ${text(first.message)}).`,
      );
    }
    return body.data;
  }

  async function threads(pull: number): Promise<HostThread[]> {
    const found: HostThread[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_THREAD_PAGES; page++) {
      const data = await query(THREADS_QUERY, {
        owner: repo.owner,
        name: repo.name,
        number: pull,
        after,
      });
      const connection = record(record(record(record(data).repository).pullRequest).reviewThreads);
      if (!Array.isArray(connection.nodes)) {
        throw new GitHubRequestError(200, 'GitHub sent no review threads.');
      }
      for (const node of connection.nodes) {
        const thread = threadFrom(node);
        if (thread !== undefined) found.push(thread);
      }
      const info = record(connection.pageInfo);
      if (info.hasNextPage !== true || typeof info.endCursor !== 'string') return found;
      after = info.endCursor;
    }
    throw new GitHubRequestError(200, 'The pull request has too many review threads.');
  }

  async function threadNodeId(pull: number, thread: HostThreadRef): Promise<string> {
    if (!thread.threadId.startsWith(COMMENT_THREAD_PREFIX)) return thread.threadId;
    const root = Number(thread.threadId.slice(COMMENT_THREAD_PREFIX.length));
    const match = (await threads(pull)).find((candidate) =>
      candidate.comments.some((comment) => comment.id === root),
    );
    if (match === undefined) {
      throw new GitHubRequestError(404, 'The review thread is not on GitHub yet.');
    }
    return match.threadId;
  }

  async function postThread(
    pull: number,
    placement: HostPlacement,
    body: string,
  ): Promise<{ threadId: string; comment: PostedComment }> {
    const side = placement.side === 'old' ? 'LEFT' : 'RIGHT';
    const where =
      placement.lines === undefined
        ? { subject_type: 'file' }
        : placement.lines[0] === placement.lines[1]
          ? { line: placement.lines[1], side }
          : {
              start_line: placement.lines[0],
              start_side: side,
              line: placement.lines[1],
              side,
            };
    const answer = await call(`${repoPath}/pulls/${pull}/comments`, {
      method: 'POST',
      body: { body, commit_id: placement.commitId, path: placement.path, ...where },
    });
    const comment = answer.status === 201 ? postedFrom(answer.body) : undefined;
    if (comment === undefined) refused(answer, 'Posting the review comment');
    return { threadId: `${COMMENT_THREAD_PREFIX}${comment.id}`, comment };
  }

  async function reply(pull: number, thread: HostThreadRef, body: string): Promise<PostedComment> {
    const root =
      thread.rootCommentId ??
      (thread.threadId.startsWith(COMMENT_THREAD_PREFIX)
        ? Number(thread.threadId.slice(COMMENT_THREAD_PREFIX.length))
        : undefined);
    if (root === undefined) {
      throw new GitHubRequestError(404, 'The review thread has no comment left on GitHub.');
    }
    const answer = await call(`${repoPath}/pulls/${pull}/comments/${root}/replies`, {
      method: 'POST',
      body: { body },
    });
    const comment = answer.status === 201 ? postedFrom(answer.body) : undefined;
    if (comment === undefined) refused(answer, 'Replying on GitHub');
    return comment;
  }

  async function edit(
    _pull: number,
    _thread: HostThreadRef,
    commentId: number,
    body: string,
  ): Promise<PostedComment> {
    const answer = await call(`${repoPath}/pulls/comments/${commentId}`, {
      method: 'PATCH',
      body: { body },
    });
    const comment = answer.status === 200 ? postedFrom(answer.body) : undefined;
    if (comment === undefined) refused(answer, 'Editing the comment on GitHub');
    return comment;
  }

  async function remove(_pull: number, _thread: HostThreadRef, commentId: number): Promise<void> {
    const answer = await call(`${repoPath}/pulls/comments/${commentId}`, { method: 'DELETE' });
    if (answer.status !== 204 && answer.status !== 404) {
      refused(answer, 'Deleting the comment on GitHub');
    }
  }

  async function resolve(pull: number, thread: HostThreadRef, resolved: boolean): Promise<void> {
    const id = await threadNodeId(pull, thread);
    await query(resolved ? RESOLVE_MUTATION : UNRESOLVE_MUTATION, { id });
  }

  async function postVerdict(
    pull: number,
    body: string,
    commitId: string | undefined,
  ): Promise<void> {
    const answer = await call(`${repoPath}/pulls/${pull}/reviews`, {
      method: 'POST',
      body: { event: 'COMMENT', body, ...(commitId === undefined ? {} : { commit_id: commitId }) },
    });
    if (answer.status !== 200) refused(answer, 'Posting the verdict on GitHub');
  }

  async function reviewList(pull: number): Promise<Record<string, unknown>[]> {
    const found: Record<string, unknown>[] = [];
    for (let page = 1; page <= 10; page++) {
      const answer = await call(`${repoPath}/pulls/${pull}/reviews?per_page=100&page=${page}`);
      if (answer.status !== 200 || !Array.isArray(answer.body)) {
        refused(answer, 'Listing reviews on GitHub');
      }
      found.push(...answer.body.map(record));
      if (answer.body.length < 100) break;
    }
    return found;
  }

  async function verdicts(pull: number): Promise<HostVerdict[]> {
    return (await reviewList(pull)).flatMap((review): HostVerdict[] => {
      const user = record(review.user);
      const verdict =
        review.state === 'APPROVED'
          ? 'approved'
          : review.state === 'CHANGES_REQUESTED'
            ? 'changes'
            : undefined;
      if (verdict === undefined || typeof review.id !== 'number' || user.type === 'Bot') return [];
      return [
        {
          id: review.id,
          login: text(user.login),
          verdict,
          body: text(review.body),
          at: text(review.submitted_at),
          ...(typeof review.commit_id === 'string' ? { commitId: review.commit_id } : {}),
        },
      ];
    });
  }

  async function markedReviews(pull: number): Promise<MarkedReview[]> {
    return (await reviewList(pull)).flatMap((review): MarkedReview[] => {
      const body = text(review.body);
      if (!hasMarker(body)) return [];
      const user = record(review.user);
      return [{ login: text(user.login), bot: user.type === 'Bot', body }];
    });
  }

  async function diff(pull: number): Promise<string | undefined> {
    const answer = await call(`${repoPath}/pulls/${pull}`, {
      accept: 'application/vnd.github.diff',
    });
    if (answer.status === 200) return answer.text;
    if (answer.status === 406 || answer.status === 422) return undefined;
    return refused(answer, 'Reading the pull request diff');
  }

  return {
    kind: 'github',
    ranges: true,
    fileComments: true,
    hostTracksThreads: true,
    suggestionBlocks: true,
    diff,
    postThread,
    reply,
    edit,
    remove,
    resolve,
    postVerdict,
    threads,
    verdicts,
    markedReviews,
  };
}
