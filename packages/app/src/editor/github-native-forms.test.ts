import { MarkdownManager, sharedExtensions } from '@gitquire/core';
import { describe, expect, test } from 'vitest';

const md = new MarkdownManager({ extensions: sharedExtensions });

type JsonNode = { attrs?: Record<string, unknown>; content?: JsonNode[] };

function markDirty(node: JsonNode): JsonNode {
  if (node.attrs && 'sourceDirty' in node.attrs) node.attrs.sourceDirty = true;
  for (const child of node.content ?? []) markDirty(child);
  return node;
}

function first(markdown: string): JsonNode {
  return (md.parse(markdown) as JsonNode).content?.[0] ?? {};
}

function rewrite(markdown: string): string {
  return md.serialize(markDirty(md.parse(markdown) as JsonNode) as never);
}

describe('GitHub-native block forms', () => {
  test('a <details> summary heading is read as a toggle heading and written back', () => {
    const input = '<details open>\n<summary><h2>Hi</h2></summary>\n\nBody\n\n</details>\n';
    const node = first(input);
    expect(node.attrs?.componentName).toBe('HtmlDetailsToggle');
    expect(node.attrs?.props).toMatchObject({ title: 'Hi', heading: '2', defaultOpen: true });
    expect(rewrite(input)).toBe(input);
  });

  test('a plain <details> keeps a plain summary', () => {
    const input = '<details>\n<summary>Hi</summary>\n\nBody\n\n</details>\n';
    expect(first(input).attrs?.props).toMatchObject({ title: 'Hi' });
    expect(rewrite(input)).toBe(input);
  });

  test.each(['QUOTE', 'TODO', 'CITE'])('> [!%s] is a plain quote', (type) => {
    const input = `> [!${type}]\n> Some text\n`;
    expect((first(input) as { type?: string }).type).toBe('blockquote');
    expect(rewrite(input)).toBe(input);
  });

  test('> [!WARNING] stays a callout', () => {
    const node = first('> [!WARNING]\n> Some text\n');
    expect(node.attrs?.componentName).toBe('GFMCallout');
    expect(node.attrs?.props).toMatchObject({ type: 'warning' });
  });

  test('$$ block math stays $$', () => {
    const input = '$$\nx^2\n$$\n';
    expect(first(input).attrs?.componentName).toBe('DollarMath');
    expect(rewrite(input)).toBe(input);
  });
});
