import { MarkdownManager, sharedExtensions } from '@gitquire/core';
import { getSchema } from '@tiptap/core';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { describe, expect, test } from 'vitest';
import { canTurnInto, turnIntoTr, type WrapKind } from './turn-into';

const markdown = new MarkdownManager({ extensions: sharedExtensions });
const schema = getSchema(sharedExtensions);

function stateFor(md: string, from: number, to = from): EditorState {
  const doc = schema.nodeFromJSON(markdown.parse(md));
  return EditorState.create({ doc, selection: TextSelection.create(doc, from, to) });
}

function apply(md: string, kind: WrapKind, from: number, to = from): string {
  const state = stateFor(md, from, to);
  const tr = turnIntoTr(state, kind);
  if (!tr) throw new Error('no transaction');
  return markdown.serialize(state.apply(tr).doc.toJSON());
}

type JsonNode = {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: JsonNode[];
  text?: string;
};

function reparsed(md: string): JsonNode[] {
  return (markdown.parse(md) as JsonNode).content ?? [];
}

function textOf(node: JsonNode): string {
  return node.text ?? (node.content ?? []).map(textOf).join('');
}

describe('turnIntoTr', () => {
  test('a paragraph becomes the title of a toggle written as <details>', () => {
    const out = apply('Intro\n\nShipping plan\n\nAfter\n', 'toggle', 10);
    expect(out).toContain('<summary>Shipping plan</summary>');
    const blocks = reparsed(out);
    expect(blocks.map((b) => b.attrs?.componentName ?? b.type)).toEqual([
      'paragraph',
      'HtmlDetailsToggle',
      'paragraph',
    ]);
    expect(blocks[1].attrs?.props).toMatchObject({ title: 'Shipping plan' });
  });

  test('a heading becomes a toggle heading of the same level', () => {
    const out = apply('### Risks\n', 'toggleHeading', 3);
    expect(out).toContain('<summary><h3>Risks</h3></summary>');
    expect(reparsed(out)[0].attrs?.props).toMatchObject({ title: 'Risks', heading: '3' });
  });

  test('several blocks are wrapped in a toggle body', () => {
    const [toggle] = reparsed(apply('One\n\nTwo\n', 'toggle', 1, 9));
    expect(toggle.attrs?.componentName).toBe('HtmlDetailsToggle');
    expect((toggle.content ?? []).map(textOf)).toEqual(['One', 'Two']);
  });

  test('a line with a link or formatting stays in the toggle body', () => {
    const out = apply('See [[Plan]] and **this**\n', 'toggle', 3);
    const [toggle] = reparsed(out);
    expect(toggle.attrs?.componentName).toBe('HtmlDetailsToggle');
    expect(toggle.attrs?.props).not.toHaveProperty('title');
    expect(out).toContain('See [[Plan]] and **this**');
  });

  test('Toggle heading on several blocks gives a plain toggle, not an empty heading', () => {
    const out = apply('One\n\nTwo\n', 'toggleHeading', 1, 9);
    expect(out).not.toContain('<h');
    expect(out).toContain('One');
    expect(out).toContain('Two');
  });

  test('a code block stays a code block in the toggle body', () => {
    const out = apply('```js\nconst a = 1;\nconst b = 2;\n```\n', 'toggle', 3);
    expect(reparsed(out)[0].attrs?.props).not.toHaveProperty('title');
    expect(out).toContain('```js\nconst a = 1;\nconst b = 2;\n```');
  });

  test('a title with & < > survives a reload', () => {
    const out = apply('Q&A: 1 < 2 > 0\n', 'toggle', 3);
    expect(reparsed(out)[0].attrs?.props).toMatchObject({ title: 'Q&A: 1 < 2 > 0' });
  });

  test('a paragraph is wrapped in a note callout', () => {
    const out = apply('Careful here\n', 'callout', 2);
    expect(out.startsWith('> [!NOTE]\n')).toBe(true);
    const [callout] = reparsed(out);
    expect(callout.attrs?.componentName).toBe('GFMCallout');
    expect((callout.content ?? []).map(textOf)).toEqual(['Careful here']);
  });

  test.each([
    ['#### Deep\n', 3, '<summary><h3>Deep</h3></summary>'],
    ['# Top\n', 2, '<summary><h1>Top</h1></summary>'],
    ['Plain line\n', 2, '<summary><h2>Plain line</h2></summary>'],
  ])('Toggle heading on %j writes %s', (input, at, summary) => {
    expect(apply(input, 'toggleHeading', at)).toContain(summary);
  });

  test('a second paragraph in a list item becomes a toggle inside that item', () => {
    const md = '- First\n\n  Second\n';
    const out = apply(md, 'toggle', 13);
    const list = reparsed(out)[0];
    expect(list.type).toBe('list');
    const toggle = list.content?.[0]?.content?.[1];
    expect(toggle?.attrs?.componentName).toBe('HtmlDetailsToggle');
    expect(toggle?.attrs?.props).toMatchObject({ title: 'Second' });
  });
});

describe('canTurnInto', () => {
  test('is true for a paragraph and for several top-level blocks', () => {
    expect(canTurnInto(stateFor('One\n\nTwo\n', 2))).toBe(true);
    expect(canTurnInto(stateFor('One\n\nTwo\n', 1, 9))).toBe(true);
  });

  test('is false on the first line of a list item, which must stay a paragraph', () => {
    const state = stateFor('- First\n- Second\n', 4);
    expect(canTurnInto(state)).toBe(false);
    expect(turnIntoTr(state, 'toggle')).toBeNull();
  });
});
