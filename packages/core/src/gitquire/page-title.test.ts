import { describe, expect, test } from 'vitest';
import {
  fileNameForTitle,
  keepsFixedName,
  leadingHeading,
  namingHeading,
  pageTitle,
  renameForTitle,
  retitleForName,
  titleChangeBetween,
  titleForTypedName,
  titleProperty,
  titlePropertyKey,
  withLeadingHeading,
} from './page-title.ts';

describe('fileNameForTitle', () => {
  test.each([
    ['Q1: Plan?', 'natural', 'Q1 - Plan'],
    ['A/B test', 'natural', 'A-B test'],
    ['v1.2', 'natural', 'v1.2'],
    ['Kick Off', 'slug', 'kick-off'],
    ['🚀', 'natural', '🚀'],
    ['Kick Off', 'off', undefined],
    ['???', 'natural', undefined],
    ['', 'natural', undefined],
    ['.hidden', 'natural', undefined],
    ['README', 'natural', undefined],
  ] as const)('%s with %s is %s', (title, rule, name) => {
    expect(fileNameForTitle(title, rule)).toBe(name);
  });

  test('pages with a meaning in their name keep it', () => {
    for (const name of ['README', 'index', 'AGENTS', 'log', '.x', '_x']) {
      expect(keepsFixedName(name)).toBe(true);
    }
    expect(keepsFixedName('Indexing')).toBe(false);
  });
});

const BOOK = [
  '---',
  'Title: Some Book',
  'type: book',
  '---',
  '[[Another Page]]',
  '',
  ...Array.from({ length: 90 }, (_, index) => `note ${index}`),
  '',
  '# [[Quotes]]',
  '',
].join('\n');

describe('pageTitle', () => {
  test('the reported page is named by its property, in any case', () => {
    for (const rule of ['natural', 'slug', 'off'] as const) {
      expect(pageTitle(BOOK, 'Books/Some Book', rule)).toEqual({
        title: 'Some Book',
        source: 'property',
      });
    }
    expect(titleProperty('---\nTITLE: Loud\n---\n')).toBe('Loud');
    expect(titlePropertyKey('---\nTITLE: Loud\n---\n')).toBe('TITLE');
    expect(titlePropertyKey('---\ntype: book\n---\n')).toBeUndefined();
    expect(titleProperty('---\nTitle: Upper\ntitle: lower\n---\n')).toBe('lower');
    expect(titleProperty('---\ntitle: 1984\n---\n')).toBe('1984');
    expect(titleProperty('---\ntitle: ""\n---\n')).toBeUndefined();
    expect(titleProperty('---\nTitle: "Kept"\nbroken: [\n---\n')).toBe('Kept');
    expect(titleProperty('---\na: &a\n  b: *a\ntitle: Loop\n---\n')).toBe('Loop');
  });

  test('a heading further down never names the page', () => {
    const page = BOOK.replace('Title: Some Book\n', '');
    expect(pageTitle(page, 'Books/Some Book', 'natural').title).toBe('Some Book');
    expect(pageTitle(page, 'books/some-book', 'slug').title).toBe('Some book');
    expect(pageTitle(page, 'Books/Some Book', 'off').title).toBe('Some Book');
    expect(namingHeading(page, 'Books/Some Book', 'natural')).toBeUndefined();
    expect(namingHeading(page, 'books/some-book', 'slug')).toBeUndefined();
  });

  test.each([
    ['# Quotes\n\ntext\n', 'Books/Some Book', 'Some Book', 'name'],
    ['# Tasks\n', 'Daily/2026-12-30', '2026-12-30', 'name'],
    ['text\n', 'Meeting Notes', 'Meeting Notes', 'name'],
    ['# Q1: Plan?\n', 'Q1 - Plan', 'Q1: Plan?', 'heading'],
    ['# Meeting Notes\n', 'meeting-notes', 'Meeting Notes', 'heading'],
    ['# meeting notes\n', 'Meeting Notes', 'meeting notes', 'heading'],
    ['\n\n<!-- note\nmore -->\n\n# Plan\n', 'Plan', 'Plan', 'heading'],
    ['```sh\n# Plan\n```\n', 'Plan', 'Plan', 'name'],
    ['## Plan\n', 'Plan', 'Plan', 'name'],
  ] as const)('natural names: %j in %s is %s from the %s', (page, docName, title, source) => {
    expect(pageTitle(page, docName, 'natural')).toEqual({ title, source });
  });

  test.each([
    ['# Weekly Meeting\n', 'notes/meeting-notes', 'Weekly Meeting', 'heading'],
    ['text\n\n# Later\n', 'notes/meeting-notes', 'Meeting notes', 'name'],
    ['```\n# comment\n```\n', 'notes/meeting-notes', 'Meeting notes', 'name'],
  ] as const)('hyphenated names: %j in %s is %s from the %s', (page, docName, title, source) => {
    expect(pageTitle(page, docName, 'slug')).toEqual({ title, source });
  });

  test('the style off uses a heading at the top, then the name as it is', () => {
    expect(pageTitle('# Any\n', 'a-b', 'off').title).toBe('Any');
    expect(pageTitle('text\n', 'a-b', 'off').title).toBe('a-b');
  });

  test('fixed names use a heading at the top, then the folder', () => {
    expect(pageTitle('# Welcome\n', 'docs/README', 'natural').title).toBe('Welcome');
    expect(pageTitle('text\n', 'docs/index', 'natural').title).toBe('docs');
    expect(pageTitle('text\n', 'index', 'natural').title).toBe('index');
    expect(pageTitle('text\n', 'team/log', 'natural').title).toBe('log');
    expect(pageTitle('# My Skill\n', '.gitquire/skills/my-skill/SKILL', 'natural').title).toBe(
      'My Skill',
    );
    expect(namingHeading('# My Skill\n', 'skills/my-skill/SKILL', 'natural')).toBeUndefined();
  });

  test('link syntax, formatting and closing marks are not part of the title', () => {
    expect(leadingHeading('# [[Quotes]]\n')?.text).toBe('Quotes');
    expect(leadingHeading('# [[Page|Text]]\n')?.text).toBe('Text');
    expect(
      leadingHeading('# **Plan** for `api` with [[People/Team|the team]] and [docs](a.md)\n')?.text,
    ).toBe('Plan for api with the team and docs');
    expect(leadingHeading('# Title ##\n')?.text).toBe('Title');
    expect(leadingHeading('# C#\n')?.text).toBe('C#');
    expect(leadingHeading('# ###\n')?.text).toBe('');
  });
});

describe('namingHeading', () => {
  test('natural names: only a heading at the top that says the same as the file name', () => {
    expect(namingHeading('# Plan\n', 'notes/Plan', 'natural')).toEqual({ line: 0, text: 'Plan' });
    expect(namingHeading('---\ntitle: Shown\n---\n\n# Plan\n', 'Plan', 'natural')?.text).toBe(
      'Plan',
    );
    expect(namingHeading('# Agenda\n', 'Meeting Notes', 'natural')).toBeUndefined();
  });

  test('hyphenated names: a heading at the top unless a title property is set', () => {
    expect(namingHeading('# Weekly\n', 'meeting-notes', 'slug')?.text).toBe('Weekly');
    expect(namingHeading('---\ntitle: Shown\n---\n# Weekly\n', 'x', 'slug')).toBeUndefined();
  });

  test('fixed names and the style off have none', () => {
    expect(namingHeading('# README\n', 'README', 'natural')).toBeUndefined();
    expect(namingHeading('# Plan\n', 'Plan', 'off')).toBeUndefined();
  });
});

describe('withLeadingHeading', () => {
  test('replaces the heading at the top and nothing else', () => {
    expect(withLeadingHeading('# Old\r\n\r\nText\r\n', 'New')).toBe('# New\r\n\r\nText\r\n');
    expect(withLeadingHeading('---\ntitle: T\n---\n\n# Old\n', 'New')).toBe(
      '---\ntitle: T\n---\n\n# New\n',
    );
    expect(withLeadingHeading('Intro\n\n# Later\n', 'New')).toBe('Intro\n\n# Later\n');
  });
});

describe('retitleForName', () => {
  test('the typed name becomes the title', () => {
    expect(
      retitleForName(
        '# Old\n\nText\n',
        { from: 'Old', to: 'New - Plan', typed: 'New: Plan' },
        'natural',
      ),
    ).toBe('# New: Plan\n\nText\n');
  });

  test('a title that already names the file stays', () => {
    const page = '# Kick Off!\n\nText\n';
    expect(retitleForName(page, { from: 'old', to: 'kick-off', typed: 'kick-off' }, 'slug')).toBe(
      page,
    );
  });

  test('a hyphenated name reads as words', () => {
    expect(titleForTypedName('kick-off-plan', 'slug')).toBe('Kick off plan');
    expect(titleForTypedName('kick-off-plan', 'natural')).toBe('kick-off-plan');
  });

  test('fixed names and the style off never change the title', () => {
    const page = '# Welcome\n\nText\n';
    expect(retitleForName(page, { from: 'README', to: 'Guide', typed: 'Guide' }, 'natural')).toBe(
      page,
    );
    expect(retitleForName(page, { from: 'a', to: 'b', typed: 'b' }, 'off')).toBe(page);
  });
});

describe('renameForTitle', () => {
  test('stays in the folder and follows the style', () => {
    expect(renameForTitle('notes/Untitled', 'A/B: Test', 'natural')).toEqual({
      fromPath: 'notes/Untitled',
      toPath: 'notes/A-B - Test',
    });
    expect(renameForTitle('notes/untitled', 'Kick Off', 'slug')?.toPath).toBe('notes/kick-off');
    expect(renameForTitle('notes/a.mdx', 'Kick Off', 'natural')?.toPath).toBe('notes/Kick Off.mdx');
  });

  test('does nothing for a matching name, a fixed name or the style off', () => {
    expect(renameForTitle('Q1 - Plan', 'Q1: Plan?', 'natural')).toBeUndefined();
    expect(renameForTitle('docs/README', 'Welcome', 'natural')).toBeUndefined();
    expect(renameForTitle('Plan', 'Other', 'off')).toBeUndefined();
  });
});

describe('titleChangeBetween', () => {
  test('reports an edited title heading', () => {
    expect(titleChangeBetween('# Plan\n\ntext\n', '# Plan B\n\ntext\n', 'Plan', 'natural')).toEqual(
      { from: 'Plan', to: 'Plan B' },
    );
    expect(titleChangeBetween('# Old\n', '# New\n', 'notes/any-name', 'slug')).toEqual({
      from: 'Old',
      to: 'New',
    });
  });

  test('ignores headings that do not name the file', () => {
    expect(
      titleChangeBetween('# Quotes\n', '# Citations\n', 'Some Book', 'natural'),
    ).toBeUndefined();
    expect(
      titleChangeBetween(
        BOOK,
        BOOK.replace('[[Quotes]]', 'Citations'),
        'Books/Some Book',
        'natural',
      ),
    ).toBeUndefined();
    expect(
      titleChangeBetween('text\n', '# Agenda\n\ntext\n', 'Meeting Notes', 'natural'),
    ).toBeUndefined();
    expect(titleChangeBetween('# Plan\n', '# Plan B\n', 'Plan', 'off')).toBeUndefined();
  });

  test('a title property never renames', () => {
    expect(
      titleChangeBetween(
        '---\ntitle: A\n---\n\n# X\n',
        '---\ntitle: B\n---\n\n# X\n',
        'A',
        'natural',
      ),
    ).toBeUndefined();
    expect(
      titleChangeBetween('---\ntitle: A\n---\n# X\n', '---\ntitle: A\n---\n# Y\n', 'x', 'slug'),
    ).toBeUndefined();
  });

  test('ignores a first title, a removed title and a heading that moves up', () => {
    expect(titleChangeBetween('text\n', 'text\n\n# Later\n', 'Plan', 'natural')).toBeUndefined();
    expect(titleChangeBetween('# Plan\n', 'text\n', 'Plan', 'natural')).toBeUndefined();
    expect(
      titleChangeBetween('# Plan\n\n# Second\n', '# Second\n', 'Plan', 'natural'),
    ).toBeUndefined();
    expect(
      titleChangeBetween('# Plan\n\none\n', '# Plan\n\ntwo\n', 'Plan', 'natural'),
    ).toBeUndefined();
  });
});
