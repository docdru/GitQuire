import type { JSONContent } from '@tiptap/core';
import { describe, expect, test } from 'vitest';
import { getSharedMarkdownManager } from '@/editor/utils/md-singleton';
import { splitIntoSlides } from './split-slides';

function textOf(node: JSONContent): string {
  if (typeof node.text === 'string') return node.text;
  return (node.content ?? []).map(textOf).join(' ');
}

function deck(source: string) {
  const result = splitIntoSlides(source, getSharedMarkdownManager());
  return { breakOn: result.breakOn, texts: result.slides.map((slide) => textOf(slide).trim()) };
}

describe('splitIntoSlides', () => {
  test('splits on --- lines and drops the rules', () => {
    const result = deck('# Launch\n\nIntro\n\n---\n\n## Where we are\n\n- Beta\n\n---\n\nThanks\n');
    expect(result.breakOn).toBe('rule');
    expect(result.texts).toEqual(['Launch Intro', 'Where we are Beta', 'Thanks']);
  });

  test('ignores the frontmatter fences', () => {
    const result = deck('---\ntitle: Launch\n---\n\n# One\n\n---\n\n# Two\n');
    expect(result.breakOn).toBe('rule');
    expect(result.texts).toEqual(['One', 'Two']);
  });

  test('starts a slide at each level 1 or 2 heading when the page has no rules', () => {
    const result = deck(
      'Opening line\n\n# Title\n\nText\n\n## Part A\n\n### Detail\n\nMore\n\n## Part B\n',
    );
    expect(result.breakOn).toBe('heading');
    expect(result.texts).toEqual(['Opening line', 'Title Text', 'Part A Detail More', 'Part B']);
  });

  test('keeps a page with neither rules nor headings as one slide', () => {
    const result = deck('Just a paragraph.\n\nAnd another.\n');
    expect(result.breakOn).toBe('none');
    expect(result.texts).toEqual(['Just a paragraph. And another.']);
  });

  test('skips empty slides from leading, trailing or doubled rules', () => {
    const result = deck('---\nslides: true\n---\n\n---\n\nOne\n\n---\n\n---\n\nTwo\n\n---\n');
    expect(result.texts).toEqual(['One', 'Two']);
  });

  test('gives no slides for an empty page', () => {
    expect(deck('').texts).toEqual([]);
    expect(deck('---\ntitle: Empty\n---\n').texts).toEqual([]);
  });
});
