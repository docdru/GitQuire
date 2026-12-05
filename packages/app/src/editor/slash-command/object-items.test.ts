import { describe, expect, test } from 'vitest';
import { addDays, isoDate, nextMonday } from './date-picker-event';
import { getObjectItems, VIEW_STARTERS } from './object-items';

function item(name: string) {
  const found = getObjectItems().find((i) => i.name === name);
  if (!found) throw new Error(`missing ${name}`);
  return found;
}

describe('GitQuire object slash items', () => {
  test('table of contents, views, action item, mention and dates are offered', () => {
    expect(getObjectItems().map((i) => i.name)).toEqual([
      'tableOfContents',
      'actionItem',
      'mention',
      'date',
      'today',
      'view-table',
      'view-board',
      'view-timeline',
      'view-actions',
    ]);
  });

  test.each(['table', 'board', 'timeline', 'actions'] as const)(
    'the %s view item inserts a gitquire-view fence with a starter',
    (kind) => {
      const inserted: unknown[] = [];
      const ctx = {
        chain: () => ({
          insertContent: (node: unknown) => ({
            run: () => {
              inserted.push(node);
            },
          }),
        }),
        afterCommit: () => undefined,
      };
      item(`view-${kind}`).command(ctx as never);
      expect(inserted).toEqual([
        {
          type: 'codeBlock',
          attrs: { language: 'gitquire-view' },
          content: [{ type: 'text', text: VIEW_STARTERS[kind] }],
        },
      ]);
      expect(VIEW_STARTERS[kind]).toMatch(new RegExp(`^view: ${kind}`));
    },
  );
});

describe('date helpers', () => {
  test('isoDate uses the local calendar day', () => {
    expect(isoDate(new Date(2026, 0, 5))).toBe('2026-01-05');
  });

  test('addDays crosses month ends', () => {
    expect(isoDate(addDays(new Date(2026, 0, 31), 1))).toBe('2026-02-01');
  });

  test('nextMonday is always in the future', () => {
    expect(isoDate(nextMonday(new Date(2026, 11, 4)))).toBe('2026-12-07');
    expect(isoDate(nextMonday(new Date(2026, 11, 7)))).toBe('2026-12-14');
  });
});
