import type { HostAnswer, HostCall } from './github-pulls.ts';
import { GitHubRequestError } from './github-pulls.ts';
import { postedFrom, refused } from './github-reviews.ts';
import type { HostRepo } from './host/types.ts';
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

const REVIEW_CACHE_MS = 5 * 60 * 1000;
const PAGE = 50;
const MAX_PAGES = 20;

interface ThreadKey {
  review: number;
  position: number;
  originalPosition: number;
  path: string;
}

export function forgejoThreadId(key: ThreadKey): string {
  return `${key.review}:${key.position}:${key.originalPosition}:${key.path}`;
}

export function parseForgejoThreadId(id: string): ThreadKey | undefined {
  const match = /^(\d+):(\d+):(\d+):(.+)$/.exec(id);
  if (match === null) return undefined;
  return {
    review: Number(match[1]),
    position: Number(match[2]),
    originalPosition: Number(match[3]),
    path: match[4] as string,
  };
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) ? value : 0;
}

function isScopeRefusal(answer: HostAnswer): boolean {
  return answer.status === 403 && /write:issue|scope/i.test(answer.text);
}

interface RawComment {
  id: number;
  path: string;
  position: number;
  originalPosition: number;
  resolver: string | null;
  comment: HostComment;
}

function rawComment(raw: unknown): RawComment | undefined {
  const entry = record(raw);
  if (typeof entry.id !== 'number') return undefined;
  const resolver = record(entry.resolver).login;
  return {
    id: entry.id,
    path: text(entry.path),
    position: count(entry.position),
    originalPosition: count(entry.original_position),
    resolver: typeof resolver === 'string' && resolver !== '' ? resolver : null,
    comment: {
      id: entry.id,
      url: text(entry.html_url),
      login: text(record(entry.user).login),
      bot: false,
      body: text(entry.body),
      createdAt: text(entry.created_at),
      updatedAt: text(entry.updated_at),
    },
  };
}

export interface ForgejoReviewsOptions {
  now?: () => number;
}

export function createForgejoReviews(
  call: HostCall,
  repo: HostRepo,
  options: ForgejoReviewsOptions = {},
): HostReviewApi {
  const now = options.now ?? Date.now;
  const repoPath = `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
  const cache = new Map<string, { key: string; at: number; comments: RawComment[] }>();
  let issueScope = true;

  function keyOf(thread: HostThreadRef): ThreadKey {
    const key = parseForgejoThreadId(thread.threadId);
    if (key === undefined) {
      throw new GitHubRequestError(404, 'The review thread is not on Forgejo yet.');
    }
    return key;
  }

  function forget(pull: number, review: number): void {
    cache.delete(`${pull}:${review}`);
  }

  async function reviewComments(pull: number, review: number): Promise<RawComment[]> {
    const answer = await call(`${repoPath}/pulls/${pull}/reviews/${review}/comments`);
    if (answer.status !== 200 || !Array.isArray(answer.body)) {
      refused(answer, 'Listing review comments on Forgejo');
    }
    return answer.body.flatMap((raw) => {
      const comment = rawComment(raw);
      return comment === undefined ? [] : [comment];
    });
  }

  async function reviews(pull: number): Promise<Record<string, unknown>[]> {
    const all: Record<string, unknown>[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const answer = await call(`${repoPath}/pulls/${pull}/reviews?limit=${PAGE}&page=${page}`);
      if (answer.status !== 200 || !Array.isArray(answer.body)) {
        refused(answer, 'Listing reviews on Forgejo');
      }
      all.push(...answer.body.map(record));
      if (answer.body.length < PAGE) return all;
    }
    return all;
  }

  async function postThread(
    pull: number,
    placement: HostPlacement,
    body: string,
  ): Promise<{ threadId: string; comment: PostedComment }> {
    const line = placement.lines?.[1];
    if (line === undefined) {
      throw new GitHubRequestError(422, 'Forgejo has no comments on a whole file.');
    }
    const position = placement.side === 'old' ? { old_position: line } : { new_position: line };
    const answer = await call(`${repoPath}/pulls/${pull}/reviews`, {
      method: 'POST',
      body: {
        event: 'COMMENT',
        body: '',
        commit_id: placement.commitId,
        comments: [{ path: placement.path, body, ...position }],
      },
    });
    const review = record(answer.body).id;
    if (answer.status !== 200 || typeof review !== 'number') {
      refused(answer, 'Posting the review comment on Forgejo');
    }
    const [first] = await reviewComments(pull, review);
    if (first === undefined) {
      throw new GitHubRequestError(502, 'Forgejo kept the review without its comment.');
    }
    return {
      threadId: forgejoThreadId({
        review,
        position: first.position,
        originalPosition: first.originalPosition,
        path: first.path,
      }),
      comment: {
        id: first.id,
        url: first.comment.url,
        updatedAt: first.comment.updatedAt,
        login: first.comment.login,
      },
    };
  }

  async function reply(pull: number, thread: HostThreadRef, body: string): Promise<PostedComment> {
    const key = keyOf(thread);
    forget(pull, key.review);
    const position =
      key.position > 0 ? { new_position: key.position } : { old_position: key.originalPosition };
    const answer = await call(`${repoPath}/pulls/${pull}/reviews/${key.review}/comments`, {
      method: 'POST',
      body: { body, path: key.path, ...position },
    });
    const comment =
      answer.status === 200 || answer.status === 201 ? postedFrom(answer.body) : undefined;
    if (comment === undefined) refused(answer, 'Replying on Forgejo');
    return comment;
  }

  async function remove(pull: number, thread: HostThreadRef, commentId: number): Promise<void> {
    const key = keyOf(thread);
    forget(pull, key.review);
    const answer = await call(
      `${repoPath}/pulls/${pull}/reviews/${key.review}/comments/${commentId}`,
      { method: 'DELETE' },
    );
    if (answer.status !== 204 && answer.status !== 200 && answer.status !== 404) {
      refused(answer, 'Deleting the comment on Forgejo');
    }
  }

  async function edit(
    pull: number,
    thread: HostThreadRef,
    commentId: number,
    body: string,
  ): Promise<PostedComment> {
    forget(pull, keyOf(thread).review);
    if (issueScope) {
      const answer = await call(`${repoPath}/issues/comments/${commentId}`, {
        method: 'PATCH',
        body: { body },
      });
      const comment =
        answer.status === 200 || answer.status === 201 ? postedFrom(answer.body) : undefined;
      if (comment !== undefined) return comment;
      if (!isScopeRefusal(answer)) refused(answer, 'Editing the comment on Forgejo');
      issueScope = false;
    }
    await remove(pull, thread, commentId);
    return reply(pull, thread, body);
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
    if (answer.status !== 200) refused(answer, 'Posting the verdict on Forgejo');
  }

  async function commentsOf(
    pull: number,
    review: Record<string, unknown>,
  ): Promise<{ comments: RawComment[]; cached: boolean }> {
    const id = review.id as number;
    const cacheKey = `${pull}:${id}`;
    const key = `${text(review.updated_at)}|${count(review.comments_count)}`;
    const cached = cache.get(cacheKey);
    if (cached !== undefined && cached.key === key && now() - cached.at < REVIEW_CACHE_MS) {
      return { comments: cached.comments, cached: true };
    }
    const comments = await reviewComments(pull, id);
    cache.set(cacheKey, { key, at: now(), comments });
    return { comments, cached: false };
  }

  async function threads(pull: number): Promise<HostThread[]> {
    const grouped = new Map<string, { key: ThreadKey; comments: RawComment[]; cached: boolean }>();
    for (const review of await reviews(pull)) {
      if (typeof review.id !== 'number' || count(review.comments_count) === 0) continue;
      const listed = await commentsOf(pull, review);
      for (const comment of listed.comments) {
        if (comment.path === '') continue;
        const key: ThreadKey = {
          review: review.id,
          position: comment.position,
          originalPosition: comment.originalPosition,
          path: comment.path,
        };
        const id = forgejoThreadId(key);
        const group = grouped.get(id) ?? { key, comments: [], cached: listed.cached };
        group.comments.push(comment);
        grouped.set(id, group);
      }
    }
    return [...grouped.entries()].map(([threadId, group]): HostThread => {
      const comments = group.comments.sort((a, b) =>
        a.comment.createdAt === b.comment.createdAt
          ? a.id - b.id
          : a.comment.createdAt < b.comment.createdAt
            ? -1
            : 1,
      );
      const line = group.key.position > 0 ? group.key.position : group.key.originalPosition;
      return {
        threadId,
        path: group.key.path,
        side: group.key.position > 0 ? 'new' : 'old',
        file: false,
        ...(line > 0 ? { lines: [line, line] as [number, number] } : {}),
        resolvedBy: comments[0]?.resolver ?? null,
        complete: !group.cached,
        comments: comments.map((comment) => comment.comment),
      };
    });
  }

  async function verdicts(pull: number): Promise<HostVerdict[]> {
    return (await reviews(pull)).flatMap((review): HostVerdict[] => {
      const verdict =
        review.state === 'APPROVED'
          ? 'approved'
          : review.state === 'REQUEST_CHANGES'
            ? 'changes'
            : undefined;
      const body = text(review.body);
      if (
        verdict === undefined ||
        typeof review.id !== 'number' ||
        review.dismissed === true ||
        hasMarker(body)
      ) {
        return [];
      }
      return [
        {
          id: review.id,
          login: text(record(review.user).login),
          verdict,
          body,
          at: text(review.submitted_at),
          ...(typeof review.commit_id === 'string' && review.commit_id !== ''
            ? { commitId: review.commit_id }
            : {}),
        },
      ];
    });
  }

  async function markedReviews(pull: number): Promise<MarkedReview[]> {
    return (await reviews(pull)).flatMap((review): MarkedReview[] => {
      const body = text(review.body);
      if (!hasMarker(body)) return [];
      return [{ login: text(record(review.user).login), bot: false, body }];
    });
  }

  async function diff(pull: number): Promise<string | undefined> {
    const answer = await call(`${repoPath}/pulls/${pull}.diff`, { accept: 'text/plain' });
    if (answer.status === 200) return answer.text;
    if (answer.status === 404) return undefined;
    return refused(answer, 'Reading the pull request diff on Forgejo');
  }

  return {
    kind: 'forgejo',
    ranges: false,
    fileComments: false,
    hostTracksThreads: false,
    suggestionBlocks: false,
    diff,
    postThread,
    reply,
    edit,
    remove,
    postVerdict,
    threads,
    verdicts,
    markedReviews,
  };
}
