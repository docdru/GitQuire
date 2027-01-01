import { describe, expect, it } from 'vitest';
import {
  choiceAllows,
  readWikiChoice,
  wikiChoiceFields,
  wikiChoiceSummary,
} from './agent-wikis.ts';

const WIKIS = [
  { key: 'github-1', name: 'github/team/a' },
  { key: 'github-2', name: 'github/team/b' },
];
const exists = (key: string) => /^github-[1-4]$/.test(key);

function read(body: string, previous?: string[]) {
  return readWikiChoice(new URLSearchParams(body), previous, exists);
}

describe('the wikis of an agent', () => {
  it('allows every wiki without a choice, and only the chosen ones with one', () => {
    expect(choiceAllows(undefined, 'github-1')).toBe(true);
    expect(choiceAllows(['github-1'], 'github-1')).toBe(true);
    expect(choiceAllows(['github-1'], 'github-2')).toBe(false);
    expect(choiceAllows([], 'github-1')).toBe(false);
  });

  it('reads the form', () => {
    expect(read('wikis=all&shown=github-1&wiki=github-1')).toEqual({ choice: undefined });
    expect(read('wikis=only&shown=github-1,github-2&wiki=github-2')).toEqual({
      choice: ['github-2'],
    });
    expect(read('wikis=only&shown=github-1,github-9&wiki=github-9')).toBe('none-chosen');
    expect(read('wikis=only&shown=github-1')).toBe('none-chosen');
    expect(read('')).toBe('none-chosen');
  });

  it('keeps a chosen wiki the form did not show, and drops one that was shown and unticked', () => {
    expect(
      read('wikis=only&shown=github-1,github-2&wiki=github-1', ['github-2', 'github-3']),
    ).toEqual({
      choice: ['github-1', 'github-3'],
    });
  });

  it('names the chosen wikis and counts those not available', () => {
    expect(wikiChoiceSummary(WIKIS, undefined)).toBe('All wikis');
    expect(wikiChoiceSummary(WIKIS, ['github-2'])).toBe('github/team/b');
    expect(wikiChoiceSummary(WIKIS, ['github-2', 'github-3'])).toBe(
      'github/team/b, 1 not available now',
    );
  });

  it('escapes names in the form', () => {
    expect(wikiChoiceFields([{ key: 'github-1', name: '<b>' }], undefined)).toContain('&lt;b&gt;');
  });
});
