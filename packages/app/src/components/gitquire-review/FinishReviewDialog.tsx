import { useLingui } from '@lingui/react/macro';
import { useId, useState } from 'react';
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
import { submitVerdict, type Verdict, type VerdictKind } from '@/lib/gitquire/reviews-api';
import { failureCopy } from '../gitquire-drafts/draft-actions';

export function FinishReviewDialog({
  draft,
  onClose,
  onDone,
}: {
  draft: DraftSummary;
  onClose: () => void;
  onDone: (verdicts: Verdict[] | undefined) => void;
}) {
  const { t } = useLingui();
  const noteId = useId();
  const groupId = useId();
  const [verdict, setVerdict] = useState<VerdictKind>('comment');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const title = draft.title;
  const options: Array<{ value: VerdictKind; label: string }> = [
    { value: 'comment', label: t`Comment only` },
    { value: 'approved', label: t`Approve` },
    { value: 'changes', label: t`Ask for changes` },
  ];

  async function submit(event: { preventDefault: () => void }) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const result = await submitVerdict(draft.slug, verdict, note);
      onDone(result.verdicts);
      void refreshDrafts();
      onClose();
    } catch (failure) {
      toast.error(t`Couldn't save your review.`, { description: failureCopy(failure) });
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={(event) => void submit(event)}>
          <DialogHeader>
            <DialogTitle>{t`Finish your review`}</DialogTitle>
            <DialogDescription>
              {t`Your comments are already sent. Say what you think of "${title}" overall.`}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <RadioGroup
              aria-labelledby={groupId}
              value={verdict}
              onValueChange={(value) => setVerdict(value as VerdictKind)}
            >
              <span id={groupId} className="sr-only">
                {t`Your verdict`}
              </span>
              {options.map((option) => (
                <Label key={option.value} className="flex items-center gap-2 font-normal">
                  <RadioGroupItem value={option.value} />
                  {option.label}
                </Label>
              ))}
            </RadioGroup>
            <div className="space-y-1.5">
              <Label htmlFor={noteId}>{t`Note`}</Label>
              <Textarea
                id={noteId}
                rows={3}
                maxLength={2000}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t`Cancel`}
            </Button>
            <Button type="submit" disabled={busy || (verdict === 'changes' && note.trim() === '')}>
              {busy ? t`Working…` : t`Finish review`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
