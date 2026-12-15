import { MarkdownManager, sharedExtensions } from '@gitquire/core';
import { getSchema } from '@tiptap/core';
import { Node as PMNode } from '@tiptap/pm/model';
import { describe, expect, test } from 'vitest';
import { doneTaskDecorations } from './done-task-parts';

const md = new MarkdownManager({ extensions: sharedExtensions });
const schema = getSchema(sharedExtensions);

function decorated(markdown: string): [string, string][] {
  const doc = PMNode.fromJSON(schema, md.parse(markdown));
  return doneTaskDecorations(doc)
    .find()
    .map((decoration) => [
      (decoration as unknown as { type: { attrs: { class: string } } }).type.attrs.class,
      doc.textBetween(decoration.from, decoration.to),
    ]);
}

describe('doneTaskDecorations', () => {
  test('splits a done item at the arrow and leaves the mention unstruck', () => {
    expect(decorated('- [x] @drueffer Call gardener --> Gardener comes\n')).toEqual([
      ['gq-task-done-text', ' Call gardener'],
      ['gq-task-resolution-arrow', ' -->'],
      ['gq-task-resolution', ' Gardener comes'],
    ]);
  });

  test('leaves open items alone', () => {
    expect(decorated('- [ ] Call gardener → Gardener comes\n')).toEqual([]);
  });

  test('strikes the done item but not an open item nested under it', () => {
    expect(decorated('- [x] Parent\n  - [ ] Child\n')).toEqual([['gq-task-done-text', 'Parent']]);
  });

  test('keeps link text inside the resolution', () => {
    expect(decorated('- [x] Fix it → see [[Garden]]\n').map(([kind]) => kind)).toEqual([
      'gq-task-done-text',
      'gq-task-resolution-arrow',
      'gq-task-resolution',
    ]);
  });
});
