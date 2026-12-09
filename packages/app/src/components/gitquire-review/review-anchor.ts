import { contextMatchScore, findAllPassages } from '@gitquire/core/comments/passage-match';
import type { DiffBlock, KeyedSegment } from '@/lib/gitquire/draft-diff';
import type { NewReviewAnchor, ReviewAnchor, ReviewSide } from '@/lib/gitquire/reviews-api';

const CONTEXT_CHARS = 32;
const QUOTE_LIMIT = 10_000;
const CONTEXT_LIMIT = 1_000;
const SHORT_QUOTE_CHARS = 500;

export interface PageTexts {
  before: string;
  after: string;
}

export interface SideRange {
  side: ReviewSide;
  start: number;
  end: number;
}

export interface ThreadMark extends SideRange {
  id: string;
}

export interface PaintedPiece {
  key: string;
  kind: KeyedSegment['kind'];
  text: string;
  at: number;
  threads: string[];
}

function textOf(texts: PageTexts, side: ReviewSide): string {
  return side === 'new' ? texts.after : texts.before;
}

function onSide(segment: KeyedSegment, side: ReviewSide): boolean {
  return segment.kind === 'same' || (side === 'new') === (segment.kind === 'added');
}

function sideAt(segment: KeyedSegment, side: ReviewSide): number {
  return side === 'new' ? segment.newAt : segment.oldAt;
}

function isBreakMarker(segment: KeyedSegment): boolean {
  return segment.text.length !== segment.size;
}

function displayLength(segment: KeyedSegment): number {
  return segment.text.length;
}

function sourceOffset(segment: KeyedSegment, within: number): number {
  if (!isBreakMarker(segment)) return within;
  return within <= 0 ? 0 : segment.size;
}

function sidePosition(block: DiffBlock, display: number, side: ReviewSide): number {
  let at = 0;
  let last: KeyedSegment | undefined;
  for (const segment of block.segments) {
    const length = displayLength(segment);
    if (display < at + length || (display === at + length && segment === block.segments.at(-1))) {
      const base = sideAt(segment, side);
      return onSide(segment, side) ? base + sourceOffset(segment, display - at) : base;
    }
    at += length;
    last = segment;
  }
  if (last === undefined) return 0;
  return sideAt(last, side) + (onSide(last, side) ? last.size : 0);
}

export function blockRange(block: DiffBlock, side: ReviewSide): SideRange | null {
  const mine = block.segments.filter((segment) => onSide(segment, side));
  const first = mine[0];
  const last = mine.at(-1);
  if (first === undefined || last === undefined) return null;
  return { side, start: sideAt(first, side), end: sideAt(last, side) + last.size };
}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) if (text[i] === '\n') line += 1;
  return line;
}

function trimRange(text: string, start: number, end: number): [number, number] {
  let from = start;
  let to = end;
  while (from < to && /\s/.test(text[from] ?? '')) from += 1;
  while (to > from && /\s/.test(text[to - 1] ?? '')) to -= 1;
  return [from, to];
}

function shortQuoteEnd(text: string, from: number, to: number): number {
  const lineEnd = text.indexOf('\n', from);
  const cut = Math.min(to, from + SHORT_QUOTE_CHARS, lineEnd === -1 ? to : lineEnd);
  const [, end] = trimRange(text, from, cut);
  return end > from ? end : Math.min(to, from + SHORT_QUOTE_CHARS);
}

function anchorAt(
  texts: PageTexts,
  side: ReviewSide,
  start: number,
  end: number,
  paragraph: SideRange,
): NewReviewAnchor | null {
  const full = textOf(texts, side);
  const [from, whole] = trimRange(full, start, end);
  if (from >= whole) return null;
  const to = whole - from > QUOTE_LIMIT ? shortQuoteEnd(full, from, whole) : whole;
  const context = Math.min(CONTEXT_CHARS, CONTEXT_LIMIT);
  return {
    quote: full.slice(from, to),
    prefix: full.slice(Math.max(0, from - context), from),
    suffix: full.slice(to, to + context),
    side,
    lines: [
      lineAt(full, paragraph.start),
      lineAt(full, Math.max(paragraph.start, paragraph.end - 1)),
    ],
  };
}

function hasText(segment: KeyedSegment): boolean {
  return !isBreakMarker(segment) && segment.text.trim() !== '';
}

export function paragraphSide(block: DiffBlock): ReviewSide {
  const has = (kind: KeyedSegment['kind']) =>
    block.segments.some((segment) => segment.kind === kind && hasText(segment));
  return has('added') || !has('removed') ? 'new' : 'old';
}

export function paragraphAnchor(block: DiffBlock, texts: PageTexts): NewReviewAnchor | null {
  const side = paragraphSide(block);
  const range = blockRange(block, side);
  if (range === null) return null;
  return anchorAt(texts, side, range.start, range.end, range);
}

export function anchorFromSelection(
  block: DiffBlock,
  displayStart: number,
  displayEnd: number,
  texts: PageTexts,
): NewReviewAnchor | null {
  const from = Math.min(displayStart, displayEnd);
  const to = Math.max(displayStart, displayEnd);
  if (from === to) return null;
  let at = 0;
  let touchesNew = false;
  for (const segment of block.segments) {
    const length = displayLength(segment);
    const overlaps = at < to && at + length > from;
    if (overlaps && segment.kind !== 'removed' && hasText(segment)) {
      const local = segment.text.slice(Math.max(0, from - at), Math.min(length, to - at));
      if (local.trim() !== '') touchesNew = true;
    }
    at += length;
  }
  const side: ReviewSide = touchesNew ? 'new' : 'old';
  const paragraph = blockRange(block, side);
  if (paragraph === null) return null;
  return anchorAt(
    texts,
    side,
    sidePosition(block, from, side),
    sidePosition(block, to, side),
    paragraph,
  );
}

function lineSpan(text: string, [first, last]: [number, number]): [number, number] | null {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) if (text[i] === '\n') starts.push(i + 1);
  const start = starts[first - 1];
  if (start === undefined) return null;
  const next = starts[last];
  const end = next === undefined ? text.length : next - 1;
  return end > start ? [start, end] : null;
}

function occurrences(text: string, quote: string): Array<{ start: number; end: number }> {
  const exact: Array<{ start: number; end: number }> = [];
  for (let i = text.indexOf(quote); i !== -1; i = text.indexOf(quote, i + 1)) {
    exact.push({ start: i, end: i + quote.length });
  }
  if (exact.length > 0) return exact;
  return findAllPassages(text, quote, { syntaxIn: 'haystack' });
}

export function locateAnchor(
  anchor: Pick<ReviewAnchor, 'quote' | 'prefix' | 'suffix' | 'side' | 'lines'>,
  texts: PageTexts,
): SideRange | null {
  const full = textOf(texts, anchor.side);
  if (anchor.quote.trim() === '') {
    const span = anchor.lines === undefined ? null : lineSpan(full, anchor.lines);
    return span === null ? null : { side: anchor.side, start: span[0], end: span[1] };
  }
  let best: { start: number; end: number } | null = null;
  let bestScore = -1;
  for (const span of occurrences(full, anchor.quote)) {
    const score = contextMatchScore(full, span, anchor, { syntaxIn: 'none' });
    if (score > bestScore) {
      best = span;
      bestScore = score;
    }
  }
  return best === null ? null : { side: anchor.side, ...best };
}

export function blockHolds(block: DiffBlock, range: SideRange): boolean {
  const own = blockRange(block, range.side);
  return own !== null && range.start < own.end && range.end > own.start;
}

export function paintBlock(block: DiffBlock, marks: readonly ThreadMark[]): PaintedPiece[] {
  const pieces: PaintedPiece[] = [];
  let at = 0;
  for (const segment of block.segments) {
    const local = marks
      .filter((mark) => onSide(segment, mark.side))
      .map((mark) => {
        const base = sideAt(segment, mark.side);
        return {
          id: mark.id,
          from: Math.max(0, mark.start - base),
          to: Math.min(segment.size, mark.end - base),
        };
      })
      .filter((mark) => mark.from < mark.to);
    if (isBreakMarker(segment) || local.length === 0) {
      pieces.push({
        key: segment.key,
        kind: segment.kind,
        text: segment.text,
        at,
        threads: local.map((mark) => mark.id),
      });
      at += displayLength(segment);
      continue;
    }
    const cuts = [
      ...new Set([0, segment.size, ...local.flatMap((mark) => [mark.from, mark.to])]),
    ].sort((a, b) => a - b);
    for (let i = 0; i + 1 < cuts.length; i += 1) {
      const from = cuts[i] as number;
      const to = cuts[i + 1] as number;
      pieces.push({
        key: `${segment.key}.${from}`,
        kind: segment.kind,
        text: segment.text.slice(from, to),
        at: at + from,
        threads: local.filter((mark) => mark.from <= from && mark.to >= to).map((mark) => mark.id),
      });
    }
    at += displayLength(segment);
  }
  return pieces;
}
