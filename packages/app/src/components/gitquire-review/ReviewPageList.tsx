import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { MessageSquare } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import type { PageChange } from '@/lib/gitquire/drafts-api';
import type { ReviewThread, ViewedMarks } from '@/lib/gitquire/reviews-api';
import { cn } from '@/lib/utils';
import { pageLabel } from '../gitquire-drafts/draft-actions';
import { changedSinceLook, openThreadCount, pageViewState, viewedCount } from './review-model';

export function ChangeDot({ change }: { change: PageChange['change'] }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'size-2 shrink-0 rounded-full',
        change === 'added' && 'bg-success',
        change === 'modified' && 'bg-warning',
        change === 'deleted' && 'bg-destructive',
      )}
    />
  );
}

export function ViewedTick({
  path,
  marks,
  onViewed,
}: {
  path: string;
  marks: ViewedMarks;
  onViewed: ((path: string, viewed: boolean) => void) | null;
}) {
  const { t } = useLingui();
  const state = pageViewState(marks, path);
  const label = pageLabel(path);
  return (
    <Checkbox
      checked={state === 'viewed'}
      aria-label={t`Viewed: ${label}`}
      data-review-viewed={state}
      disabled={onViewed === null}
      onCheckedChange={(checked) => onViewed?.(path, checked === true)}
    />
  );
}

export function ReviewPageList({
  pages,
  selected,
  threads,
  marks,
  onSelect,
  onViewed,
}: {
  pages: readonly PageChange[];
  selected: string | null;
  threads: readonly ReviewThread[];
  marks: ViewedMarks;
  onSelect: (path: string) => void;
  onViewed: ((path: string, viewed: boolean) => void) | null;
}) {
  const { t } = useLingui();
  const paths = pages.map((page) => page.path);
  const viewed = viewedCount(marks, paths);
  const total = paths.length;
  const changed = changedSinceLook(marks, paths).map(pageLabel).join(', ');
  return (
    <nav
      aria-label={t`Changed pages`}
      className="flex min-h-0 flex-col border-e bg-muted/20"
      data-testid="review-page-list"
    >
      <h2 className="px-4 pt-4 pb-2 font-mono text-[0.7rem] text-muted-foreground uppercase tracking-wider">
        {t`Changed pages`}
      </h2>
      <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2">
        {pages.map((page) => {
          const count = openThreadCount(threads, page.path);
          const look = pageViewState(marks, page.path);
          return (
            <li
              key={page.path}
              className={cn(
                'flex items-center gap-2 rounded-md pe-2 hover:bg-muted',
                selected === page.path && 'bg-muted',
              )}
            >
              <Button
                type="button"
                variant="ghost"
                className="h-auto min-w-0 flex-1 flex-col items-start gap-0.5 py-1.5 ps-2 text-start font-normal hover:bg-transparent"
                aria-current={selected === page.path ? 'page' : undefined}
                title={page.path}
                onClick={() => onSelect(page.path)}
              >
                <span className="flex w-full min-w-0 items-center gap-2">
                  <ChangeDot change={page.change} />
                  <span
                    className={cn(
                      'truncate',
                      page.change === 'deleted' && 'text-muted-foreground line-through',
                    )}
                  >
                    {pageLabel(page.path)}
                  </span>
                </span>
                {look === 'changed' ? (
                  <span className="ps-4 text-[0.7rem] text-warning">{t`Changed since your last look`}</span>
                ) : null}
              </Button>
              {count > 0 ? (
                <span
                  className="flex items-center gap-0.5 text-muted-foreground text-xs"
                  title={plural(count, { one: '# open thread', other: '# open threads' })}
                >
                  <MessageSquare aria-hidden="true" className="size-3" />
                  {count}
                </span>
              ) : null}
              <ViewedTick path={page.path} marks={marks} onViewed={onViewed} />
            </li>
          );
        })}
      </ul>
      <div className="mx-2 border-t px-2 py-3 text-muted-foreground text-xs">
        <p>{t`${viewed} of ${total} pages viewed`}</p>
        {changed === '' ? null : (
          <p>
            {t`Changed since your last look:`}{' '}
            <span className="font-medium text-foreground">{changed}</span>
          </p>
        )}
      </div>
    </nav>
  );
}
