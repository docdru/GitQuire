import type { DraftSummary } from '@/lib/gitquire/drafts-api';
import type {
  ReviewComment,
  ReviewState,
  ReviewThread,
  Verdict,
  VerdictKind,
  ViewedMarks,
} from '@/lib/gitquire/reviews-api';

export type PageViewState = 'viewed' | 'changed' | 'unviewed';

export function pageViewState(state: ViewedMarks, path: string): PageViewState {
  if (state.changedSinceViewed.includes(path)) return 'changed';
  return path in state.viewed ? 'viewed' : 'unviewed';
}

export function viewedCount(state: ViewedMarks, paths: readonly string[]): number {
  return paths.filter((path) => pageViewState(state, path) === 'viewed').length;
}

export function changedSinceLook(state: ViewedMarks, paths: readonly string[]): string[] {
  return paths.filter((path) => pageViewState(state, path) === 'changed');
}

export function isOpenThread(thread: ReviewThread): boolean {
  return thread.resolved === undefined;
}

export function openThreadCount(threads: readonly ReviewThread[], path: string): number {
  return threads.filter((thread) => thread.path === path && isOpenThread(thread)).length;
}

export function withThread(state: ReviewState, thread: ReviewThread): ReviewState {
  const known = state.threads.some((entry) => entry.id === thread.id);
  return {
    ...state,
    threads: known
      ? state.threads.map((entry) => (entry.id === thread.id ? thread : entry))
      : [...state.threads, thread],
  };
}

export function withoutComment(
  state: ReviewState,
  threadId: string,
  commentId: string,
): ReviewState {
  const threads: ReviewThread[] = [];
  for (const thread of state.threads) {
    if (thread.id !== threadId) {
      threads.push(thread);
      continue;
    }
    const comments = thread.comments.filter((comment) => comment.id !== commentId);
    if (comments.length > 0) threads.push({ ...thread, comments });
  }
  return { ...state, threads };
}

export function withViewed(state: ReviewState, marks: ViewedMarks): ReviewState {
  return { ...state, viewed: marks.viewed, changedSinceViewed: marks.changedSinceViewed };
}

export function syncWaiting(thread: ReviewThread): boolean {
  return thread.host !== undefined && thread.host.synced !== 'yes';
}

export interface ReviewerChip {
  login: string;
  name?: string;
  kind: VerdictKind | 'requested';
  stale: boolean;
  me: boolean;
  askedAgain: boolean;
}

export function canAskAgain(chip: ReviewerChip): boolean {
  if (chip.me || chip.askedAgain) return false;
  return (chip.kind === 'approved' && chip.stale) || chip.kind === 'changes';
}

function sameLogin(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

type CommentFlags = Pick<ReviewComment, 'login'> & Partial<Pick<ReviewComment, 'origin' | 'mine'>>;

export function commentOrigin(comment: CommentFlags): ReviewComment['origin'] {
  return comment.origin === 'host' ? 'host' : 'gitquire';
}

export function ownsComment(comment: CommentFlags, me: string): boolean {
  if (typeof comment.mine === 'boolean') return comment.mine;
  return me !== '' && sameLogin(comment.login, me);
}

export function reviewerChips(
  verdicts: readonly Verdict[],
  draft: Pick<DraftSummary, 'requests' | 'author'>,
  me: string,
): ReviewerChip[] {
  const chips: ReviewerChip[] = verdicts.map((verdict) => ({
    login: verdict.login,
    ...(verdict.name === undefined ? {} : { name: verdict.name }),
    kind: verdict.verdict,
    stale: verdict.stale,
    me: sameLogin(verdict.login, me),
    askedAgain: draft.requests.some(
      (request) =>
        request.at > verdict.at && request.logins.some((login) => sameLogin(login, verdict.login)),
    ),
  }));
  for (const request of draft.requests) {
    for (const login of request.logins) {
      if (sameLogin(login, draft.author.login)) continue;
      if (chips.some((chip) => sameLogin(chip.login, login))) continue;
      chips.push({
        login,
        kind: 'requested',
        stale: false,
        me: sameLogin(login, me),
        askedAgain: false,
      });
    }
  }
  return chips;
}

export function webLink(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}
