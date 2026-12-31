import { describe, expect, test } from 'vitest';
import { editedTitleNamesFile, SettledTitles } from './title-file-name';

describe('SettledTitles', () => {
  test('keeps the latest title with the first previous title, across a rename', () => {
    const titles = new SettledTitles();
    titles.add({ docName: 'a', title: 'B', previousTitle: 'A', hasTitleProperty: false });
    titles.add({ docName: 'a', title: 'C', previousTitle: 'B', hasTitleProperty: false });
    titles.followRename('a', 'b');
    expect(titles.take()).toEqual({
      docName: 'b',
      title: 'C',
      previousTitle: 'A',
      hasTitleProperty: false,
    });
    expect(titles.take()).toBeUndefined();
  });
});

describe('editedTitleNamesFile', () => {
  const edit = (docName: string, previousTitle: string | undefined, hasTitleProperty = false) => ({
    docName,
    title: 'New',
    previousTitle,
    hasTitleProperty,
  });

  test('natural names: only a heading that said the same as the file name', () => {
    expect(editedTitleNamesFile(edit('notes/Plan', 'Plan'), 'natural')).toBe(true);
    expect(editedTitleNamesFile(edit('Q1 - Plan', 'Q1: Plan?'), 'natural')).toBe(true);
    expect(editedTitleNamesFile(edit('meeting-notes', 'Meeting Notes'), 'natural')).toBe(true);
    expect(editedTitleNamesFile(edit('Plan', 'Plan', true), 'natural')).toBe(true);
    expect(editedTitleNamesFile(edit('notes/foo.md', 'Foo'), 'natural')).toBe(true);
    expect(editedTitleNamesFile(edit('notes/Foo.mdx', 'Foo'), 'natural')).toBe(true);
    expect(editedTitleNamesFile(edit('Books/Some Book', 'Quotes'), 'natural')).toBe(false);
    expect(editedTitleNamesFile(edit('notes/foo.md', 'Quotes'), 'natural')).toBe(false);
    expect(editedTitleNamesFile(edit('Meeting Notes', undefined), 'natural')).toBe(false);
  });

  test('hyphenated names: a heading at the top unless a title property is set', () => {
    expect(editedTitleNamesFile(edit('meeting-notes', 'Weekly'), 'slug')).toBe(true);
    expect(editedTitleNamesFile(edit('meeting-notes', undefined), 'slug')).toBe(true);
    expect(editedTitleNamesFile(edit('meeting-notes', 'Weekly', true), 'slug')).toBe(false);
  });
});
