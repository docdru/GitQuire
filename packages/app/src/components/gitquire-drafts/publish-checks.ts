import type { DraftSummary } from '@/lib/gitquire/drafts-api';
import type { ReviewState, ReviewThread, Verdict } from '@/lib/gitquire/reviews-api';

export interface PublishChecks {
  activity: boolean;
  required: number;
  approvals: Verdict[];
  staleApprovals: Verdict[];
  missing: number;
  changes: Verdict[];
  openThreads: ReviewThread[];
  outdatedThreads: number;
  warnings: boolean;
}

export function publishChecks(state: Pick<ReviewState, 'verdicts' | 'threads'>, required: number) {
  const approved = state.verdicts.filter((verdict) => verdict.verdict === 'approved');
  const approvals = approved.filter((verdict) => !verdict.stale);
  const staleApprovals = approved.filter((verdict) => verdict.stale);
  const changes = state.verdicts.filter((verdict) => verdict.verdict === 'changes');
  const unresolved = state.threads.filter((thread) => thread.resolved === undefined);
  const openThreads = unresolved.filter((thread) => thread.outdated !== true);
  const missing = Math.max(0, required - approvals.length);
  const checks: PublishChecks = {
    activity: state.verdicts.length > 0 || state.threads.length > 0,
    required,
    approvals,
    staleApprovals,
    missing,
    changes,
    openThreads,
    outdatedThreads: unresolved.length - openThreads.length,
    warnings: missing > 0 || changes.length > 0 || openThreads.length > 0,
  };
  return checks;
}

export function canAskToLookAgain(
  draft: Pick<DraftSummary, 'author' | 'status'>,
  me: string,
  verdict: Pick<Verdict, 'login'>,
): boolean {
  return (
    draft.status === 'review' &&
    me !== '' &&
    draft.author.login.toLowerCase() === me.toLowerCase() &&
    verdict.login.toLowerCase() !== me.toLowerCase()
  );
}

const MAX_QUOTE = 60;

export function threadPreview(thread: ReviewThread): { quote: string; by: string; text: string } {
  const quote = thread.anchor.quote.replace(/\s+/g, ' ').trim();
  const first = thread.comments[0];
  return {
    quote: quote.length > MAX_QUOTE ? `${quote.slice(0, MAX_QUOTE)}…` : quote,
    by: first?.login ?? '',
    text: (first?.body ?? '').replace(/\s+/g, ' ').trim(),
  };
}
