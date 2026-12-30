import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { bindFrontmatterDoc } from './bind-frontmatter-doc.ts';

test('a property edit merges into a block that starts below an empty line', () => {
  const doc = new Y.Doc();
  const source = doc.getText('source');
  source.insert(0, '\n---\naliases: []\n---\nText\n');
  const binding = bindFrontmatterDoc({ document: doc, on: () => {}, off: () => {} } as never);

  expect(binding.patch({ type: 'book' })).toMatchObject({ ok: true });

  expect(source.toString()).toBe('---\naliases: []\ntype: book\n---\nText\n');
  binding.dispose();
});
