import { describe, expect, test } from 'vitest';
import { SettledTitles } from './title-file-name';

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
