import type { JSONContent } from '@tiptap/core';
import { describe, expect, test } from 'vitest';
import { sharedExtensions } from '../extensions/shared.ts';
import { MarkdownManager } from '../markdown/index.ts';
import {
  isWikiPdfUrl,
  PDF_EMBED_COMPONENT,
  pageFromFragment,
  parsePdfEmbedTitle,
  pdfEmbedMarkdown,
  pdfEmbedTitle,
  pdfFileName,
} from './pdf-embed.ts';

const md = new MarkdownManager({ extensions: sharedExtensions });

function embeds(doc: JSONContent): JSONContent[] {
  const found: JSONContent[] = [];
  const walk = (node: JSONContent) => {
    if (node.type === 'jsxComponent' && node.attrs?.componentName === PDF_EMBED_COMPONENT) {
      found.push(node);
    }
    for (const child of node.content ?? []) walk(child);
  };
  walk(doc);
  return found;
}

function withMode(doc: JSONContent, mode: 'show' | 'thumbnail'): JSONContent {
  const map = (node: JSONContent): JSONContent => {
    if (node.type === 'jsxComponent' && node.attrs?.componentName === PDF_EMBED_COMPONENT) {
      return {
        ...node,
        attrs: { ...node.attrs, props: { ...node.attrs.props, mode }, sourceDirty: true },
      };
    }
    return node.content ? { ...node, content: node.content.map(map) } : node;
  };
  return map(doc);
}

describe('embed rules', () => {
  test('titles', () => {
    expect(parsePdfEmbedTitle('pdf')).toEqual({ mode: 'thumbnail', word: 'pdf' });
    expect(parsePdfEmbedTitle('PDF show')).toEqual({ mode: 'show', word: 'PDF' });
    expect(parsePdfEmbedTitle('pdf  show ')).toEqual({ mode: 'show', word: 'pdf' });
    expect(parsePdfEmbedTitle('a pdf')).toBeNull();
    expect(parsePdfEmbedTitle('pdf hide')).toBeNull();
    expect(parsePdfEmbedTitle(null)).toBeNull();
    expect(pdfEmbedTitle('show', 'PDF')).toBe('PDF show');
    expect(pdfEmbedTitle('thumbnail', 'PDF')).toBe('PDF');
    expect(pdfEmbedTitle('thumbnail', 'other')).toBe('pdf');
  });

  test('only files in the wiki', () => {
    expect(isWikiPdfUrl('notes.assets/r.pdf')).toBe(true);
    expect(isWikiPdfUrl('./r.PDF#page=2')).toBe(true);
    expect(isWikiPdfUrl('/docs/r.pdf')).toBe(true);
    expect(isWikiPdfUrl('https://example.org/r.pdf')).toBe(false);
    expect(isWikiPdfUrl('//example.org/r.pdf')).toBe(false);
    expect(isWikiPdfUrl('mailto:r.pdf')).toBe(false);
    expect(isWikiPdfUrl('r.pdf.png')).toBe(false);
    expect(isWikiPdfUrl('.pdf')).toBe(false);
  });

  test('pages and names', () => {
    expect(pageFromFragment('page=3')).toBe(3);
    expect(pageFromFragment('zoom=2&page=12')).toBe(12);
    expect(pageFromFragment('page=0')).toBeNull();
    expect(pdfFileName('a/my%20report.pdf#page=2')).toBe('my report.pdf');
    expect(pdfEmbedMarkdown('a/b.pdf')).toBe('[b.pdf](a/b.pdf "pdf")');
    expect(pdfEmbedMarkdown('a/my report.pdf', { mode: 'show' })).toBe(
      '[my report.pdf](<a/my report.pdf> "pdf show")',
    );
  });
});

describe('PDF embed in Markdown', () => {
  test('a link alone in its paragraph with the title is an embed', () => {
    const doc = md.parse('[Report](notes.assets/r.pdf "pdf")\n');
    expect(embeds(doc)).toHaveLength(1);
    expect(embeds(doc)[0]?.attrs?.props).toMatchObject({
      src: 'notes.assets/r.pdf',
      label: 'Report',
      mode: 'thumbnail',
    });
  });

  test.each([
    ['inside running text', 'See [Report](r.pdf "pdf") for details.\n'],
    ['without the title', '[Report](r.pdf)\n'],
    ['with another title', '[Report](r.pdf "the report")\n'],
    ['to another site', '[Report](https://example.org/r.pdf "pdf")\n'],
    ['not a PDF', '[Report](r.docx "pdf")\n'],
  ])('a link %s stays a link', (_label, source) => {
    const doc = md.parse(source);
    expect(embeds(doc)).toHaveLength(0);
    expect(md.serialize(doc)).toBe(source);
  });

  test('a link with formatting in its text stays a link', () => {
    expect(embeds(md.parse('[**Report**](r.pdf "pdf")\n'))).toHaveLength(0);
  });

  test.each([
    [
      '[report.pdf](notes.assets/report.pdf "pdf")\n',
      '[report.pdf](notes.assets/report.pdf "pdf")\n',
    ],
    [
      '[Quarterly report](notes.assets/report.pdf#page=3 "pdf show")\n',
      '[Quarterly report](notes.assets/report.pdf#page=3 "pdf show")\n',
    ],
    [
      "[report.pdf](notes.assets/report.pdf 'pdf')\n",
      "[report.pdf](notes.assets/report.pdf 'pdf')\n",
    ],
    [
      '[report.pdf](notes.assets/report.pdf (PDF))\n',
      '[report.pdf](notes.assets/report.pdf (PDF))\n',
    ],
    [
      '[my report.pdf](<notes.assets/my report.pdf> "pdf")\n',
      '[my report.pdf](<notes.assets/my report.pdf> "pdf")\n',
    ],
    ['[report\\_v2.pdf](./report_v2.pdf "pdf")\n', '[report\\_v2.pdf](./report_v2.pdf "pdf")\n'],
    ['[a &amp; b](a%20b.pdf   "pdf"  )\n', '[a &amp; b](a%20b.pdf   "pdf"  )\n'],
  ])('round-trips byte for byte: %s', (source, expected) => {
    expect(md.serialize(md.parse(source))).toBe(expected);
  });

  test('the toggle changes only the title, the rest of the page byte for byte (F4)', () => {
    const page = [
      '# Notes',
      '',
      'Some *text* before.',
      '',
      "[Quarterly report](<notes.assets/q 3.pdf#page=2> 'PDF')",
      '',
      '- a list',
      '- after',
      '',
    ].join('\n');
    const shown = md.serialize(withMode(md.parse(page), 'show'));
    expect(shown).toBe(page.replace("'PDF')", "'PDF show')"));
    const back = md.serialize(withMode(md.parse(shown), 'thumbnail'));
    expect(back).toBe(page);
  });

  test('the toggle keeps escapes and spacing inside the link as written', () => {
    const source = '[report\\_v2.pdf](./report_v2.pdf  "pdf")\n';
    expect(md.serialize(withMode(md.parse(source), 'show'))).toBe(
      '[report\\_v2.pdf](./report_v2.pdf  "pdf show")\n',
    );
  });

  test('a link wrapped over two lines at the top level keeps its bytes', () => {
    const source = '[Report](r.pdf\n"pdf")\n';
    const shown = md.serialize(withMode(md.parse(source), 'show'));
    expect(shown).toBe('[Report](r.pdf\n"pdf show")\n');
    expect(md.serialize(withMode(md.parse(shown), 'thumbnail'))).toBe(source);
  });

  test.each([
    ['a quote', '> [Report](r.pdf\n> "pdf")\n'],
    ['a list', '- [Report](r.pdf\n  "pdf")\n'],
    ['a list in a quote', '> - [Report](r.pdf\n>   "pdf")\n'],
  ])(
    'a link wrapped over two lines in %s stays one embed through saves and toggles',
    (_, source) => {
      let page = source;
      for (let round = 0; round < 3; round++) {
        page = md.serialize(md.parse(page));
        expect(embeds(md.parse(page))).toHaveLength(1);
      }
      const stable = page;
      expect(md.serialize(md.parse(stable))).toBe(stable);
      const shown = md.serialize(withMode(md.parse(stable), 'show'));
      expect(embeds(md.parse(shown))[0]?.attrs?.props?.mode).toBe('show');
      const back = md.serialize(withMode(md.parse(shown), 'thumbnail'));
      expect(back).toBe(stable);
      expect(back).not.toContain('> >');
    },
  );

  test('a changed address or label writes the link anew', () => {
    const doc = md.parse('[report\\_v2.pdf](./report_v2.pdf "pdf")\n');
    const changed = JSON.parse(
      JSON.stringify(doc).replace('"src":"./report_v2.pdf"', '"src":"./moved/report_v2.pdf"'),
    ) as JSONContent;
    expect(md.serialize(withMode(changed, 'thumbnail'))).toBe(
      '[report_v2.pdf](./moved/report_v2.pdf "pdf")\n',
    );
  });

  test('a new embed from the editor is written as a link with the pdf title', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'jsxComponent',
          attrs: {
            componentName: PDF_EMBED_COMPONENT,
            kind: 'element',
            attributes: [],
            sourceRaw: '',
            sourceDirty: true,
            props: { src: './notes.assets/report.pdf', label: '', mode: 'thumbnail' },
          },
        },
      ],
    };
    expect(md.serialize(doc)).toBe('[report.pdf](./notes.assets/report.pdf "pdf")\n');
  });
});
