import { describe, expect, test } from 'vitest';
import { type DiffBlock, diffBlocks } from '@/lib/gitquire/draft-diff';
import {
  anchorFromSelection,
  blockHolds,
  locateAnchor,
  paintBlock,
  paragraphAnchor,
} from './review-anchor';

const BEFORE =
  '# Travel\n\nBook trains for trips under five hours.\n\nHotels may cost up to 130 € a night.\n';
const AFTER =
  '# Travel\n\nBook trains for trips under six hours.\n\nHotels may cost up to 150 € a night. The meal allowance is 30 € a day.\n';
const texts = { before: BEFORE, after: AFTER };

function display(block: DiffBlock): string {
  return block.segments.map((segment) => segment.text).join('');
}

function blockWith(blocks: DiffBlock[], text: string): DiffBlock {
  const found = blocks.find((block) => display(block).includes(text));
  if (found === undefined) throw new Error(`no block with ${text}`);
  return found;
}

describe('diff segments keep their source offsets', () => {
  test('every segment points at its text in the old and new page', () => {
    for (const block of diffBlocks(BEFORE, AFTER)) {
      for (const segment of block.segments) {
        if (segment.kind !== 'added') {
          expect(BEFORE.slice(segment.oldAt, segment.oldAt + segment.size)).toBe(segment.text);
        }
        if (segment.kind !== 'removed') {
          expect(AFTER.slice(segment.newAt, segment.newAt + segment.size)).toBe(segment.text);
        }
      }
    }
  });
});

describe('anchorFromSelection', () => {
  const blocks = diffBlocks(BEFORE, AFTER);
  const hotels = blockWith(blocks, 'Hotels');

  test('quotes the selected words of the new version with context and paragraph lines', () => {
    const shown = display(hotels);
    const start = shown.indexOf('30 € a day');
    const anchor = anchorFromSelection(hotels, start, start + '30 € a day'.length, texts);
    expect(anchor).toMatchObject({ quote: '30 € a day', side: 'new', lines: [5, 5] });
    expect(AFTER.includes(`${anchor?.prefix}${anchor?.quote}${anchor?.suffix}`)).toBe(true);
    expect(anchor?.prefix.endsWith('allowance is ')).toBe(true);
    expect(anchor?.suffix).toBe('.\n');
  });

  test('a selection backwards gives the same anchor', () => {
    const shown = display(hotels);
    const start = shown.indexOf('a night');
    const forward = anchorFromSelection(hotels, start, start + 7, texts);
    const backward = anchorFromSelection(hotels, start + 7, start, texts);
    expect(backward).toEqual(forward);
  });

  test('a selection that spans removed and added words quotes only the new text', () => {
    const shown = display(hotels);
    const start = shown.indexOf('130');
    const end = shown.indexOf(' a night');
    const anchor = anchorFromSelection(hotels, start, end, texts);
    expect(anchor).toMatchObject({ quote: '150 €', side: 'new' });
  });

  test('removed words alone anchor on the old version', () => {
    const trains = blockWith(blocks, 'trains');
    const shown = display(trains);
    const start = shown.indexOf('five');
    const anchor = anchorFromSelection(trains, start, start + 4, texts);
    expect(anchor).toMatchObject({ quote: 'five', side: 'old', lines: [3, 3] });
    expect(BEFORE.includes(`${anchor?.prefix}five${anchor?.suffix}`)).toBe(true);
  });

  test('whitespace around the selection is trimmed and an empty selection gives nothing', () => {
    const shown = display(hotels);
    const start = shown.indexOf(' night');
    expect(anchorFromSelection(hotels, start, start + 6, texts)?.quote).toBe('night');
    expect(anchorFromSelection(hotels, start, start, texts)).toBeNull();
    expect(anchorFromSelection(hotels, start, start + 1, texts)).toBeNull();
  });
});

describe('paragraphAnchor', () => {
  test('quotes the whole changed paragraph of the new version', () => {
    const blocks = diffBlocks(BEFORE, AFTER);
    expect(paragraphAnchor(blockWith(blocks, 'Hotels'), texts)).toMatchObject({
      quote: 'Hotels may cost up to 150 € a night. The meal allowance is 30 € a day.',
      side: 'new',
      lines: [5, 5],
    });
  });

  test('a removed paragraph anchors on the old version', () => {
    const before = 'Keep.\n\nGone for good.\n\nEnd.\n';
    const after = 'Keep.\n\nEnd.\n';
    const blocks = diffBlocks(before, after);
    const gone = blockWith(blocks, 'Gone');
    expect(paragraphAnchor(gone, { before, after })).toMatchObject({
      quote: expect.stringContaining('Gone for good.'),
      side: 'old',
    });
  });
});

describe('anchors on very long passages stay within the server limits', () => {
  const row = (n: number) => `| row ${n} | ${'x'.repeat(80)} |`;
  const table = [
    '| name | value |',
    '| --- | --- |',
    ...Array.from({ length: 200 }, (_, n) => row(n)),
  ].join('\n');
  const before = 'Intro.\n\nOld.\n';
  const after = `Intro.\n\n${table}\n`;
  const blocks = diffBlocks(before, after);
  const tableBlock = blockWith(blocks, '| name |');

  test('a paragraph over 10,000 characters falls back to its first line plus its lines', () => {
    expect(table.length).toBeGreaterThan(10_000);
    const anchor = paragraphAnchor(tableBlock, { before, after });
    expect(anchor).toMatchObject({ quote: '| name | value |', side: 'new', lines: [3, 204] });
    expect(anchor?.prefix.length).toBeLessThanOrEqual(1_000);
    expect(anchor?.suffix.length).toBeLessThanOrEqual(1_000);
    expect(after.includes(`${anchor?.prefix}${anchor?.quote}${anchor?.suffix}`)).toBe(true);
    if (anchor === null) throw new Error('no anchor');
    const range = locateAnchor(anchor, { before, after });
    expect(range && after.slice(range.start, range.end)).toBe('| name | value |');
  });

  test('a selection over 10,000 characters on one line is cut to a short quote', () => {
    const line = 'word '.repeat(2_500).trim();
    const longAfter = `Intro.\n\n${line}\n`;
    const block = blockWith(diffBlocks(before, longAfter), 'word word');
    const anchor = paragraphAnchor(block, { before, after: longAfter });
    expect(anchor?.quote.length).toBeGreaterThan(0);
    expect(anchor?.quote.length).toBeLessThanOrEqual(500);
    expect(line.startsWith(anchor?.quote ?? '?')).toBe(true);
    expect(anchor?.lines).toEqual([3, 3]);
  });

  test('a selection of exactly 10,000 characters is kept whole', () => {
    const line = 'y'.repeat(10_000);
    const exactAfter = `Intro.\n\n${line}\n`;
    const block = blockWith(diffBlocks(before, exactAfter), 'yyyy');
    expect(paragraphAnchor(block, { before, after: exactAfter })?.quote).toBe(line);
  });
});

describe('locateAnchor', () => {
  test('picks the occurrence whose context matches', () => {
    const after = 'A cat sat.\n\nThe dog sat. The cat ran.\n';
    const range = locateAnchor(
      { quote: 'cat', prefix: 'The ', suffix: ' ran.', side: 'new' },
      { before: '', after },
    );
    expect(range).toEqual({
      side: 'new',
      start: after.lastIndexOf('cat'),
      end: after.lastIndexOf('cat') + 3,
    });
  });

  test('falls back to the given lines when there is no quote', () => {
    const range = locateAnchor(
      { quote: '', prefix: '', suffix: '', side: 'old', lines: [3, 3] },
      texts,
    );
    expect(range && BEFORE.slice(range.start, range.end)).toBe(
      'Book trains for trips under five hours.',
    );
  });

  test('returns nothing when the passage is gone', () => {
    expect(
      locateAnchor({ quote: 'not there', prefix: '', suffix: '', side: 'new' }, texts),
    ).toBeNull();
  });

  test('a located range highlights exactly the quoted words', () => {
    const blocks = diffBlocks(BEFORE, AFTER);
    const range = locateAnchor(
      { quote: '30 € a day', prefix: 'allowance is ', suffix: '.', side: 'new' },
      texts,
    );
    if (range === null) throw new Error('not located');
    const hotels = blockWith(blocks, 'Hotels');
    expect(blockHolds(hotels, range)).toBe(true);
    expect(blockHolds(blockWith(blocks, 'trains'), range)).toBe(false);
    const marked = paintBlock(hotels, [{ id: 'r-1', ...range }])
      .filter((piece) => piece.threads.includes('r-1'))
      .map((piece) => piece.text)
      .join('');
    expect(marked).toBe('30 € a day');
  });

  test('marks on the old side never paint added words', () => {
    const blocks = diffBlocks(BEFORE, AFTER);
    const trains = blockWith(blocks, 'trains');
    const range = locateAnchor({ quote: 'five', prefix: '', suffix: '', side: 'old' }, texts);
    if (range === null) throw new Error('not located');
    const pieces = paintBlock(trains, [{ id: 'r-2', ...range }]);
    expect(pieces.filter((piece) => piece.threads.length > 0)).toEqual([
      expect.objectContaining({ kind: 'removed', text: 'five' }),
    ]);
    expect(pieces.map((piece) => piece.text).join('')).toBe(display(trains));
  });
});
