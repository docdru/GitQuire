import { useLingui } from '@lingui/react/macro';
import { MessageSquarePlus, PencilLine, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { DiffBlock, DiffGap } from '@/lib/gitquire/draft-diff';
import type { NewReviewAnchor } from '@/lib/gitquire/reviews-api';
import { cn } from '@/lib/utils';
import {
  anchorFromSelection,
  type PageTexts,
  type PaintedPiece,
  paintBlock,
  paragraphAnchor,
  type ThreadMark,
} from './review-anchor';

interface Offered {
  blockKey: string;
  anchor: NewReviewAnchor;
  top: number;
  left: number;
}

export function displayOffset(block: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange();
  range.setStart(block, 0);
  if (block.contains(node)) range.setEnd(node, offset);
  else range.setEnd(block, block.childNodes.length);
  return range.toString().length;
}

function blockElementOf(node: Node | null): HTMLElement | null {
  const element = node instanceof Element ? node : (node?.parentElement ?? null);
  return element?.closest<HTMLElement>('[data-review-block]') ?? null;
}

export function ReviewDiff({
  view,
  texts,
  marks,
  activeThread,
  canComment,
  onPickThread,
  onCompose,
}: {
  view: Array<DiffBlock | DiffGap>;
  texts: PageTexts;
  marks: readonly ThreadMark[];
  activeThread: string | null;
  canComment: boolean;
  onPickThread: (id: string) => void;
  onCompose: (blockKey: string, anchor: NewReviewAnchor, suggest: boolean) => void;
}) {
  const { t } = useLingui();
  const container = useRef<HTMLDivElement>(null);
  const [offered, setOffered] = useState<Offered | null>(null);
  const blocks = view.filter((entry): entry is DiffBlock => !('gap' in entry));

  useEffect(() => {
    if (!canComment) return;
    const update = () => {
      const selection = document.getSelection();
      const root = container.current;
      if (
        selection === null ||
        root === null ||
        selection.isCollapsed ||
        selection.rangeCount === 0
      ) {
        setOffered(null);
        return;
      }
      const startBlock = blockElementOf(selection.anchorNode);
      const endBlock = blockElementOf(selection.focusNode);
      const element = startBlock ?? endBlock;
      if (element === null || !root.contains(element)) {
        setOffered(null);
        return;
      }
      const block = blocks.find((entry) => entry.key === element.dataset.reviewBlock);
      if (block === undefined) {
        setOffered(null);
        return;
      }
      const a = displayOffset(element, selection.anchorNode as Node, selection.anchorOffset);
      const b = displayOffset(element, selection.focusNode as Node, selection.focusOffset);
      const anchor = anchorFromSelection(block, a, b, texts);
      if (anchor === null) {
        setOffered(null);
        return;
      }
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      const box = root.getBoundingClientRect();
      setOffered({
        blockKey: block.key,
        anchor,
        top: rect.top - box.top,
        left: Math.max(0, rect.left - box.left),
      });
    };
    document.addEventListener('selectionchange', update);
    return () => document.removeEventListener('selectionchange', update);
  });

  function compose(blockKey: string, anchor: NewReviewAnchor, suggest = false) {
    document.getSelection()?.removeAllRanges();
    setOffered(null);
    onCompose(blockKey, anchor, suggest);
  }

  return (
    <div
      ref={container}
      className="relative flex flex-col gap-3 font-serif text-[1.05rem] leading-relaxed"
      data-testid="review-diff"
    >
      {view.map((entry) =>
        'gap' in entry ? (
          <p
            key={entry.key}
            className="border-t border-dashed pt-1 text-center font-sans text-muted-foreground text-xs"
          >
            {entry.gap === 1 ? t`1 unchanged paragraph` : t`${entry.gap} unchanged paragraphs`}
          </p>
        ) : (
          <div key={entry.key} className="group relative">
            {canComment && entry.changed ? (
              <Button
                type="button"
                size="icon-xs"
                className="absolute -start-8 top-0.5 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
                aria-label={t`Comment on this paragraph`}
                onClick={() => {
                  const anchor = paragraphAnchor(entry, texts);
                  if (anchor !== null) compose(entry.key, anchor);
                }}
              >
                <Plus aria-hidden="true" />
              </Button>
            ) : null}
            <p
              data-review-block={entry.key}
              className={cn(
                'whitespace-pre-wrap break-words rounded-md px-1 group-hover:bg-muted/40',
                !entry.changed && 'text-muted-foreground',
              )}
            >
              {paintBlock(entry, marks).map((piece) => (
                <Piece
                  key={piece.key}
                  piece={piece}
                  active={activeThread !== null && piece.threads.includes(activeThread)}
                  onPick={onPickThread}
                />
              ))}
            </p>
          </div>
        ),
      )}
      {offered === null ? null : (
        <div
          role="toolbar"
          aria-label={t`Selected text`}
          data-testid="review-selection-toolbar"
          className="absolute z-10 flex -translate-y-full gap-1 rounded-lg border bg-popover p-1 font-sans shadow-md"
          style={{ top: offered.top - 4, left: offered.left }}
        >
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => compose(offered.blockKey, offered.anchor)}
          >
            <MessageSquarePlus aria-hidden="true" />
            {t`Comment`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={offered.anchor.side !== 'new'}
            title={
              offered.anchor.side === 'new' ? undefined : t`Suggest changes on the new text only`
            }
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => compose(offered.blockKey, offered.anchor, true)}
          >
            <PencilLine aria-hidden="true" />
            {t`Suggest a change`}
          </Button>
        </div>
      )}
    </div>
  );
}

function Piece({
  piece,
  active,
  onPick,
}: {
  piece: PaintedPiece;
  active: boolean;
  onPick: (id: string) => void;
}) {
  const marked = piece.threads.length > 0;
  const className = cn(
    piece.kind === 'added' && 'rounded-sm bg-success/20 text-foreground no-underline',
    piece.kind === 'removed' &&
      'rounded-sm bg-destructive/15 text-foreground decoration-destructive',
    marked &&
      'cursor-pointer bg-warning/25 underline decoration-2 decoration-warning underline-offset-4',
    marked && active && 'bg-primary/15 decoration-primary',
    marked && piece.kind === 'removed' && 'line-through',
  );
  const props = {
    'data-at': piece.at,
    className,
    ...(marked
      ? {
          'data-review-mark': piece.threads.join(' '),
          onClick: () => onPick(piece.threads[0] as string),
        }
      : {}),
  };
  if (piece.kind === 'added') return <ins {...props}>{piece.text}</ins>;
  if (piece.kind === 'removed') return <del {...props}>{piece.text}</del>;
  return <span {...props}>{piece.text}</span>;
}
