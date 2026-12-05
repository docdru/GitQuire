import { MarkdownManager, sharedExtensions } from '@gitquire/core';
import { getSchema } from '@tiptap/core';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { describe, expect, test } from 'vitest';
import { nearestListKind } from './list-kind';

const markdown = new MarkdownManager({ extensions: sharedExtensions });
const schema = getSchema(sharedExtensions);

function kindAt(md: string, text: string) {
  const doc = schema.nodeFromJSON(markdown.parse(md));
  let at = -1;
  doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text === text) at = pos + 1;
  });
  return nearestListKind(EditorState.create({ doc, selection: TextSelection.create(doc, at) }));
}

describe('nearestListKind', () => {
  test('a numbered list inside a bulleted list is only numbered', () => {
    expect(kindAt('- outer\n  1. inner\n', 'inner')).toBe('ordered');
    expect(kindAt('- outer\n  1. inner\n', 'outer')).toBe('bullet');
  });

  test('a task item inside a numbered list is only a task', () => {
    expect(kindAt('1. outer\n   - [ ] task\n', 'task')).toBe('task');
  });

  test('is null outside a list', () => {
    expect(kindAt('Plain\n', 'Plain')).toBeNull();
  });
});
