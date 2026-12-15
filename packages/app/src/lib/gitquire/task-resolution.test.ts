import { describe, expect, test } from 'vitest';
import { doneTaskParts, openTaskParts, resolutionArrow } from './task-resolution';

function parts(text: string): [string, string][] {
  return doneTaskParts(text).map((part) => [part.kind, text.slice(part.from, part.to)]);
}

describe('resolutionArrow', () => {
  test.each([
    ['Call gardener → Gardener comes', '→'],
    ['Call gardener -> Gardener comes', '->'],
    ['Call gardener --> Gardener comes', '-->'],
    ['--> Gardener comes', '-->'],
  ])('finds the arrow in %s', (text, arrow) => {
    const found = resolutionArrow(text);
    expect(found === null ? null : text.slice(found.from, found.to)).toBe(arrow);
  });

  test.each([
    'Rename a->b in the config',
    'Map old-->new',
    'Ends with an arrow ->',
    'No arrow at all',
    'Not an em dash — here',
  ])('finds no arrow in %s', (text) => {
    expect(resolutionArrow(text)).toBeNull();
  });

  test('only the first arrow splits', () => {
    expect(parts('Move A → B → done')).toEqual([
      ['done', 'Move A'],
      ['arrow', ' →'],
      ['resolution', ' B → done'],
    ]);
  });
});

describe('doneTaskParts', () => {
  test('strikes the task, keeps mentions and the resolution unstruck', () => {
    expect(parts('@drueffer Call gardener --> Gardener comes on 2026-01-12 15:00')).toEqual([
      ['mention', '@drueffer'],
      ['done', ' Call gardener'],
      ['arrow', ' -->'],
      ['resolution', ' Gardener comes on 2026-01-12 15:00'],
    ]);
  });

  test('without an arrow the whole text is done except mentions', () => {
    expect(parts('Collect screenshots for @bob')).toEqual([
      ['done', 'Collect screenshots for '],
      ['mention', '@bob'],
    ]);
  });

  test('an email address is not a mention', () => {
    expect(parts('Mail bob@example.com')).toEqual([['done', 'Mail bob@example.com']]);
  });
});

describe('openTaskParts', () => {
  function open(text: string): [boolean, string][] {
    return openTaskParts(text).map((part) => [part.mention, text.slice(part.from, part.to)]);
  }

  test('marks each mention and keeps the rest as text', () => {
    expect(open('@drueffer Check about Bausparvertrag with @bob')).toEqual([
      [true, '@drueffer'],
      [false, ' Check about Bausparvertrag with '],
      [true, '@bob'],
    ]);
  });

  test('ignores email addresses and arrows', () => {
    expect(open('Mail ann@example.com -> done')).toEqual([[false, 'Mail ann@example.com -> done']]);
  });
});
