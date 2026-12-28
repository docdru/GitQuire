import { describe, expect, test } from 'vitest';
import { openItemName, tabTitle, titleParts } from './tab-title';

const titles = new Map([
  ['notes/meeting', 'Meeting notes'],
  ['notes/new-page', 'notes/new-page'],
]);

describe('openItemName', () => {
  test('uses the title of a page', () => {
    expect(
      openItemName({ kind: 'doc', target: 'notes/meeting', docName: 'notes/meeting' }, titles),
    ).toBe('Meeting notes');
  });

  test.each(['notes/new-page', 'notes/unlisted'])(
    'falls back to the file name of %s, without its folder',
    (docName) => {
      expect(openItemName({ kind: 'doc', target: docName, docName }, titles)).toBe(
        docName.slice('notes/'.length),
      );
    },
  );

  test('names folders and files by their last part, and the root folder not at all', () => {
    expect(openItemName({ kind: 'folder', target: 'a/b', folderPath: 'a/b' }, titles)).toBe('b');
    expect(openItemName({ kind: 'folder', target: '', folderPath: '' }, titles)).toBeNull();
    expect(
      openItemName(
        { kind: 'asset', target: 'a/plan.pdf', assetPath: 'a/plan.pdf', mediaKind: null },
        titles,
      ),
    ).toBe('plan.pdf');
    expect(openItemName(null, titles)).toBeNull();
  });
});

describe('titleParts', () => {
  test('puts the page before the wiki', () => {
    expect(titleParts('Meeting notes', 'team-wiki')).toEqual(['Meeting notes', 'team-wiki']);
  });

  test('names the product when the page or the wiki is unknown', () => {
    expect(titleParts(null, 'team-wiki')).toEqual(['team-wiki', 'GitQuire']);
    expect(titleParts('Meeting notes', null)).toEqual(['Meeting notes', 'GitQuire']);
    expect(titleParts(null, null)).toEqual(['GitQuire']);
  });
});

describe('tabTitle', () => {
  test('starts with the unread count, when there is one', () => {
    const parts = ['Meeting notes', 'team-wiki'];
    expect(tabTitle(parts, 0)).toBe('Meeting notes · team-wiki');
    expect(tabTitle(parts, 2)).toBe('(2) Meeting notes · team-wiki');
    expect(tabTitle(parts, 120)).toBe('(99+) Meeting notes · team-wiki');
  });
});
