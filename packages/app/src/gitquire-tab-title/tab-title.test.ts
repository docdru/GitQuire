import { describe, expect, test } from 'vitest';
import { openItemName, tabTitle } from './tab-title';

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

describe('tabTitle', () => {
  test('puts the page before the wiki', () => {
    expect(tabTitle({ item: 'Meeting notes', wiki: 'team-wiki', unread: 0 })).toBe(
      'Meeting notes · team-wiki',
    );
  });

  test('names the product when the page or the wiki is unknown', () => {
    expect(tabTitle({ item: null, wiki: 'team-wiki', unread: 0 })).toBe('team-wiki · GitQuire');
    expect(tabTitle({ item: 'Meeting notes', wiki: null, unread: 0 })).toBe(
      'Meeting notes · GitQuire',
    );
    expect(tabTitle({ item: null, wiki: null, unread: 0 })).toBe('GitQuire');
  });

  test('starts with the unread count', () => {
    expect(tabTitle({ item: 'Meeting notes', wiki: 'team-wiki', unread: 2 })).toBe(
      '(2) Meeting notes · team-wiki',
    );
    expect(tabTitle({ item: null, wiki: 'team-wiki', unread: 120 })).toBe(
      '(99+) team-wiki · GitQuire',
    );
  });
});
