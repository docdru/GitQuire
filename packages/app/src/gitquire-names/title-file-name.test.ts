import { describe, expect, test } from 'vitest';
import { renameForTitle, SettledTitles } from './title-file-name';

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

describe('SettledTitles', () => {
  test('keeps the latest title with the first previous title, across a rename', () => {
    const titles = new SettledTitles();
    titles.add({ docName: 'a', title: 'B', previousTitle: 'A' });
    titles.add({ docName: 'a', title: 'C', previousTitle: 'B' });
    titles.followRename('a', 'b');
    expect(titles.take()).toEqual({ docName: 'b', title: 'C', previousTitle: 'A' });
    expect(titles.take()).toBeUndefined();
  });
});
