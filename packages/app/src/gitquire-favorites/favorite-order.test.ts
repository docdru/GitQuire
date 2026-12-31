import { describe, expect, test } from 'vitest';
import type { Favorite } from '@/lib/gitquire/favorites';
import { favoriteName, parentFolder, sortedByName, withVisibleOrder } from './favorite-order';

const page = (path: string): Favorite => ({ kind: 'page', path });

describe('favorite order', () => {
  test('names a favorite by its last part and its parent folder', () => {
    expect(favoriteName(page('team/hr/Handbook'))).toBe('Handbook');
    expect(parentFolder(page('team/hr/Handbook'))).toBe('team/hr');
    expect(parentFolder(page('Welcome'))).toBe('');
  });

  test('keeps favorites that are not shown in their place', () => {
    const all = [page('a'), page('gone'), page('b'), page('c')];
    const order = [page('c'), page('a'), page('b')];
    expect(withVisibleOrder(all, ({ path }) => path !== 'gone', order)).toEqual([
      page('c'),
      page('gone'),
      page('a'),
      page('b'),
    ]);
  });

  test('sorts by name, not by folder, with numbers in order', () => {
    const sorted = sortedByName([page('a/Week 10'), page('z/apple'), page('b/Week 9')]);
    expect(sorted.map(favoriteName)).toEqual(['apple', 'Week 9', 'Week 10']);
  });
});
