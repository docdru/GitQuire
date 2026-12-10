import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { Info } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import type { DraftSummary } from '@/lib/gitquire/drafts-api';
import { refreshDrafts } from '@/lib/gitquire/drafts-store';
import { useHostLabel } from '@/lib/gitquire/repository';
import {
  fetchReviewState,
  type ReviewThread,
  submitVerdict,
  type Verdict,
  type VerdictKind,
} from '@/lib/gitquire/reviews-api';
import { cn } from '@/lib/utils';
import { failureCopy } from '../gitquire-drafts/draft-actions';
import { type ReviewWork, reviewWorkOf } from './finish-review-model';

function useReviewWork(
  slug: string,
  threads: readonly ReviewThread[] | undefined,
): ReviewWork | null {
  const [loaded, setLoaded] = useState<ReviewWork | null>(null);
  useEffect(() => {
    if (threads !== undefined) return;
    let stale = false;
    fetchReviewState(slug).then(
      (state) => {
        if (!stale) setLoaded(reviewWorkOf(state.threads));
      },
      () => undefined,
    );
    return () => {
      stale = true;
    };
  }, [slug, threads]);
  return threads === undefined ? loaded : reviewWorkOf(threads);
}

function WorkSummary({ work, author }: { work: ReviewWork | null; author: string }) {
  const { t } = useLingui();
  if (work === null) return <>{t`Your comments are already sent.`}</>;
  const comments = plural(work.comments, { one: '# comment', other: '# comments' });
  const suggestions = plural(work.suggestions, {
    one: '# suggested change',
    other: '# suggested changes',
  });
  if (work.comments === 0 && work.suggestions === 0) {
    return <>{t`You left no comments. ${author} sees your verdict and note.`}</>;
  }
  if (work.suggestions === 0) {
    return <>{t`You left ${comments}. They are already visible to ${author}.`}</>;
  }
  if (work.comments === 0) {
    return <>{t`You left ${suggestions}. They are already visible to ${author}.`}</>;
  }
  return <>{t`You left ${comments} and ${suggestions}. They are already visible to ${author}.`}</>;
}

export function FinishReviewDialog({
  draft,
  threads,
  initial = 'comment',
  onClose,
  onDone,
}: {
  draft: DraftSummary;
  threads?: readonly ReviewThread[];
  initial?: VerdictKind;
  onClose: () => void;
  onDone?: (verdicts: Verdict[] | undefined) => void;
}) {
  const { t } = useLingui();
  const host = useHostLabel();
  const noteId = useId();
  const groupId = useId();
  const [verdict, setVerdict] = useState<VerdictKind>(initial);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const work = useReviewWork(draft.slug, threads);
  const author = draft.author.name ?? draft.author.login;
  const options: Array<{ value: VerdictKind; label: string; hint: string; action: string }> = [
    {
      value: 'comment',
      label: t`Comment only`,
      hint: t`No verdict. ${author} sees your comments.`,
      action: t`Finish review`,
    },
    {
      value: 'approved',
      label: t`Approve`,
      hint: t`You are fine with publishing this draft.`,
      action: t`Approve`,
    },
    {
      value: 'changes',
      label: t`Ask for changes`,
      hint: t`${author} is asked to change the draft before it is published.`,
      action: t`Ask for changes`,
    },
  ];
  const chosen = options.find((option) => option.value === verdict) ?? options[0];
  const needsNote = verdict === 'changes' && note.trim() === '';

  async function submit(event: { preventDefault: () => void }) {
    event.preventDefault();
    if (busy || needsNote) return;
    setBusy(true);
    try {
      const result = await submitVerdict(draft.slug, verdict, note);
      onDone?.(result.verdicts);
      void refreshDrafts();
      onClose();
    } catch (failure) {
      toast.error(t`Couldn't save your review.`, { description: failureCopy(failure) });
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg" data-testid="finish-review-dialog">
        <form onSubmit={(event) => void submit(event)}>
          <DialogHeader>
            <DialogTitle>{t`Finish your review`}</DialogTitle>
            <DialogDescription>
              <WorkSummary work={work} author={author} />
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <span id={groupId} className="sr-only">
              {t`Your verdict`}
            </span>
            <RadioGroup
              aria-labelledby={groupId}
              value={verdict}
              onValueChange={(value) => setVerdict(value as VerdictKind)}
            >
              {options.map((option) => (
                <Label
                  key={option.value}
                  className={cn(
                    'flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal',
                    verdict === option.value && 'border-primary bg-primary/5',
                  )}
                >
                  <RadioGroupItem value={option.value} className="mt-0.5" />
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium">{option.label}</span>
                    <span className="text-muted-foreground text-xs">{option.hint}</span>
                  </span>
                </Label>
              ))}
            </RadioGroup>
            <div className="space-y-1.5">
              <Label htmlFor={noteId} className="sr-only">
                {t`Note`}
              </Label>
              <Textarea
                id={noteId}
                rows={3}
                maxLength={2000}
                value={note}
                placeholder={
                  verdict === 'changes' ? t`Say what should change` : t`Add a note (optional)`
                }
                onChange={(event) => setNote(event.target.value)}
              />
            </div>
            {draft.pullUrl !== null ? (
              <p className="flex items-start gap-1.5 text-muted-foreground text-xs">
                <Info aria-hidden="true" className="mt-px size-3.5 shrink-0" />
                {t`Also added to the pull request on ${host}, as a comment from GitQuire that names you.`}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t`Cancel`}
            </Button>
            <Button type="submit" disabled={busy || needsNote}>
              {busy ? t`Working…` : chosen?.action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
