import { describe, expect, test } from 'vitest';
import {
  buildMentionItems,
  type MentionItem,
  matchMentionPages,
  picksOnKey,
} from './mention-items';

const pages = [
  { docName: 'projects/roadmap', title: 'Roadmap 2027' },
  { docName: 'meeting-notes/2026-12-01', title: 'Weekly sync' },
  { docName: 'team/onboarding', title: 'New hire onboarding' },
  { docName: 'here', title: 'Current page' },
];

describe('matchMentionPages', () => {
  test('lists no pages before anything is typed', () => {
    expect(matchMentionPages(pages, '', null)).toEqual([]);
  });

  test('ranks title starts first, then word starts, then substrings', () => {
    expect(matchMentionPages(pages, 'road', null).map((p) => p.docName)).toEqual([
      'projects/roadmap',
    ]);
    expect(matchMentionPages(pages, 'on', null).map((p) => p.docName)).toEqual(['team/onboarding']);
    expect(matchMentionPages(pages, 'sync', null).map((p) => p.docName)).toEqual([
      'meeting-notes/2026-12-01',
    ]);
  });

  test('leaves out the page being edited', () => {
    expect(matchMentionPages(pages, 'cur', 'here')).toEqual([]);
  });
});

describe('buildMentionItems', () => {
  test('puts people before pages', () => {
    const items = buildMentionItems([{ login: 'alice' }], [pages[0]]);
    expect(items.map((i) => i.kind)).toEqual(['person', 'page']);
  });
});

describe('picksOnKey', () => {
  const page = { kind: 'page', page: pages[0] } as const;
  const person: MentionItem = { kind: 'person', person: { login: 'alice', name: 'Alice' } };

  test('Enter picks a person straight away', () => {
    expect(picksOnKey('Enter', person, false)).toBe(true);
  });

  test('Enter picks a page only after the selection was moved', () => {
    expect(picksOnKey('Enter', page, false)).toBe(false);
    expect(picksOnKey('Enter', page, true)).toBe(true);
  });

  test('Tab picks the highlighted entry, so it never indents while the menu is open', () => {
    expect(picksOnKey('Tab', page, false)).toBe(true);
    expect(picksOnKey('Tab', person, false)).toBe(true);
  });

  test('other keys pick nothing', () => {
    expect(picksOnKey('Escape', person, true)).toBe(false);
  });
});
