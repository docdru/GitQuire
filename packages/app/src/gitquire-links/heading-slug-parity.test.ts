import { MarkdownManager, sharedExtensions, stripFrontmatter } from '@gitquire/core';
import { markdownHeadings } from '@gitquire/core/utils/heading-renames';
import { getSchema } from '@tiptap/core';
import { describe, expect, test } from 'vitest';
import { headingsOf } from './heading-rename';

const markdown = new MarkdownManager({ extensions: sharedExtensions });
const schema = getSchema(sharedExtensions);

const sample = [
  '---',
  'title: Sample',
  '---',
  '',
  '# Intro',
  '',
  '## See [[Page]] and [[Other|alias]]',
  '',
  '## A [link](http://example.com) here',
  '',
  '## **Bold** _it_ `code` ~~gone~~',
  '',
  '## Escaped \\* star',
  '',
  '## Image ![alt](a.png) after',
  '',
  '## Closed ##',
  '',
  '#',
  '',
  'Setext one',
  '==========',
  '',
  'Setext',
  'two lines',
  '---------',
  '',
  '## Notes',
  '',
  '## Notes',
  '',
  '```md',
  '# Fenced',
  '```',
  '',
  '## Comment <!-- note --> kept',
  '',
  '## Tag #topic inside',
  '',
  '> ## Quoted',
  '',
  '- ## In a list',
  '',
  '## Math $x^2$ after',
  '',
  '## Footnote[^1] after',
  '',
  '[^1]: The note.',
  '',
  '## Ünïcödé 日本語 Straße',
  '',
  '###### Six',
  '',
  '## Notes',
  '',
].join('\n');

describe('heading slugs', () => {
  test('core reads the same headings and slugs as the editor', () => {
    const doc = schema.nodeFromJSON(markdown.parseWithFallback(stripFrontmatter(sample).body));
    const editor = headingsOf(doc).map(({ slug, text }) => ({ slug, text }));
    const core = markdownHeadings(sample).map(({ slug, text }) => ({ slug, text }));
    expect(core).toEqual(editor);
    expect(core.map((heading) => heading.slug)).toContain('notes-2');
  });
});
