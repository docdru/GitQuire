import { describe, expect, test } from 'vitest';
import { renameForTypedTitle, titleLineOf } from './title-line';

describe('titleLineOf', () => {
  test('shows the file name of a page without a title heading', () => {
    expect(titleLineOf('notes\n\n# Quotes\n', 'Books/Some Book', 'natural')).toEqual({
      title: 'Some Book',
      edit: { kind: 'name', folder: 'Books/', extension: '', hasHeading: false },
    });
    expect(titleLineOf('# Tasks\n', 'Daily/2026-12-30.mdx', 'natural')?.edit).toEqual({
      kind: 'name',
      folder: 'Daily/',
      extension: '.mdx',
      hasHeading: true,
    });
    expect(titleLineOf('text\n', 'meeting-notes', 'slug')?.title).toBe('Meeting notes');
  });

  test('is left out when a heading is the title', () => {
    expect(titleLineOf('# Some Book\n', 'Books/Some Book', 'natural')).toBeUndefined();
    expect(titleLineOf('# Weekly\n', 'meeting-notes', 'slug')).toBeUndefined();
    expect(titleLineOf('# Welcome\n', 'docs/README', 'natural')).toBeUndefined();
  });

  test('edits the title property under the key the page uses', () => {
    expect(titleLineOf('---\nTitle: Some Book\n---\n# Some Book\n', 'x', 'natural')).toEqual({
      title: 'Some Book',
      edit: { kind: 'property', key: 'Title' },
    });
  });

  test('cannot be edited on a page with a fixed name', () => {
    expect(titleLineOf('text\n', 'docs/index', 'natural')).toEqual({
      title: 'docs',
      edit: { kind: 'none' },
    });
  });
});

describe('renameForTypedTitle', () => {
  const inBooks = { folder: 'Books/', extension: '' };

  test('stays in the folder and keeps the extension', () => {
    expect(renameForTypedTitle('Books/Some Book', inBooks, '  Another  Book ')).toEqual({
      fromPath: 'Books/Some Book',
      toPath: 'Books/Another Book',
    });
    expect(renameForTypedTitle('a.mdx', { folder: '', extension: '.mdx' }, 'A/B')?.toPath).toBe(
      'A-B.mdx',
    );
  });

  test('does nothing for an empty or unchanged name', () => {
    expect(renameForTypedTitle('Books/Some Book', inBooks, '   ')).toBeUndefined();
    expect(renameForTypedTitle('Books/Some Book', inBooks, 'Some Book')).toBeUndefined();
  });
});
