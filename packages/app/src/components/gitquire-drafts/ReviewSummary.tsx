import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { MessageSquare } from 'lucide-react';
import { type DraftSummary, reviewOverview } from '@/lib/gitquire/drafts-api';
import { cn } from '@/lib/utils';

const CHIP = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs';

export function ReviewSummary({
  draft,
  className,
}: {
  draft: Pick<DraftSummary, 'reviews' | 'review' | 'status'>;
  className?: string;
}) {
  const { t } = useLingui();
  const overview = reviewOverview(draft);
  const chips = [
    overview.approvals > 0 ? (
      <span key="approvals" data-review-summary="approvals" className={cn(CHIP, 'bg-success/15')}>
        {plural(overview.approvals, { one: '# approval', other: '# approvals' })}
      </span>
    ) : null,
    overview.staleApprovals > 0 ? (
      <span
        key="stale"
        data-review-summary="stale"
        className={cn(CHIP, 'border border-dashed text-muted-foreground')}
      >
        {plural(overview.staleApprovals, {
          one: '# approved an earlier version',
          other: '# approved earlier versions',
        })}
      </span>
    ) : null,
    overview.changes > 0 ? (
      <span
        key="changes"
        data-review-summary="changes"
        className={cn(CHIP, 'bg-destructive/15 text-destructive')}
      >
        {plural(overview.changes, {
          one: '# asked for changes',
          other: '# asked for changes',
        })}
      </span>
    ) : null,
    overview.openThreads > 0 ? (
      <span
        key="threads"
        data-review-summary="threads"
        className={cn(CHIP, 'border text-muted-foreground')}
      >
        <MessageSquare aria-hidden="true" className="size-3" />
        {plural(overview.openThreads, { one: '# open', other: '# open' })}
      </span>
    ) : null,
    overview.requested && draft.status === 'review' ? (
      <span
        key="requested"
        data-review-summary="requested"
        className="font-medium text-primary text-xs"
      >
        {t`your review is requested`}
      </span>
    ) : null,
  ].filter((chip) => chip !== null);
  if (chips.length === 0) return null;
  return (
    <span
      data-testid="review-summary"
      className={cn('flex flex-wrap items-center gap-1', className)}
    >
      {chips}
    </span>
  );
}
