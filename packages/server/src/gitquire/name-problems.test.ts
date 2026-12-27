import { describe, expect, test } from 'vitest';
import { nameProblemsIn } from './name-problems.ts';

describe('nameProblemsIn', () => {
  test('lists names that Windows or wiki links cannot hold, folders once', () => {
    expect(
      nameProblemsIn(
        ['Q1: Plan?.md', 'aux.md', 'Fine Name.md', 'C#/a.md', 'C#/b.md', 'README.md'],
        'natural',
      ),
    ).toEqual([
      { path: 'C#', folder: true, savedAs: 'C' },
      { path: 'Q1: Plan?.md', folder: false, savedAs: 'Q1 - Plan.md' },
      { path: 'aux.md', folder: false, savedAs: 'aux page.md' },
    ]);
  });

  test('lists each pair of look-alikes once, in the same folder only', () => {
    expect(
      nameProblemsIn(
        [
          'Meeting Notes.md',
          'meeting-notes.md',
          'Plan.md',
          'plan.mdx',
          'notes/Plan.md',
          'Ideas/a.md',
          'ideas/b.md',
          'ideas.md',
        ],
        'slug',
      ),
    ).toEqual([
      { path: 'ideas', folder: true, alike: 'Ideas' },
      { path: 'meeting-notes.md', folder: false, alike: 'Meeting Notes.md' },
      { path: 'plan.mdx', folder: false, alike: 'Plan.md' },
    ]);
  });

  test('a page beside a folder of the same name is fine', () => {
    expect(nameProblemsIn(['Plan.md', 'Plan/a.md'], 'natural')).toEqual([]);
  });

  test('the style "off" checks nothing', () => {
    expect(nameProblemsIn(['a?.md', 'A.md', 'a.md'], 'off')).toEqual([]);
  });

  test('stays quick with 5,000 pages', () => {
    const pages = Array.from({ length: 5000 }, (_, n) => `Page ${n}.md`);
    const start = performance.now();
    expect(nameProblemsIn(pages, 'natural')).toEqual([]);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
