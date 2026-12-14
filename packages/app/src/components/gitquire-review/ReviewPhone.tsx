import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { ChevronDown, ChevronLeft, ChevronRight, MessageSquare } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import type { PageChange } from '@/lib/gitquire/drafts-api';
import type { NewReviewAnchor, ReviewThread, ViewedMarks } from '@/lib/gitquire/reviews-api';
import { pageLabel } from '../gitquire-drafts/draft-actions';
import { ReviewDiff } from './ReviewDiff';
import type { ComposerAt } from './ReviewPage';
import { usePageReview } from './ReviewPage';
import { ChangeDot, ViewedTick } from './ReviewPageList';
import { ReviewComposer, ReviewThreadCard, type ThreadActions } from './ReviewThreadCard';
import { isOpenThread, openThreadCount } from './review-model';

export type PhoneSheet = { kind: 'page' } | { kind: 'thread'; id: string } | { kind: 'composer' };

export function ReviewPhone({
  pages,
  page,
  threads,
  marks,
  actions,
  active,
  composer,
  creating,
  sheet,
  canFinish,
  onSelectPage,
  onViewed,
  onSheet,
  onActivate,
  onCompose,
  onComposerBody,
  onComposerSuggestion,
  onCancelCompose,
  onSubmitCompose,
  onFinish,
}: {
  pages: readonly PageChange[];
  page: PageChange;
  threads: readonly ReviewThread[];
  marks: ViewedMarks;
  actions: ThreadActions;
  active: string | null;
  composer: ComposerAt | null;
  creating: boolean;
  sheet: PhoneSheet | null;
  canFinish: boolean;
  onSelectPage: (path: string) => void;
  onViewed: ((path: string, viewed: boolean) => void) | null;
  onSheet: (sheet: PhoneSheet | null) => void;
  onActivate: (id: string | null) => void;
  onCompose: (blockKey: string, anchor: NewReviewAnchor, suggest: boolean) => void;
  onComposerBody: (body: string) => void;
  onComposerSuggestion: (replace: string) => void;
  onCancelCompose: () => void;
  onSubmitCompose: (body: string) => void;
  onFinish: () => void;
}) {
  const { t } = useLingui();
  const review = usePageReview(page, threads, false);
  const index = pages.findIndex((entry) => entry.path === page.path);
  const number = index + 1;
  const total = pages.length;
  const count = openThreadCount(threads, page.path);
  const label = pageLabel(page.path);
  const shown =
    sheet?.kind === 'thread'
      ? review.placed.filter((entry) => entry.thread.id === sheet.id)
      : review.placed.filter((entry) => isOpenThread(entry.thread));
  const pageComposer = composer?.path === page.path ? composer : null;

  return (
    <>
      <div className="flex items-center gap-1 border-b px-2 py-1.5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-w-0 flex-1 justify-start"
            >
              <span className="truncate font-semibold">{label}</span>
              <span className="shrink-0 text-muted-foreground">{t`· page ${number} of ${total}`}</span>
              <ChevronDown aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            {pages.map((entry) => (
              <DropdownMenuItem key={entry.path} onSelect={() => onSelectPage(entry.path)}>
                <ChangeDot change={entry.change} />
                <span className="truncate">{pageLabel(entry.path)}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={plural(count, { one: '# open thread', other: '# open threads' })}
          onClick={() => onSheet({ kind: 'page' })}
        >
          <MessageSquare aria-hidden="true" />
          {count}
        </Button>
        <ViewedTick path={page.path} marks={marks} onViewed={onViewed} />
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t`Previous page`}
          disabled={index <= 0}
          onClick={() => onSelectPage(pages[index - 1]?.path ?? page.path)}
        >
          <ChevronLeft aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t`Next page`}
          disabled={index >= total - 1}
          onClick={() => onSelectPage(pages[index + 1]?.path ?? page.path)}
        >
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 ps-10">
        <ReviewDiff
          view={review.view}
          texts={review.texts}
          marks={review.marks}
          activeThread={active}
          canComment={actions.canAct}
          onPickThread={(id) => {
            onActivate(id);
            onSheet({ kind: 'thread', id });
          }}
          onCompose={(blockKey, anchor, suggest) => {
            onCompose(blockKey, anchor, suggest);
            onSheet({ kind: 'composer' });
          }}
        />
      </div>
      <Sheet open={sheet !== null} onOpenChange={(next) => !next && onSheet(null)}>
        <SheetContent
          side="bottom"
          className="max-h-[75dvh] gap-3 overflow-y-auto rounded-t-xl px-3 pb-4"
        >
          <SheetHeader className="px-1 pb-0">
            <SheetTitle>{label}</SheetTitle>
            <SheetDescription className="sr-only">{t`Review threads`}</SheetDescription>
          </SheetHeader>
          {sheet?.kind === 'composer' && pageComposer !== null ? (
            <ReviewComposer
              anchor={pageComposer.anchor}
              body={pageComposer.body}
              suggestion={pageComposer.suggestion}
              busy={creating}
              onBodyChange={onComposerBody}
              onSuggestionChange={onComposerSuggestion}
              onCancel={() => {
                onCancelCompose();
                onSheet(null);
              }}
              onSubmit={onSubmitCompose}
            />
          ) : (
            shown.map((entry) => (
              <ReviewThreadCard
                key={entry.thread.id}
                thread={entry.thread}
                actions={actions}
                active={active === entry.thread.id}
                placed={entry.range !== null}
                onSelect={() => onActivate(entry.thread.id)}
              />
            ))
          )}
          {sheet?.kind === 'page' && shown.length === 0 ? (
            <p className="px-1 text-muted-foreground text-xs">{t`No open threads on this page.`}</p>
          ) : null}
          {canFinish ? (
            <Button type="button" className="self-end" onClick={onFinish}>
              {t`Finish review`}
            </Button>
          ) : null}
        </SheetContent>
      </Sheet>
    </>
  );
}
