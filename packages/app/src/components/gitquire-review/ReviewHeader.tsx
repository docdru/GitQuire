import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { ArrowLeft, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { DraftSummary } from '@/lib/gitquire/drafts-api';
import { cn } from '@/lib/utils';
import { StatusPill } from '../gitquire-drafts/StatusPill';
import { ReviewAvatar } from './ReviewAvatar';
import { canAskAgain, type ReviewerChip } from './review-model';

function ChipVerdict({ chip }: { chip: ReviewerChip }) {
  const { t } = useLingui();
  if (chip.askedAgain && chip.kind !== 'requested') {
    return <span className="text-muted-foreground">{t`asked to look again`}</span>;
  }
  if (chip.kind === 'approved') {
    return chip.stale ? (
      <span className="text-muted-foreground">{t`approved an earlier version`}</span>
    ) : (
      <span className="flex items-center gap-0.5 font-medium text-success">
        <Check aria-hidden="true" className="size-3" />
        {t`approved`}
      </span>
    );
  }
  if (chip.kind === 'changes') {
    return chip.stale ? (
      <span className="text-muted-foreground">{t`asked for changes on an earlier version`}</span>
    ) : (
      <span className="font-medium text-destructive">{t`asked for changes`}</span>
    );
  }
  if (chip.kind === 'comment') return <span className="text-muted-foreground">{t`commented`}</span>;
  return <span className="text-muted-foreground">{t`requested`}</span>;
}

export function ReviewerChips({
  chips,
  onAskAgain,
}: {
  chips: readonly ReviewerChip[];
  onAskAgain?: (login: string) => void;
}) {
  const { t } = useLingui();
  if (chips.length === 0) return null;
  return (
    <ul className="flex flex-wrap items-center gap-1.5" aria-label={t`Reviewers`}>
      {chips.map((chip) => (
        <li
          key={chip.login}
          data-review-chip={chip.kind}
          data-stale={chip.stale ? 'true' : undefined}
          className={cn(
            'flex items-center gap-1.5 rounded-full border py-0.5 ps-0.5 pe-2 text-xs',
            chip.stale && 'border-dashed',
          )}
        >
          <ReviewAvatar login={chip.login} name={chip.name} />
          <span>{chip.me ? t`you` : chip.login}</span>
          <ChipVerdict chip={chip} />
          {onAskAgain !== undefined && canAskAgain(chip) ? (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0 text-xs"
              onClick={() => onAskAgain(chip.login)}
            >
              {t`Ask to look again`}
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function ReviewHeader({
  draft,
  chips,
  compact,
  canFinish,
  onBack,
  onFinish,
  onAskAgain,
}: {
  draft: DraftSummary;
  chips: readonly ReviewerChip[];
  compact: boolean;
  canFinish: boolean;
  onBack: () => void;
  onFinish: () => void;
  onAskAgain?: (login: string) => void;
}) {
  const { t } = useLingui();
  const title = draft.title;
  const author = draft.author.name ?? draft.author.login;
  const pageCount = draft.pages.length;
  const pages = plural(pageCount, { one: '# page', other: '# pages' });
  if (compact) {
    return (
      <header className="flex items-center gap-2 border-b px-2 py-1.5">
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={t`Back to the draft`}
          onClick={onBack}
        >
          <ArrowLeft aria-hidden="true" />
        </Button>
        <h1 className="min-w-0 flex-1 truncate font-semibold text-sm">{t`Review “${title}”`}</h1>
        <StatusPill status={draft.status} />
      </header>
    );
  }
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2.5">
      <h1 className="min-w-0 truncate font-semibold text-base">{t`Review “${title}”`}</h1>
      <StatusPill status={draft.status} />
      <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
        <ReviewAvatar login={draft.author.login} name={draft.author.name} />
        {t`by ${author}`} · {pages}
      </span>
      <div className="ms-auto flex flex-wrap items-center gap-2">
        <ReviewerChips chips={chips} {...(onAskAgain === undefined ? {} : { onAskAgain })} />
        <Button type="button" variant="ghost" onClick={onBack}>
          {t`Back to the draft`}
        </Button>
        {canFinish ? (
          <Button type="button" onClick={onFinish}>
            {t`Finish review`}
          </Button>
        ) : null}
      </div>
    </header>
  );
}
