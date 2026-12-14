import { useLingui } from '@lingui/react/macro';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { collapseUnchanged, type DiffBlock, diffBlocks } from '@/lib/gitquire/draft-diff';
import type { PageChange } from '@/lib/gitquire/drafts-api';
import type { NewReviewAnchor, ReviewThread } from '@/lib/gitquire/reviews-api';
import { pageLabel } from '../gitquire-drafts/draft-actions';
import { ReviewDiff } from './ReviewDiff';
import { ReviewComposer, ReviewThreadCard, type ThreadActions } from './ReviewThreadCard';
import {
  blockHolds,
  locateAnchor,
  type PageTexts,
  type SideRange,
  type ThreadMark,
} from './review-anchor';
import { isOpenThread } from './review-model';

export interface ComposerAt {
  path: string;
  blockKey: string;
  anchor: NewReviewAnchor;
  body: string;
  suggestion?: string;
}

export interface PlacedThread {
  thread: ReviewThread;
  range: SideRange | null;
  blockKey: string | null;
  order: number;
}

const COMPOSER_ID = 'composer';
const CARD_GAP = 12;

export function pageTexts(page: PageChange): PageTexts {
  return { before: page.before ?? '', after: page.after ?? '' };
}

export function placeThreads(
  threads: readonly ReviewThread[],
  blocks: readonly DiffBlock[],
  texts: PageTexts,
): PlacedThread[] {
  return threads
    .map((thread) => {
      const range = thread.outdated ? null : locateAnchor(thread.anchor, texts);
      const index = range === null ? -1 : blocks.findIndex((block) => blockHolds(block, range));
      const block = blocks[index];
      return {
        thread,
        range: block === undefined ? null : range,
        blockKey: block?.key ?? null,
        order: block === undefined ? Number.POSITIVE_INFINITY : index * 1e7 + (range?.start ?? 0),
      };
    })
    .sort((a, b) => a.order - b.order);
}

export function usePageReview(
  page: PageChange,
  threads: readonly ReviewThread[],
  showResolved: boolean,
) {
  const texts = pageTexts(page);
  const blocks = diffBlocks(texts.before, texts.after);
  const placed = placeThreads(
    threads.filter((thread) => thread.path === page.path),
    blocks,
    texts,
  );
  const visible = placed.filter((entry) => showResolved || isOpenThread(entry.thread));
  const marks: ThreadMark[] = visible.flatMap((entry) =>
    entry.range === null ? [] : [{ id: entry.thread.id, ...entry.range }],
  );
  const pinned = new Set(
    visible.flatMap((entry) => (entry.blockKey === null ? [] : [entry.blockKey])),
  );
  const view = collapseUnchanged(blocks, 1, pinned);
  return { texts, blocks, placed, marks, view };
}

function useStackedMargins(
  list: RefObject<HTMLDivElement | null>,
  items: ReadonlyArray<{ id: string; blockKey: string | null }>,
): Record<string, number> {
  const [margins, setMargins] = useState<Record<string, number>>({});
  const [, setTick] = useState(0);

  useLayoutEffect(() => {
    const element = list.current;
    const root = element?.closest('[data-review-scroll]');
    if (element === null || element === undefined || root === null || root === undefined) return;
    const origin = element.getBoundingClientRect().top;
    let bottom = 0;
    let flowEnd = 0;
    const next: Record<string, number> = {};
    for (const item of items) {
      const card = element.querySelector<HTMLElement>(`[data-stack-id="${item.id}"]`);
      const block =
        item.blockKey === null
          ? null
          : root.querySelector<HTMLElement>(`[data-review-block="${item.blockKey}"]`);
      const wanted = block === null ? bottom : block.getBoundingClientRect().top - origin;
      const top = Math.max(wanted, bottom);
      next[item.id] = Math.round(top - flowEnd);
      flowEnd = top + (card?.offsetHeight ?? 0);
      bottom = flowEnd + CARD_GAP;
    }
    const same =
      Object.keys(next).length === Object.keys(margins).length &&
      Object.entries(next).every(([id, value]) => margins[id] === value);
    if (!same) setMargins(next);
  });

  useLayoutEffect(() => {
    const root = list.current?.closest('[data-review-scroll]');
    if (root === null || root === undefined || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setTick((value) => value + 1));
    observer.observe(root);
    for (const child of Array.from(root.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [list]);

  return margins;
}

export function ReviewPage({
  page,
  threads,
  actions,
  active,
  composer,
  creating,
  onActivate,
  onCompose,
  onComposerBody,
  onComposerSuggestion,
  onCancelCompose,
  onSubmitCompose,
}: {
  page: PageChange;
  threads: readonly ReviewThread[];
  actions: ThreadActions;
  active: string | null;
  composer: ComposerAt | null;
  creating: boolean;
  onActivate: (id: string | null) => void;
  onCompose: (blockKey: string, anchor: NewReviewAnchor, suggest: boolean) => void;
  onComposerBody: (body: string) => void;
  onComposerSuggestion: (replace: string) => void;
  onCancelCompose: () => void;
  onSubmitCompose: (body: string) => void;
}) {
  const { t } = useLingui();
  const [showResolved, setShowResolved] = useState(false);
  const { texts, blocks, placed, marks, view } = usePageReview(page, threads, showResolved);
  const list = useRef<HTMLDivElement>(null);
  const open = placed.filter((entry) => isOpenThread(entry.thread));
  const resolved = placed.filter((entry) => !isOpenThread(entry.thread));
  const pageComposer = composer?.path === page.path ? composer : null;
  const composerIndex =
    pageComposer === null ? -1 : blocks.findIndex((block) => block.key === pageComposer.blockKey);
  const stacked: Array<{ id: string; blockKey: string | null; order: number }> = [
    ...open.map((entry) => ({ id: entry.thread.id, blockKey: entry.blockKey, order: entry.order })),
    ...(pageComposer === null
      ? []
      : [{ id: COMPOSER_ID, blockKey: pageComposer.blockKey, order: composerIndex * 1e7 - 1 }]),
  ].sort((a, b) => a.order - b.order);
  const margins = useStackedMargins(list, stacked);
  const byId = new Map(placed.map((entry) => [entry.thread.id, entry]));
  const openCount = open.length;
  const resolvedCount = resolved.length;

  return (
    <div className="flex min-h-full" data-review-scroll="">
      <article className="min-w-0 flex-1 px-6 pt-8 pb-24 ps-14 lg:px-12 lg:ps-16">
        <div className="mx-auto max-w-2xl">
          <h2 className="mb-6 font-semibold text-3xl tracking-tight">{pageLabel(page.path)}</h2>
          {view.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t`This page is empty.`}</p>
          ) : (
            <ReviewDiff
              view={view}
              texts={texts}
              marks={marks}
              activeThread={active}
              canComment={actions.canAct}
              onPickThread={onActivate}
              onCompose={onCompose}
            />
          )}
        </div>
      </article>
      <aside
        aria-label={t`Review threads`}
        className="flex w-80 shrink-0 flex-col border-s bg-muted/10 xl:w-96"
      >
        <div className="sticky top-0 z-10 flex items-center gap-2 bg-background/95 px-3 py-3 backdrop-blur">
          <h2 className="flex-1 font-mono text-[0.7rem] text-muted-foreground uppercase tracking-wider">
            {t`Review threads · ${openCount} open`}
          </h2>
          {resolvedCount > 0 ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-expanded={showResolved}
              onClick={() => setShowResolved((value) => !value)}
            >
              {t`${resolvedCount} resolved`}
              {showResolved ? (
                <ChevronDown aria-hidden="true" />
              ) : (
                <ChevronRight aria-hidden="true" />
              )}
            </Button>
          ) : null}
        </div>
        {showResolved ? (
          <div className="flex flex-col gap-3 px-3 pb-3" data-testid="review-resolved-threads">
            {resolved.map((entry) => (
              <ReviewThreadCard
                key={entry.thread.id}
                thread={entry.thread}
                actions={actions}
                active={active === entry.thread.id}
                placed={entry.range !== null}
                onSelect={() => onActivate(entry.thread.id)}
              />
            ))}
          </div>
        ) : null}
        <div ref={list} className="flex flex-col px-3 pb-24">
          {stacked.map((item) => {
            const style = { marginTop: margins[item.id] ?? 0 };
            if (item.id === COMPOSER_ID && pageComposer !== null) {
              return (
                <div key={COMPOSER_ID} data-stack-id={COMPOSER_ID} style={style}>
                  <ReviewComposer
                    anchor={pageComposer.anchor}
                    body={pageComposer.body}
                    suggestion={pageComposer.suggestion}
                    busy={creating}
                    onBodyChange={onComposerBody}
                    onSuggestionChange={onComposerSuggestion}
                    onCancel={onCancelCompose}
                    onSubmit={onSubmitCompose}
                  />
                </div>
              );
            }
            const entry = byId.get(item.id);
            if (entry === undefined) return null;
            return (
              <div key={item.id} data-stack-id={item.id} style={style}>
                <ReviewThreadCard
                  thread={entry.thread}
                  actions={actions}
                  active={active === item.id}
                  placed={entry.range !== null}
                  onSelect={() => onActivate(item.id)}
                />
              </div>
            );
          })}
          {openCount === 0 && pageComposer === null ? (
            <p className="px-1 text-muted-foreground text-xs">
              {actions.canAct
                ? t`No open threads on this page. Hover a changed paragraph or select words to comment.`
                : t`No open threads on this page.`}
            </p>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
