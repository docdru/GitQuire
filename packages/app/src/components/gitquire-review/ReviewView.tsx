import { useLingui } from '@lingui/react/macro';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import {
  askToLookAgain,
  type DraftSummary,
  fetchDraftChanges,
  isOpenDraft,
  type PageChange,
} from '@/lib/gitquire/drafts-api';
import { refreshDrafts, useDraftState } from '@/lib/gitquire/drafts-store';
import {
  isProposalSlug,
  type ProposalSummary,
  proposalAsDraft,
} from '@/lib/gitquire/proposals-api';
import { useProposals } from '@/lib/gitquire/proposals-store';
import { useHostLabel } from '@/lib/gitquire/repository';
import {
  createThread,
  decideSuggestion,
  deleteReviewComment,
  editReviewComment,
  fetchReviewState,
  markViewed,
  type NewReviewAnchor,
  type ReviewState,
  replyToThread,
  resolveThread,
} from '@/lib/gitquire/reviews-api';
import { useCompactViewport } from '@/lib/gitquire/use-compact-viewport';
import { failureCopy, switchView } from '../gitquire-drafts/draft-actions';
import { FinishReviewDialog } from './FinishReviewDialog';
import { ProposalNotice } from './ProposalNotice';
import { ReviewHeader } from './ReviewHeader';
import { type ComposerAt, ReviewPage } from './ReviewPage';
import { ReviewPageList } from './ReviewPageList';
import { type PhoneSheet, ReviewPhone } from './ReviewPhone';
import { isOutdatedSuggestion, type ThreadActions } from './ReviewThreadCard';
import { reviewerChips, withoutComment, withThread, withViewed } from './review-model';
import {
  closeReview,
  openReviewFromAddress,
  takeFocusThread,
  useReviewSlug,
} from './review-view-store';

const REFRESH_MS = 30_000;

function emptyReview(slug: string): ReviewState {
  return { slug, headSha: '', threads: [], verdicts: [], viewed: {}, changedSinceViewed: [] };
}

export function ReviewView() {
  const slug = useReviewSlug();
  const { list, current } = useDraftState();

  useEffect(() => {
    openReviewFromAddress();
  }, []);

  if (slug === null || list === null || !list.enabled) return null;
  const draft = list.drafts.find((entry) => entry.slug === slug) ?? null;
  if (draft === null && isProposalSlug(slug)) {
    return <ProposalReview key={slug} slug={slug} me={list.me} />;
  }
  return (
    <ReviewWindow
      key={slug}
      draft={draft}
      me={list.me}
      viewing={current?.viewing?.slug ?? list.viewing}
    />
  );
}

function Frame({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="dialog"
      aria-label={label}
      data-testid="gitquire-review-view"
      className="fixed inset-x-0 top-[var(--gq-app-header-height,0px)] bottom-0 z-40 flex flex-col bg-background text-foreground"
    >
      {children}
    </div>
  );
}

function ReviewWindow({
  draft,
  me,
  viewing,
}: {
  draft: DraftSummary | null;
  me: string;
  viewing: string | null;
}) {
  const { t } = useLingui();
  if (draft === null) {
    return (
      <Frame label={t`Review`}>
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="text-sm">{t`This draft no longer exists.`}</p>
          <Button type="button" variant="outline" onClick={closeReview}>
            {t`Close`}
          </Button>
        </div>
      </Frame>
    );
  }
  return <ReviewLoaded draft={draft} me={me} viewing={viewing} />;
}

function ReviewLoaded({
  draft,
  me,
  viewing,
  proposal,
}: {
  draft: DraftSummary;
  me: string;
  viewing: string | null;
  proposal?: ProposalSummary;
}) {
  const { t } = useLingui();
  const compact = useCompactViewport();
  const host = useHostLabel();
  const [pages, setPages] = useState<PageChange[] | null>(null);
  const [state, setState] = useState<ReviewState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [composer, setComposer] = useState<ComposerAt | null>(null);
  const [creating, setCreating] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [sheet, setSheet] = useState<PhoneSheet | null>(null);
  const [reviewMissing, setReviewMissing] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const changes = useRef(0);
  const slug = draft.slug;
  const title = draft.title;

  function reloadPages() {
    fetchDraftChanges(slug).then(setPages, (failure: unknown) =>
      toast.error(t`Couldn't reload the changes.`, { description: failureCopy(failure) }),
    );
  }

  useEffect(() => {
    let stale = false;
    fetchDraftChanges(slug).then(
      (changes) => {
        if (stale) return;
        setPages(changes);
        setSelected((value) => value ?? changes[0]?.path ?? null);
      },
      (failure: unknown) => {
        if (!stale) setError(failureCopy(failure));
      },
    );
    function loadReview(first: boolean) {
      const before = changes.current;
      fetchReviewState(slug).then(
        (review) => {
          if (stale || changes.current !== before) return;
          setState(review);
          setReviewMissing(false);
          const wanted = takeFocusThread();
          const focus = review.threads.find((thread) => thread.id === wanted);
          if (focus !== undefined) {
            setSelected(focus.path);
            setActive(focus.id);
          }
        },
        () => {
          if (stale || !first) return;
          setState(emptyReview(slug));
          setReviewMissing(true);
        },
      );
    }
    loadReview(true);
    const timer = setInterval(() => loadReview(false), REFRESH_MS);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [slug]);

  function changed(update: (value: ReviewState) => ReviewState) {
    changes.current += 1;
    setState((value) => (value === null ? value : update(value)));
  }

  function failed(message: string) {
    return (failure: unknown): never => {
      toast.error(message, { description: failureCopy(failure) });
      throw failure;
    };
  }

  const canAct = isOpenDraft(draft) && !reviewMissing;
  const actions: ThreadActions = {
    me,
    canAct,
    host,
    reply: async (threadId, body) => {
      const thread = await replyToThread(slug, threadId, body).catch(
        failed(t`Couldn't send your reply.`),
      );
      changed((value) => withThread(value, thread));
    },
    resolve: async (threadId, resolved) => {
      const thread = await resolveThread(slug, threadId, resolved).catch(
        failed(t`Couldn't change the thread.`),
      );
      changed((value) => withThread(value, thread));
    },
    edit: async (threadId, commentId, body) => {
      const thread = await editReviewComment(slug, threadId, commentId, body).catch(
        failed(t`Couldn't save the comment.`),
      );
      changed((value) => withThread(value, thread));
    },
    remove: async (threadId, commentId) => {
      await deleteReviewComment(slug, threadId, commentId).catch(
        failed(t`Couldn't delete the comment.`),
      );
      changed((value) => withoutComment(value, threadId, commentId));
    },
    decide: async (threadId, decision) => {
      const thread = await decideSuggestion(slug, threadId, decision).catch((failure: unknown) => {
        if (isOutdatedSuggestion(failure)) throw failure;
        return failed(
          decision === 'accept'
            ? t`Couldn't accept the suggestion.`
            : t`Couldn't reject the suggestion.`,
        )(failure);
      });
      changed((value) => withThread(value, thread));
      if (decision === 'accept') reloadPages();
    },
  };

  function viewed(path: string, value: boolean) {
    markViewed(slug, path, value).then(
      (marks) => changed((current) => withViewed(current, marks)),
      (failure: unknown) =>
        toast.error(t`Couldn't save the viewed mark.`, { description: failureCopy(failure) }),
    );
  }

  function compose(path: string, blockKey: string, anchor: NewReviewAnchor, suggest: boolean) {
    setActive(null);
    const suggestion = suggest ? { suggestion: anchor.quote } : {};
    setComposer((current) =>
      current?.path === path &&
      current.blockKey === blockKey &&
      (current.suggestion !== undefined) === suggest
        ? { ...current, anchor, ...suggestion }
        : { path, blockKey, anchor, body: '', ...suggestion },
    );
  }

  function composerSuggestion(replace: string) {
    setComposer((current) =>
      current === null || current.suggestion === undefined
        ? current
        : { ...current, suggestion: replace },
    );
  }

  async function submitComposer(body: string) {
    if (composer === null || creating) return;
    setCreating(true);
    const suggesting = composer.suggestion !== undefined;
    const thread = await createThread(slug, {
      path: composer.path,
      anchor: composer.anchor,
      body: body === '' && suggesting ? t`Suggested change.` : body,
      ...(composer.suggestion === undefined
        ? {}
        : { suggestion: { replace: composer.suggestion } }),
    }).catch((failure: unknown) => {
      toast.error(suggesting ? t`Couldn't save your suggestion.` : t`Couldn't save your comment.`, {
        description: failureCopy(failure),
      });
      return null;
    });
    setCreating(false);
    if (thread === null) return;
    changed((value) => withThread(value, thread));
    setComposer(null);
    setActive(thread.id);
    if (sheet?.kind === 'composer') setSheet({ kind: 'thread', id: thread.id });
  }

  function leave() {
    closeReview();
    if (viewing !== slug && isOpenDraft(draft) && proposal === undefined) void switchView(slug);
  }

  function back() {
    const unsaved =
      composer !== null &&
      (composer.body.trim() !== '' ||
        (composer.suggestion !== undefined && composer.suggestion !== composer.anchor.quote));
    if (unsaved) setLeaving(true);
    else leave();
  }

  function selectPage(path: string) {
    setSelected(path);
    setActive(null);
    setSheet(null);
  }

  const chips = state === null ? [] : reviewerChips(state.verdicts, draft, me);
  const mine = draft.author.login.toLowerCase() === me.toLowerCase();
  const askAgain =
    mine && canAct && draft.status === 'review'
      ? (login: string) => {
          askToLookAgain(slug, [login], '').then(
            () => {
              toast.success(t`@${login} is asked to look again.`);
              void refreshDrafts();
            },
            (failure: unknown) =>
              toast.error(t`Couldn't ask for another look.`, {
                description: failureCopy(failure),
              }),
          );
        }
      : undefined;
  const canFinish = canAct && !mine;
  const page = pages?.find((entry) => entry.path === selected) ?? pages?.[0] ?? null;

  let body: ReactNode;
  if (error !== null) {
    body = <p className="m-auto p-6 text-destructive text-sm">{error}</p>;
  } else if (pages === null || state === null) {
    body = (
      <div className="m-auto">
        <Spinner />
      </div>
    );
  } else if (page === null) {
    body = (
      <p className="m-auto p-6 text-muted-foreground text-sm">{t`Nothing has changed in this draft yet.`}</p>
    );
  } else if (compact) {
    body = (
      <ReviewPhone
        pages={pages}
        page={page}
        threads={state.threads}
        marks={state}
        actions={actions}
        active={active}
        composer={composer}
        creating={creating}
        sheet={sheet}
        canFinish={canFinish}
        onSelectPage={selectPage}
        onViewed={canAct ? viewed : null}
        onSheet={setSheet}
        onActivate={setActive}
        onCompose={(blockKey, anchor, suggest) => compose(page.path, blockKey, anchor, suggest)}
        onComposerBody={(text) =>
          setComposer((current) => (current === null ? current : { ...current, body: text }))
        }
        onComposerSuggestion={composerSuggestion}
        onCancelCompose={() => setComposer(null)}
        onSubmitCompose={(text) => void submitComposer(text)}
        onFinish={() => {
          setSheet(null);
          setFinishing(true);
        }}
      />
    );
  } else {
    body = (
      <div className="grid min-h-0 flex-1 grid-cols-[15rem_minmax(0,1fr)]">
        <ReviewPageList
          pages={pages}
          selected={page.path}
          threads={state.threads}
          marks={state}
          onSelect={selectPage}
          onViewed={canAct ? viewed : null}
        />
        <div className="min-h-0 overflow-y-auto">
          <ReviewPage
            key={page.path}
            page={page}
            threads={state.threads}
            actions={actions}
            active={active}
            composer={composer}
            creating={creating}
            onActivate={setActive}
            onCompose={(blockKey, anchor, suggest) => compose(page.path, blockKey, anchor, suggest)}
            onComposerBody={(text) =>
              setComposer((current) => (current === null ? current : { ...current, body: text }))
            }
            onComposerSuggestion={composerSuggestion}
            onCancelCompose={() => setComposer(null)}
            onSubmitCompose={(text) => void submitComposer(text)}
          />
        </div>
      </div>
    );
  }

  return (
    <Frame label={t`Review “${title}”`}>
      <ReviewHeader
        draft={draft}
        chips={chips}
        compact={compact}
        canFinish={canFinish}
        onBack={back}
        onFinish={() => setFinishing(true)}
        {...(askAgain === undefined ? {} : { onAskAgain: askAgain })}
      />
      {proposal === undefined ? null : <ProposalNotice proposal={proposal} />}
      {reviewMissing ? (
        <p role="status" className="border-b px-4 py-2 text-muted-foreground text-sm">
          {t`Review comments can't be loaded right now. You can still read the changes.`}
        </p>
      ) : null}
      {body}
      <AlertDialog open={leaving} onOpenChange={setLeaving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Discard your comment?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {t`The comment you are writing has not been saved.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t`Keep writing`}</AlertDialogCancel>
            <AlertDialogAction onClick={leave}>{t`Discard`}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {finishing ? (
        <FinishReviewDialog
          draft={draft}
          {...(state === null ? {} : { threads: state.threads })}
          onClose={() => setFinishing(false)}
          onDone={(verdicts) => {
            if (verdicts !== undefined) changed((value) => ({ ...value, verdicts }));
            else fetchReviewState(slug).then(setState, () => undefined);
          }}
        />
      ) : null}
    </Frame>
  );
}

function ProposalReview({ slug, me }: { slug: string; me: string }) {
  const proposals = useProposals();
  if (proposals === null) return null;
  const proposal = proposals.proposals.find((entry) => entry.slug === slug);
  if (proposal === undefined) return <ReviewWindow draft={null} me={me} viewing={null} />;
  return (
    <ReviewLoaded draft={proposalAsDraft(proposal)} me={me} viewing={null} proposal={proposal} />
  );
}
