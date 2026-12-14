import { formatRelativeAge } from '@gitquire/core/utils/relative-time';
import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { Check, CircleAlert, Info } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { GitQuireApiError } from '@/lib/gitquire/branch-api';
import { askToLookAgain, type DraftSummary } from '@/lib/gitquire/drafts-api';
import { refreshDrafts, useDraftState } from '@/lib/gitquire/drafts-store';
import { fetchReviewState, type ReviewState } from '@/lib/gitquire/reviews-api';
import { cn } from '@/lib/utils';
import { openReview } from '../gitquire-review/review-view-store';
import { failureCopy, publishAndLeave } from './draft-actions';
import { closeDraftDialog, openDraftDialog } from './draft-dialogs-store';
import {
  canAskToLookAgain,
  type PublishChecks,
  publishChecks,
  threadPreview,
} from './publish-checks';

function onOpenChange(open: boolean): void {
  if (!open) closeDraftDialog();
}

type Loaded = { kind: 'loading' } | { kind: 'failed' } | { kind: 'loaded'; state: ReviewState };

function CheckRow({
  tone,
  testId,
  children,
}: {
  tone: 'ok' | 'warn' | 'info';
  testId: string;
  children: ReactNode;
}) {
  const Icon = tone === 'ok' ? Check : tone === 'warn' ? CircleAlert : Info;
  return (
    <li className="flex items-start gap-2.5 py-2.5" data-testid={testId} data-tone={tone}>
      <span
        aria-hidden="true"
        className={cn(
          'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full',
          tone === 'ok' && 'bg-success/15 text-success',
          tone === 'warn' && 'bg-warning/20 text-warning',
          tone === 'info' && 'bg-muted text-muted-foreground',
        )}
      >
        <Icon className="size-3" />
      </span>
      <div className="min-w-0 space-y-0.5 text-sm">{children}</div>
    </li>
  );
}

function Hint({ children }: { children: ReactNode }) {
  return <p className="text-muted-foreground text-xs">{children}</p>;
}

function ApprovalsRow({
  checks,
  names,
}: {
  checks: PublishChecks;
  names: (logins: string[]) => string;
}) {
  const { t } = useLingui();
  const current = names(checks.approvals.map((verdict) => verdict.login));
  const stale = names(checks.staleApprovals.map((verdict) => verdict.login));
  const needed = plural(checks.required, {
    one: 'This wiki needs # approval of the current version before publishing.',
    other: 'This wiki needs # approvals of the current version before publishing.',
  });
  const tone = checks.missing > 0 ? 'warn' : checks.approvals.length > 0 ? 'ok' : 'info';
  return (
    <CheckRow tone={tone} testId="publish-check-approvals">
      <p>
        {checks.approvals.length > 0 ? t`Approved by ${current}` : t`Nobody has approved it yet`}
      </p>
      {checks.staleApprovals.length > 0 ? (
        <Hint>{t`${stale} approved an earlier version.`}</Hint>
      ) : null}
      {checks.required > 0 ? <Hint>{needed}</Hint> : null}
    </CheckRow>
  );
}

function ChangesRow({
  draft,
  me,
  login,
  at,
  stale,
}: {
  draft: DraftSummary;
  me: string;
  login: string;
  at: string;
  stale: boolean;
}) {
  const { t } = useLingui();
  const [asked, setAsked] = useState(false);
  const ago = formatRelativeAge(at);
  function ask() {
    askToLookAgain(draft.slug, [login], '').then(
      () => {
        setAsked(true);
        toast.success(t`@${login} is asked to look again.`);
        void refreshDrafts();
      },
      (failure: unknown) =>
        toast.error(t`Couldn't ask for another look.`, { description: failureCopy(failure) }),
    );
  }
  return (
    <CheckRow tone="warn" testId="publish-check-changes">
      <p>{t`${login} asked for changes ${ago}`}</p>
      <Hint>
        {stale ? t`The draft changed since then.` : t`The draft has not changed since then.`}{' '}
        {canAskToLookAgain(draft, me, { login }) ? (
          asked ? (
            <span>{t`Asked to look again.`}</span>
          ) : (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0 text-xs"
              onClick={ask}
            >
              {t`Ask ${login} to look again`}
            </Button>
          )
        ) : null}
      </Hint>
    </CheckRow>
  );
}

function ThreadsRow({ checks, onOpen }: { checks: PublishChecks; onOpen: (id: string) => void }) {
  const { t } = useLingui();
  const first = checks.openThreads[0];
  const outdated = plural(checks.outdatedThreads, {
    one: '# more thread is on a passage that has changed since.',
    other: '# more threads are on passages that have changed since.',
  });
  if (first === undefined) {
    return (
      <CheckRow tone="info" testId="publish-check-threads">
        <p>{t`No open review threads`}</p>
        {checks.outdatedThreads > 0 ? <Hint>{outdated}</Hint> : null}
      </CheckRow>
    );
  }
  const preview = threadPreview(first);
  const count = plural(checks.openThreads.length, {
    one: '# open review thread',
    other: '# open review threads',
  });
  return (
    <CheckRow tone="warn" testId="publish-check-threads">
      <p>{count}</p>
      <Hint>
        {`“${preview.quote}”, ${preview.by}: ${preview.text}`}{' '}
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto p-0 text-xs"
          onClick={() => onOpen(first.id)}
        >
          {t`Open`}
        </Button>
      </Hint>
      {checks.outdatedThreads > 0 ? <Hint>{outdated}</Hint> : null}
    </CheckRow>
  );
}

export function PublishDialog({ draft }: { draft: DraftSummary }) {
  const { t, i18n } = useLingui();
  const { list } = useDraftState();
  const me = list?.me ?? '';
  const required = list?.requiredApprovals ?? 0;
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const pages = draft.pages.length;

  useEffect(() => {
    let stale = false;
    fetchReviewState(draft.slug).then(
      (state) => {
        if (!stale) setLoaded({ kind: 'loaded', state });
      },
      () => {
        if (!stale) setLoaded({ kind: 'failed' });
      },
    );
    return () => {
      stale = true;
    };
  }, [draft.slug]);

  const checks =
    loaded.kind === 'loaded'
      ? publishChecks(loaded.state, required)
      : publishChecks({ verdicts: [], threads: [] }, required);
  const showChecks = loaded.kind === 'loaded' && (checks.activity || required > 0);
  const anyway = (showChecks && checks.warnings) || refused !== null;
  const names = (logins: string[]) =>
    new Intl.ListFormat(i18n.locale || undefined, { type: 'conjunction' }).format(logins);

  function openThread(id: string) {
    closeDraftDialog();
    openReview(draft.slug, id);
  }

  async function publish() {
    setBusy(true);
    const outcome = await publishAndLeave(draft, { force: anyway });
    if (outcome.kind === 'closed') {
      closeDraftDialog();
      return;
    }
    setBusy(false);
    if (outcome.kind === 'conflicts') {
      openDraftDialog({ kind: 'conflicts', draft, files: outcome.files });
      return;
    }
    if (
      outcome.failure instanceof GitQuireApiError &&
      outcome.failure.code === 'approvals-needed'
    ) {
      setRefused(outcome.failure.message);
      return;
    }
    toast.error(t`Couldn't publish the draft.`, { description: failureCopy(outcome.failure) });
  }

  const firstOpen = showChecks ? checks.openThreads[0] : undefined;
  const unreviewed = loaded.kind !== 'loading' && !showChecks;

  return (
    <AlertDialog open onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="publish-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Publish "${draft.title}"?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {pages === 1
              ? t`1 page goes live for everyone. The draft is closed afterwards.`
              : t`${pages} pages go live for everyone. The draft is closed afterwards.`}
            {unreviewed && (draft.status === 'draft' || draft.reviews.length === 0)
              ? ` ${t`Nobody has reviewed it yet.`}`
              : ''}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {loaded.kind === 'loading' ? (
          <p className="text-muted-foreground text-sm">{t`Checking the review…`}</p>
        ) : null}
        {loaded.kind === 'failed' ? (
          <p className="text-muted-foreground text-sm" data-testid="publish-checks-failed">
            {t`The review could not be read. Publishing still checks the approvals this wiki needs.`}
          </p>
        ) : null}
        {showChecks ? (
          <ul className="divide-y" aria-label={t`Review checks`}>
            <ApprovalsRow checks={checks} names={names} />
            {checks.changes.map((verdict) => (
              <ChangesRow
                key={verdict.login}
                draft={draft}
                me={me}
                login={verdict.login}
                at={verdict.at}
                stale={verdict.stale}
              />
            ))}
            {checks.openThreads.length > 0 || checks.outdatedThreads > 0 ? (
              <ThreadsRow checks={checks} onOpen={openThread} />
            ) : null}
          </ul>
        ) : null}
        {showChecks && checks.openThreads.length + checks.outdatedThreads > 0 ? (
          <p className="flex items-start gap-1.5 text-muted-foreground text-xs">
            <Info aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
            {draft.pullUrl === null
              ? t`Open review threads are not copied into the page.`
              : t`Open review threads stay on the closed pull request. They are not copied into the page.`}
          </p>
        ) : null}
        {refused === null ? null : (
          <p role="alert" className="text-destructive text-sm" data-testid="publish-refused">
            {refused}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t`Cancel`}</AlertDialogCancel>
          {firstOpen === undefined ? null : (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => openThread(firstOpen.id)}
            >
              {t`Go to the open thread`}
            </Button>
          )}
          <Button
            type="button"
            disabled={busy || loaded.kind === 'loading'}
            data-testid="publish-confirm"
            onClick={() => void publish()}
          >
            {busy ? t`Publishing…` : anyway ? t`Publish anyway` : t`Publish`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
