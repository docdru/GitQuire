import { describe, expect, test } from 'vitest';
import { htmlToMdast, mdastToMarkdown } from './html-to-mdast.ts';

describe('htmlToMdast', () => {
  test('parses unpaired low surrogates instead of throwing', () => {
    expect(() => htmlToMdast('<p>a\udc00\udc00b</p>')).not.toThrow();
  });

  test('keeps emoji intact', () => {
    expect(mdastToMarkdown(htmlToMdast('<p>a 😀 b</p>')).trim()).toBe('a 😀 b');
  });
});
