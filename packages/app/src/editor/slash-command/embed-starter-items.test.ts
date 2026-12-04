import { describe, expect, test } from 'vitest';
import { getEmbedStarterItems } from './embed-starter-items';
import type { SlashCommandContext } from './items';

interface InsertedNode {
  type: string;
  attrs: { language: string; meta: string };
  content: Array<{ type: string; text: string }>;
}

function makeContext(): { ctx: SlashCommandContext; getInserted: () => InsertedNode | undefined } {
  let inserted: InsertedNode | undefined;
  const chain = {
    insertContent: (node: InsertedNode) => {
      inserted = node;
      return chain;
    },
    run: () => true,
  };
  return {
    ctx: { chain: () => chain } as unknown as SlashCommandContext,
    getInserted: () => inserted,
  };
}

describe('getEmbedStarterItems', () => {
  test('exposes only the blank-HTML entry; the demo starters stay out of the menu', () => {
    const items = getEmbedStarterItems();
    expect(items.map((i) => i.name)).toEqual(['embed-starter-html']);
    for (const item of items) {
      expect(item.category).toBe('advanced');
      expect(typeof item.command).toBe('function');
      expect(item.preview).toBeDefined();
      expect(typeof item.preview?.render).toBe('function');
    }
  });

  test('the generic blank-HTML entry comes FIRST so /embed lands on it ahead of templates', () => {
    expect(getEmbedStarterItems()[0]?.name).toBe('embed-starter-html');
  });

  test('every command inserts a code block that opens in HTML preview mode', () => {
    for (const item of getEmbedStarterItems()) {
      const { ctx, getInserted } = makeContext();
      item.command(ctx);
      const node = getInserted();
      expect(node?.type).toBe('codeBlock');
      expect(node?.attrs).toEqual({ language: 'html', meta: 'preview' });
      expect(node?.content[0]?.type).toBe('text');
      expect(node?.content[0]?.text).toContain('var(--');
    }
  });

  test('blank-HTML inserts a seeded Hello-world body so the preview shows something on first paint', () => {
    const blank = getEmbedStarterItems().find((i) => i.name === 'embed-starter-html');
    expect(blank).toBeDefined();
    const { ctx, getInserted } = makeContext();
    blank?.command(ctx);
    const text = getInserted()?.content[0]?.text ?? '';
    expect(text).toContain('Hello, world!');
    expect(text.toLowerCase()).toContain('edit this html');
  });

  test('blank-HTML exposes the full set of search aliases', () => {
    const blank = getEmbedStarterItems().find((i) => i.name === 'embed-starter-html');
    expect(blank?.aliases).toEqual([
      'html',
      'embed',
      'preview',
      'iframe',
      'sandbox',
      'web',
      'snippet',
    ]);
  });
});
