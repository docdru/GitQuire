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

function toggleWithTitle(title: string): string {
  const doc = md.parse('<details>\n<summary>X</summary>\n\nBody\n\n</details>\n') as JsonNode;
  const toggle = doc.content?.[0];
  if (toggle?.attrs) toggle.attrs.props = { ...(toggle.attrs.props as object), title };
  return md.serialize(markDirty(doc) as never);
}

function kinds(node: JsonNode): unknown {
  const name = node.attrs?.componentName ?? (node as { type?: string }).type;
  const children = (node.content ?? []).map(kinds).filter((child) => child !== 'text');
  return children.length > 0 ? { [String(name)]: children } : name;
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

  test('a callout node with a dropped type keeps its marker on save', () => {
    const doc = md.parse('> [!WARNING]\n> Some text\n') as JsonNode;
    const callout = doc.content?.[0];
    if (callout?.attrs) callout.attrs.props = { ...(callout.attrs.props as object), type: 'quote' };
    expect(md.serialize(markDirty(doc) as never)).toContain('> [!QUOTE]');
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

  test.each([
    'Q&A',
    'a < b > c',
    'say "hi" & \'yo\'',
    '&amp;',
    'Use `npm` here',
    'a **b** and ~~c~~',
    'see https://example.com',
    'go to [[Page]]',
    'ends with \\',
    'a \\* b',
    'a {b} c',
  ])('a toggle titled %s keeps its title through save and reload', (title) => {
    const written = toggleWithTitle(title);
    const read = first(written);
    expect(read.attrs?.componentName).toBe('HtmlDetailsToggle');
    expect(read.attrs?.props).toMatchObject({ title });
    expect(rewrite(written)).toBe(written);
  });

  test.each([
    '<summary><b>Setup</b></summary>',
    '<summary><code>npm i</code> first</summary>',
    '<summary><h3><a href="#x">Linked</a></h3></summary>',
  ])('a summary with HTML tags is written back as it was: %s', (summary) => {
    const input = `<details>\n${summary}\n\nBody\n\n</details>\n`;
    expect(first(input).attrs?.props).toMatchObject({ summaryHtml: summary.slice(9, -10) });
    expect(rewrite(input)).toBe(input);
  });

  test('a new title replaces a summary that held HTML tags', () => {
    const doc = md.parse(
      '<details>\n<summary><b>Setup</b></summary>\n\nBody\n\n</details>\n',
    ) as JsonNode;
    const toggle = doc.content?.[0];
    if (toggle?.attrs) toggle.attrs.props = { ...(toggle.attrs.props as object), title: 'Install' };
    expect(md.serialize(markDirty(doc) as never)).toContain('<summary>Install</summary>');
  });

  test.each([
    '<details>\n<summary>T</summary>\nBody with **bold**\n\n</details>\n',
    '<details><summary>T</summary>\nBody text\n\n</details>\n',
    '<details>\n<summary>Outer</summary>\n\n<details><summary>In</summary>\nText\n\n</details>\n\nAfter\n\n</details>\n',
  ])('text on the <summary> lines is never dropped: %j', (input) => {
    expect(rewrite(input)).toBe(input);
  });

  test('a </details> in inline code in the body does not end the toggle', () => {
    const input =
      '<details>\n<summary>HTML</summary>\n\nUse `</details>` to close it.\n\n</details>\n';
    expect(first(input).attrs?.componentName).toBe('HtmlDetailsToggle');
    expect(rewrite(input)).toBe(input);
  });

  test.each([
    '<div align="center">\n\nCentered\n\n</div>\n\nAfter\n',
    'Before\n\n\n<div align="center">\n\nCentered\n\n</div>\n\n\nAfter\n',
  ])('blank lines around an align block are kept', (input) => {
    expect(rewrite(input)).toBe(input);
  });

  test('a toggle inside a toggle stays nested', () => {
    const input =
      '<details>\n<summary>Outer</summary>\n\n<details>\n<summary>Inner</summary>\n\nIn\n\n</details>\n\nTail\n\n</details>\n';
    expect(kinds(first(input))).toEqual({
      HtmlDetailsToggle: [{ HtmlDetailsToggle: ['paragraph'] }, 'paragraph'],
    });
    expect(rewrite(input)).toBe(input);
  });

  test('a toggle under list item text is written with a blank line before it', () => {
    const doc = md.parse('- item text\n- next\n') as JsonNode;
    const toggle = first('<details>\n<summary>T</summary>\n\nBody\n\n</details>\n');
    doc.content?.[0]?.content?.[0]?.content?.push(toggle);
    const written = md.serialize(markDirty(doc) as never);
    expect(written).toContain('- item text\n\n  <details>\n');
    expect(kinds(first(written))).toEqual({
      list: [
        { listItem: ['paragraph', { HtmlDetailsToggle: ['paragraph'] }] },
        { listItem: ['paragraph'] },
      ],
    });
    expect(rewrite(written)).toBe(written);
  });

  test('a callout inside a callout keeps both markers', () => {
    const input = '> [!NOTE]\n>\n> Outer\n>\n> > [!TIP]\n> >\n> > Inner\n';
    expect(kinds(first(input))).toEqual({
      GFMCallout: ['paragraph', { GFMCallout: ['paragraph'] }],
    });
    expect(rewrite(input)).toBe(input);
  });

  test('a callout inside a toggle inside a callout keeps its marker and title', () => {
    const input =
      '> [!NOTE]\n>\n> <details>\n> <summary>T</summary>\n>\n> > [!TIP] Hey\n> >\n> > In\n>\n> </details>\n';
    const inner = first(input).content?.[0]?.content?.[0];
    expect(inner?.attrs?.componentName).toBe('GFMCallout');
    expect(inner?.attrs?.props).toMatchObject({ type: 'tip', title: 'Hey' });
    expect(rewrite(input)).toBe(input);
  });

  test('a callout read back has no empty first paragraph', () => {
    for (const input of ['> [!NOTE]\n> Body\n', '> [!NOTE]\n>\n> Body\n']) {
      expect(kinds(first(input))).toEqual({ GFMCallout: ['paragraph'] });
      expect(first(rewrite(input)).content?.[0]?.content?.[0]).toMatchObject({ text: 'Body' });
    }
  });

  test.each(['Use </details> to close.', '<details>', '</details>', '<details open>', '<summary>'])(
    'a toggle whose body text is %s stays one toggle',
    (text) => {
      const doc = md.parse('<details>\n<summary>T</summary>\n\nX\n\n</details>\n') as JsonNode;
      const paragraph = doc.content?.[0]?.content?.[0];
      if (paragraph) paragraph.content = [{ type: 'text', text } as JsonNode];
      const written = md.serialize(markDirty(doc) as never);
      const reloaded = first(written);
      expect(kinds(reloaded)).toEqual({ HtmlDetailsToggle: ['paragraph'] });
      expect(
        reloaded.content?.[0]?.content?.map((n) => (n as { text?: string }).text).join(''),
      ).toBe(text);
      expect(rewrite(written)).toBe(written);
    },
  );

  test('a callout inside a plain quote stays inside the quote', () => {
    const input = '> > [!TIP]\n> >\n> > Inner\n';
    expect(kinds((md.parse(input) as JsonNode).content?.[0] ?? {})).toEqual({
      blockquote: [{ GFMCallout: ['paragraph'] }],
    });
    expect(rewrite(input)).toBe(input);
  });

  test('attributes GitQuire does not know stay on an edited <details>', () => {
    const input =
      '<details class="c" open data-x=\'y\'>\n<summary>T</summary>\n\nBody\n\n</details>\n';
    expect(toggleWithTitleFrom(input, 'New')).toBe(
      '<details open class="c" data-x=\'y\'>\n<summary>New</summary>\n\nBody\n\n</details>\n',
    );
  });

  test('a callout title is written on one line without spaces at the ends', () => {
    const doc = md.parse('> [!NOTE] Old\n>\n> Body\n') as JsonNode;
    const callout = doc.content?.[0];
    if (callout?.attrs) {
      callout.attrs.props = { ...(callout.attrs.props as object), title: '  Two\nlines  ' };
    }
    expect(md.serialize(markDirty(doc) as never)).toBe('> [!NOTE] Two lines\n>\n> Body\n');
  });
});

function toggleWithTitleFrom(markdown: string, title: string): string {
  const doc = md.parse(markdown) as JsonNode;
  const toggle = doc.content?.[0];
  if (toggle?.attrs) toggle.attrs.props = { ...(toggle.attrs.props as object), title };
  return md.serialize(markDirty(doc) as never);
}
