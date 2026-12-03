import type { Element, ElementContent, Properties, Root, Text } from 'hast';
import { visit } from 'unist-util-visit';
import { inlineRelationFields } from './typed-links.ts';

const LINK_PLACEHOLDER = '[[@]]';
const ATOM_PLACEHOLDER = '￼';

const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
const FIELD_BLOCKS = new Set(['p', 'li', 'td', 'th', 'dt', 'dd', ...HEADINGS]);
const BLOCK_TAGS = new Set([
  ...FIELD_BLOCKS,
  'ul',
  'ol',
  'dl',
  'div',
  'blockquote',
  'pre',
  'table',
  'thead',
  'tbody',
  'tr',
  'hr',
  'figure',
  'details',
  'section',
]);
const LINK_CLASSES = new Set(['wiki-link', 'wiki-embed']);

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

interface Wrap {
  from: number;
  to: number;
  properties: Properties;
}

function classesOf(element: Element): string[] {
  const value = element.properties?.className;
  if (Array.isArray(value)) return value.map(String);
  return value === undefined || value === null ? [] : String(value).split(/\s+/);
}

function isWikiLink(element: Element): boolean {
  return element.tagName === 'a' && classesOf(element).some((name) => LINK_CLASSES.has(name));
}

function flatten(block: Element) {
  let text = '';
  const segments: TextSegment[] = [];
  const walk = (children: readonly ElementContent[]) => {
    for (const child of children) {
      if (child.type === 'text') {
        segments.push({ node: child, start: text.length, end: text.length + child.value.length });
        text += child.value;
      } else if (child.type !== 'element') {
        if (child.type !== 'comment') text += ATOM_PLACEHOLDER;
      } else if (BLOCK_TAGS.has(child.tagName)) {
        text += '\n';
      } else if (child.tagName === 'br') {
        text += '\n';
      } else if (isWikiLink(child)) {
        text += LINK_PLACEHOLDER;
      } else if (child.tagName === 'code') {
        text += ATOM_PLACEHOLDER;
      } else {
        walk(child.children);
      }
    }
  };
  walk(block.children);
  return { text, segments };
}

function fieldWraps(text: string): Wrap[] {
  const hidden: Properties = { className: ['gq-relation-syntax'] };
  const wraps: Wrap[] = [];
  let lineStart = 0;
  for (const line of text.split('\n')) {
    for (const field of inlineRelationFields(line)) {
      if (!field.value.includes(LINK_PLACEHOLDER)) continue;
      const at = (offset: number) => lineStart + offset;
      wraps.push({
        from: at(field.nameStart),
        to: at(field.nameEnd),
        properties: { className: ['gq-relation-name'], dataGqRelation: field.relation },
      });
      if (field.nameEnd < field.valueStart) {
        wraps.push({ from: at(field.nameEnd), to: at(field.valueStart), properties: hidden });
      }
      if (field.form === 'bracket') {
        wraps.push({ from: at(field.start), to: at(field.nameStart), properties: hidden });
        wraps.push({ from: at(field.end - 1), to: at(field.end), properties: hidden });
      }
    }
    lineStart += line.length + 1;
  }
  return wraps;
}

function splitText(segment: TextSegment, wraps: readonly Wrap[]): ElementContent[] {
  const pieces: ElementContent[] = [];
  const value = segment.node.value;
  let cursor = 0;
  const sorted = [...wraps].sort((a, b) => a.from - b.from);
  for (const wrap of sorted) {
    const from = Math.max(wrap.from - segment.start, 0);
    const to = Math.min(wrap.to - segment.start, value.length);
    if (to <= from) continue;
    if (from > cursor) pieces.push({ type: 'text', value: value.slice(cursor, from) });
    pieces.push({
      type: 'element',
      tagName: 'span',
      properties: { ...wrap.properties },
      children: [{ type: 'text', value: value.slice(from, to) }],
    });
    cursor = to;
  }
  if (cursor < value.length) pieces.push({ type: 'text', value: value.slice(cursor) });
  return pieces;
}

function replaceTextNodes(root: Element, replacements: Map<Text, ElementContent[]>) {
  const rebuild = (parent: Element) => {
    parent.children = parent.children.flatMap((child) => {
      if (child.type === 'text') return replacements.get(child) ?? [child];
      if (child.type === 'element') rebuild(child);
      return [child];
    });
  };
  rebuild(root);
}

function markBlock(block: Element) {
  const { text, segments } = flatten(block);
  if (!text.includes('::')) return;
  const wraps = fieldWraps(text);
  if (wraps.length === 0) return;
  const replacements = new Map<Text, ElementContent[]>();
  for (const segment of segments) {
    const overlapping = wraps.filter((wrap) => wrap.from < segment.end && wrap.to > segment.start);
    if (overlapping.length > 0) replacements.set(segment.node, splitText(segment, overlapping));
  }
  replaceTextNodes(block, replacements);
}

export function markRelationFields(tree: Root): void {
  visit(tree, 'element', (node: Element) => {
    if (FIELD_BLOCKS.has(node.tagName)) markBlock(node);
  });
}
