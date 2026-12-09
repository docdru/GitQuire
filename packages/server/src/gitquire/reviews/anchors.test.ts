import { describe, expect, it } from 'vitest';
import { locate, paragraphRanges, passageAt, placeOnHost } from './anchors.ts';

const PAGE = [
  '---',
  'title: Plan',
  '---',
  '# Plan',
  '',
  'First paragraph has',
  'two lines.',
  '',
  '```js',
  'const a = 1;',
  '',
  'const b = 2;',
  '```',
  '',
  'Last **bold** words.',
  '',
].join('\n');

const GITHUB = { ranges: true, fileComments: true };
const FORGEJO = { ranges: false, fileComments: false };

describe('paragraph ranges', () => {
  it('splits the Markdown source on blank lines, keeping frontmatter and fences whole', () => {
    expect(paragraphRanges(PAGE)).toEqual([
      [1, 3],
      [4, 4],
      [6, 7],
      [9, 13],
      [15, 15],
    ]);
  });
});

describe('locating a quote', () => {
  it('maps a selection to the lines of its paragraph', () => {
    expect(locate(PAGE, { quote: 'two lines', prefix: '', suffix: '' })).toEqual([6, 7]);
    expect(locate(PAGE, { quote: 'const b', prefix: '', suffix: '' })).toEqual([9, 13]);
  });

  it('finds rendered text without the Markdown marks', () => {
    expect(locate(PAGE, { quote: 'Last bold words', prefix: '', suffix: '' })).toEqual([15, 15]);
  });

  it('uses prefix and suffix to pick between repeated passages', () => {
    const text = 'Intro.\n\nSame words here.\n\nMiddle.\n\nSame words here.\n';
    expect(locate(text, { quote: 'Same words', prefix: 'Middle.\n\n', suffix: '' })).toEqual([
      7, 7,
    ]);
    expect(locate(text, { quote: 'Same words', prefix: 'Intro.\n\n', suffix: '' })).toEqual([3, 3]);
  });

  it('answers nothing when the passage is gone or empty', () => {
    expect(locate(PAGE, { quote: 'not there', prefix: '', suffix: '' })).toBeUndefined();
    expect(locate(PAGE, { quote: '  ', prefix: '', suffix: '' })).toBeUndefined();
  });

  it('takes the passage and its context from lines', () => {
    const passage = passageAt(PAGE, [6, 7]);
    expect(passage.quote).toBe('First paragraph has\ntwo lines.');
    expect(passage.prefix.endsWith('# Plan\n')).toBe(true);
    expect(passage.suffix.startsWith('\n```js')).toBe(true);
  });
});

describe('placing a comment on the host', () => {
  const diff = { new: new Set([5, 6, 7, 8, 9]), old: new Set([6]) };

  it('sends a GitHub range inside the diff, shrunk to the lines that are in it', () => {
    expect(placeOnHost(GITHUB, [6, 7], 'new', diff, true)).toEqual({
      lines: [6, 7],
      quoted: false,
    });
    expect(placeOnHost(GITHUB, [8, 12], 'new', diff, true)).toEqual({
      lines: [8, 9],
      quoted: false,
    });
  });

  it('sends only the run of diff lines that ends at the last one when two hunks split the range', () => {
    const split = { new: new Set([3, 4, 5, 9, 10]), old: new Set<number>() };
    expect(placeOnHost(GITHUB, [4, 12], 'new', split, true)).toEqual({
      lines: [9, 10],
      quoted: false,
    });
    expect(placeOnHost(GITHUB, [4, 8], 'new', split, true)).toEqual({
      lines: [4, 5],
      quoted: false,
    });
  });

  it('falls back to a GitHub file comment that quotes the passage outside the diff (RG5)', () => {
    expect(placeOnHost(GITHUB, [20, 22], 'new', diff, true)).toEqual({ quoted: true });
    expect(placeOnHost(GITHUB, undefined, 'new', diff, false)).toEqual({ quoted: false });
    expect(placeOnHost(GITHUB, [6, 7], 'new', undefined, true)).toEqual({ quoted: true });
  });

  it('sends one Forgejo line, the last line of the paragraph inside the hunks (RV3)', () => {
    expect(placeOnHost(FORGEJO, [6, 12], 'new', diff, true)).toEqual({
      lines: [9, 9],
      quoted: false,
    });
    expect(placeOnHost(FORGEJO, [6, 6], 'old', diff, true)).toEqual({
      lines: [6, 6],
      quoted: false,
    });
  });

  it('puts a Forgejo comment outside the hunks on the nearest line and quotes the passage', () => {
    expect(placeOnHost(FORGEJO, [30, 31], 'new', diff, true)).toEqual({
      lines: [9, 9],
      quoted: true,
    });
    expect(placeOnHost(FORGEJO, [6, 7], 'new', undefined, true)).toBeUndefined();
  });
});
