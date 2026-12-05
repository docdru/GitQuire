import { MarkdownManager, sharedExtensions } from '@gitquire/core';
import { getSchema } from '@tiptap/core';
import { describe, expect, test } from 'vitest';
import { collectHeadings, isTocMarker, tocDecorations } from './table-of-contents';

const markdown = new MarkdownManager({ extensions: sharedExtensions });
const schema = getSchema(sharedExtensions);

function docFor(md: string) {
  return schema.nodeFromJSON(markdown.parse(md));
}

describe('table of contents', () => {
  test('<!-- toc --> is the marker, another hidden note is not', () => {
    const doc = docFor('<!-- toc -->\n\n<!-- a note -->\n\n%%toc%%\n');
    const markers: boolean[] = [];
    doc.forEach((node) => {
      markers.push(isTocMarker(node));
    });
    expect(markers).toEqual([true, false, false]);
  });

  test('collects the page headings in order with their levels', () => {
    const doc = docFor('# Title\n\n<!-- toc -->\n\n## Goals\n\nText\n\n### Detail\n\n## Risks\n');
    expect(collectHeadings(doc).map((h) => [h.level, h.text])).toEqual([
      [1, 'Title'],
      [2, 'Goals'],
      [3, 'Detail'],
      [2, 'Risks'],
    ]);
  });

  test('lists toggle headings with their level, and headings inside toggles', () => {
    const doc = docFor(
      '<!-- toc -->\n\n<details>\n<summary><h2>Setup</h2></summary>\n\n### Inside\n\n</details>\n\n<details>\n<summary>Plain</summary>\n\nBody\n\n</details>\n',
    );
    expect(collectHeadings(doc).map((h) => [h.level, h.text])).toEqual([
      [2, 'Setup'],
      [3, 'Inside'],
    ]);
  });

  test('the list is not rebuilt when only the positions of the headings change', () => {
    const key = (md: string) =>
      (tocDecorations(docFor(md)).find()[1] as unknown as { spec: { key: string } }).spec.key;
    expect(key('<!-- toc -->\n\n## A\n')).toBe(key('<!-- toc -->\n\nIntro text\n\n## A\n'));
  });

  test('decorates only pages that have the marker', () => {
    expect(tocDecorations(docFor('## A\n')).find()).toHaveLength(0);
    expect(tocDecorations(docFor('<!-- toc -->\n\n## A\n')).find()).toHaveLength(2);
  });

  test('a marker inserted from the menu is written as <!-- toc -->', () => {
    const json = {
      type: 'doc',
      content: [
        {
          type: 'commentBlock',
          attrs: { sourceForm: 'html', sourceLayout: 'inline' },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'toc' }] }],
        },
      ],
    };
    expect(markdown.serialize(json)).toBe('<!-- toc -->\n');
  });

  test('<!-- toc --> is read as an inline html hidden note holding toc', () => {
    const first = markdown.parse('<!-- toc -->\n\n## A\n').content?.[0];
    expect(first?.type).toBe('commentBlock');
    expect(first?.attrs).toMatchObject({ sourceForm: 'html' });
    expect(first?.content?.[0]?.content?.[0]?.text).toBe('toc');
  });
});
