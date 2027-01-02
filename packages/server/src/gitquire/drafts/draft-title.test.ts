import { describe, expect, it } from 'vitest';
import { titleFromChanges } from './draft-title.ts';
import { type ChangedPage, cleanTitle } from './model.ts';

function pages(change: ChangedPage['change'], ...paths: string[]): ChangedPage[] {
  return paths.map((path) => ({ path, change }));
}

describe('a draft title from its changes', () => {
  it.each([
    [pages('modified', 'Plan.md'), 'Edit Plan'],
    [pages('added', 'a/Plan.md', 'b/Budget.mdx'), 'Add Plan and Budget'],
    [[...pages('deleted', 'old/Plan.md'), ...pages('added', 'new/Plan.md')], 'Change Plan'],
    [pages('deleted', 'Log/1.md', 'Log/2.md', 'Log/3.md'), 'Delete 3 pages in Log'],
    [pages('added', 'Log/a/1.md', 'Log/a/2.md', 'Log/b/3.md'), 'Add 3 pages in Log'],
    [pages('added', '1.md', 'Log/2.md', 'Log/3.md'), 'Add 3 pages'],
    [[...pages('modified', '1.md', '2.md'), ...pages('added', 'x.png')], 'Change 3 files'],
  ])('%j becomes %s', (changed, title) => {
    expect(titleFromChanges(changed)).toBe(title);
  });

  it('has nothing to say about a draft without changes', () => {
    expect(titleFromChanges([])).toBeUndefined();
  });

  it('stays within the length a draft name may have', () => {
    const title = titleFromChanges(
      pages('modified', `${'a'.repeat(200)}.md`, `${'b'.repeat(200)}.md`),
    );
    expect(cleanTitle(title)).toBe(title);
  });
});
