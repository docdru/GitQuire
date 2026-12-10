import { type ApiDeps, gitquireRequest } from './branch-api';
import type { DraftSummary } from './drafts-api';

export type ReviewSide = 'new' | 'old';

export interface ReviewAnchor {
  quote: string;
  prefix: string;
  suffix: string;
  side: ReviewSide;
  lines?: [number, number];
  atSha: string;
}

export type NewReviewAnchor = Omit<ReviewAnchor, 'atSha'>;

export interface ReviewComment {
  id: string;
  login: string;
  name?: string;
  at: string;
  body: string;
  editedAt?: string;
  host?: { id: number; url: string };
  origin: 'gitquire' | 'host';
  agent?: boolean;
  mine: boolean;
}

export interface ReviewSuggestion {
  replace: string;
  status: 'open' | 'accepted' | 'rejected';
  decidedBy?: string;
  decidedAt?: string;
}

export interface ReviewThread {
  id: string;
  draft: string;
  path: string;
  anchor: ReviewAnchor;
  suggestion?: ReviewSuggestion;
  comments: ReviewComment[];
  resolved?: { by: string; at: string };
  host?: { threadId: string; pull: number; synced: 'yes' | 'pending' | 'failed' };
  outdated?: boolean;
}

export type VerdictKind = 'approved' | 'changes' | 'comment';

export interface Verdict {
  login: string;
  name?: string;
  verdict: VerdictKind;
  note: string;
  at: string;
  atSha?: string;
  source: 'gitquire' | 'host';
  stale: boolean;
}

export interface ReviewState {
  slug: string;
  headSha: string;
  threads: ReviewThread[];
  verdicts: Verdict[];
  viewed: Record<string, string>;
  changedSinceViewed: string[];
}

export interface ViewedMarks {
  viewed: Record<string, string>;
  changedSinceViewed: string[];
}

export interface NewThread {
  path: string;
  anchor: NewReviewAnchor;
  body: string;
  suggestion?: { replace: string };
}

function reviewPath(slug: string, ...parts: string[]): string {
  return `/api/gitquire/drafts/${[slug, ...parts].map(encodeURIComponent).join('/')}`;
}

export function fetchReviewState(slug: string, deps: ApiDeps = {}): Promise<ReviewState> {
  return gitquireRequest(reviewPath(slug, 'review-state'), {}, deps);
}

export function createThread(
  slug: string,
  thread: NewThread,
  deps: ApiDeps = {},
): Promise<ReviewThread> {
  return gitquireRequest(reviewPath(slug, 'threads'), { method: 'POST', body: thread }, deps);
}

export function replyToThread(
  slug: string,
  threadId: string,
  body: string,
  deps: ApiDeps = {},
): Promise<ReviewThread> {
  return gitquireRequest(
    reviewPath(slug, 'threads', threadId, 'comments'),
    { method: 'POST', body: { body } },
    deps,
  );
}

export function editReviewComment(
  slug: string,
  threadId: string,
  commentId: string,
  body: string,
  deps: ApiDeps = {},
): Promise<ReviewThread> {
  return gitquireRequest(
    reviewPath(slug, 'threads', threadId, 'comments', commentId),
    { method: 'PATCH', body: { body } },
    deps,
  );
}

export async function deleteReviewComment(
  slug: string,
  threadId: string,
  commentId: string,
  deps: ApiDeps = {},
): Promise<void> {
  await gitquireRequest<{ ok: true }>(
    reviewPath(slug, 'threads', threadId, 'comments', commentId),
    { method: 'DELETE' },
    deps,
  );
}

export function resolveThread(
  slug: string,
  threadId: string,
  resolved: boolean,
  deps: ApiDeps = {},
): Promise<ReviewThread> {
  return gitquireRequest(
    reviewPath(slug, 'threads', threadId, 'resolve'),
    { method: 'POST', body: { resolved } },
    deps,
  );
}

export function submitVerdict(
  slug: string,
  verdict: VerdictKind,
  note: string,
  deps: ApiDeps = {},
): Promise<{ draft: DraftSummary; verdicts?: Verdict[] }> {
  return gitquireRequest(
    reviewPath(slug, 'review'),
    { method: 'POST', body: { verdict, note } },
    deps,
  );
}

export function markViewed(
  slug: string,
  path: string,
  viewed: boolean,
  deps: ApiDeps = {},
): Promise<ViewedMarks> {
  return gitquireRequest(
    reviewPath(slug, 'viewed'),
    { method: 'POST', body: { path, viewed } },
    deps,
  );
}

export type SuggestionDecision = 'accept' | 'reject';

export function decideSuggestion(
  slug: string,
  threadId: string,
  decision: SuggestionDecision,
  deps: ApiDeps = {},
): Promise<ReviewThread> {
  return gitquireRequest(
    reviewPath(slug, 'threads', threadId, 'suggestion'),
    { method: 'POST', body: { decision } },
    deps,
  );
}
