import type { JSONContent } from '@tiptap/core';
import { describe, expect, test } from 'vitest';
import { sharedExtensions } from '../extensions/shared.ts';
import { MarkdownManager } from '../markdown/index.ts';

const md = new MarkdownManager({ extensions: sharedExtensions });

function firstComponent(doc: JSONContent): JSONContent | undefined {
  return doc.content?.find((node) => node.type === 'jsxComponent');
}

describe('<Accordion> written before Toggle replaced it', () => {
  const source = '<Accordion title="Setup" name="faq">\n\nSteps\n\n</Accordion>\n';

  test('is a known component that renders as a Toggle', () => {
    const node = firstComponent(md.parse(source));
    expect(node?.attrs?.componentName).toBe('Accordion');
  });

  test('round-trips byte for byte when untouched', () => {
    expect(md.serialize(md.parse(source))).toBe(
      '<Accordion title="Setup" name="faq">\n\nSteps\n\n</Accordion>\n',
    );
  });

  test('keeps the Accordion tag when a prop changes', () => {
    const doc = md.parse(source);
    const node = firstComponent(doc);
    if (!node?.attrs) throw new Error('no component');
    node.attrs = {
      ...node.attrs,
      props: { ...node.attrs.props, title: 'Install' },
      sourceDirty: true,
    };
    expect(md.serialize(doc)).toBe(
      '<Accordion title="Install" name="faq">\n\nSteps\n\n</Accordion>\n',
    );
  });
});
