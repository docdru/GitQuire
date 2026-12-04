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

  test('the marker is written back as <!-- toc -->', () => {
    const md = '<!-- toc -->\n\n## A\n';
    expect(markdown.serialize(markdown.parse(md))).toBe(md);
  });
});
