import type { Root } from 'mdast';
import { describe, expect, test } from 'vitest';
import { mdastToHtml } from '../markdown/mdast-to-html.ts';

type Inline = Record<string, unknown>;

function text(value: string): Inline {
  return { type: 'text', value };
}

function link(target: string): Inline {
  return {
    type: 'wikiLink',
    value: target,
    data: { target, anchor: null, alias: null },
    children: [],
  };
}

function paragraph(...children: Inline[]) {
  return { type: 'paragraph', children };
}

function root(...children: unknown[]): Root {
  return { type: 'root', children } as unknown as Root;
}

describe('mdastToHtml with relationFields', () => {
  test('marks a line field the way the editor decorates it', () => {
    const html = mdastToHtml(root(paragraph(text('transcript:: '), link('Transcript'))), {
      relationFields: true,
    });
    expect(html).toContain(
      '<span class="gq-relation-name" data-gq-relation="transcript">transcript</span>',
    );
    expect(html).toContain('<span class="gq-relation-syntax">:: </span>');
    expect(html).toContain('class="wiki-link"');
  });

  test('leaves the text as written when the option is off', () => {
    const html = mdastToHtml(root(paragraph(text('transcript:: '), link('Transcript'))));
    expect(html).not.toContain('gq-relation');
    expect(html).toContain('transcript:: ');
  });

  test('marks a bracket field inside a sentence', () => {
    const html = mdastToHtml(
      root(paragraph(text('See [blocked by:: '), link('Task A'), text('] first.'))),
      { relationFields: true },
    );
    expect(html).toContain('See <span class="gq-relation-syntax">[</span>');
    expect(html).toContain('data-gq-relation="blocked by"');
    expect(html).toContain('<span class="gq-relation-syntax">]</span> first.');
  });

  test('marks a bold name inside a list item', () => {
    const html = mdastToHtml(
      root({
        type: 'list',
        ordered: false,
        spread: false,
        children: [
          {
            type: 'listItem',
            spread: false,
            children: [
              paragraph(
                { type: 'strong', children: [text('Supersedes')] },
                text(':: '),
                link('Old'),
              ),
            ],
          },
        ],
      }),
      { relationFields: true },
    );
    expect(html).toContain(
      '<strong><span class="gq-relation-name" data-gq-relation="supersedes">' +
        'Supersedes</span></strong>',
    );
  });

  test('leaves fields without a wiki link alone', () => {
    const html = mdastToHtml(root(paragraph(text('status:: done'))), { relationFields: true });
    expect(html).not.toContain('gq-relation');
    expect(html).toContain('status:: done');
  });

  test('ignores a field written inside inline code', () => {
    const html = mdastToHtml(
      root(paragraph({ type: 'inlineCode', value: 'a::' }, text(' '), link('B'))),
      { relationFields: true },
    );
    expect(html).not.toContain('gq-relation');
  });

  test('marks each field of a multi-line paragraph', () => {
    const html = mdastToHtml(
      root(
        paragraph(text('transcript:: '), link('T'), { type: 'break' }, text('owner:: '), link('O')),
      ),
      { relationFields: true },
    );
    expect(html).toContain('data-gq-relation="transcript"');
    expect(html).toContain('data-gq-relation="owner"');
  });
});
