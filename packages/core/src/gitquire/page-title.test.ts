import { describe, expect, test } from 'vitest';
import {
  fileNameForTitle,
  keepsFixedName,
  renameForTitle,
  retitleForName,
  titleChangeBetween,
  titleForTypedName,
  titleOf,
  withPageTitle,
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

describe('titleOf and withPageTitle', () => {
  test('the title property wins over the first top heading', () => {
    const page = '---\ntitle: Plan\ntags:\n  - a\n---\n\n# Heading\n';
    expect(titleOf(page)).toBe('Plan');
    expect(withPageTitle(page, 'Q1: Plan?')).toBe(
      '---\ntitle: "Q1: Plan?"\ntags:\n  - a\n---\n\n# Heading\n',
    );
  });

  test('headings of other levels and in code are not the title', () => {
    const page = 'Intro\n\n```sh\n# comment\n```\n\n## Section\n\n# Title\n\nText\n';
    expect(titleOf(page)).toBe('Title');
    expect(withPageTitle(page, 'New')).toBe(page.replace('# Title', '# New'));
    expect(titleOf('## Section\n')).toBeUndefined();
    expect(withPageTitle('## Section\n', 'New')).toBe('## Section\n');
  });

  test('formatting in a heading is not part of the title', () => {
    expect(titleOf('# **Plan** for `api` with [[People/Team|the team]] and [docs](a.md)\n')).toBe(
      'Plan for api with the team and docs',
    );
  });

  test('keeps Windows line endings', () => {
    expect(withPageTitle('# Old\r\n\r\nText\r\n', 'New')).toBe('# New\r\n\r\nText\r\n');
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
  test('reports a changed heading or title property', () => {
    expect(titleChangeBetween('# Plan\n\ntext\n', '# Plan B\n\ntext\n')).toEqual({
      from: 'Plan',
      to: 'Plan B',
    });
    expect(
      titleChangeBetween('---\ntitle: A\n---\n\n# X\n', '---\ntitle: B\n---\n\n# X\n'),
    ).toEqual({ from: 'A', to: 'B' });
  });

  test('ignores a first title, a removed title and a heading that moves up', () => {
    expect(titleChangeBetween('text\n', 'text\n\n# Later\n')).toBeUndefined();
    expect(titleChangeBetween('# Plan\n', 'text\n')).toBeUndefined();
    expect(titleChangeBetween('# Plan\n\n# Second\n', '# Second\n')).toBeUndefined();
    expect(titleChangeBetween('# Plan\n\none\n', '# Plan\n\ntwo\n')).toBeUndefined();
  });
});
