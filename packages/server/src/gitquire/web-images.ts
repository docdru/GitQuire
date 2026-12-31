import {
  decodeEntityRefs,
  encodeHrefPath,
  restoreEntityRefs,
  stripFrontmatter,
} from '@gitquire/core';
import type { Nodes as MdastNodes } from 'mdast';
import { sanitizeFilename } from '../filename-sanitize.ts';
import { mdManager } from '../md-manager.ts';

interface WebImage {
  url: string;
  start: number;
  end: number;
  inlineTitle?: string;
}

interface Span {
  start: number;
  end: number;
}

interface JsxAttribute {
  type: string;
  name?: string;
  value?: unknown;
  position?: { start: { offset?: number }; end: { offset?: number } };
}

const IMAGE_ELEMENTS = new Set(['img', 'Image']);
const MARKDOWN_IMAGE_ELEMENT = 'CommonMarkImage';
const MAX_FILE_STEM_LENGTH = 80;

export function webImageAddress(raw: string): string | undefined {
  const text = decodeEntityRefs(restoreEntityRefs(raw)).trim();
  if (!/^(?:https?:)?\/\//i.test(text)) return undefined;
  try {
    return new URL(text.startsWith('//') ? `https:${text}` : text).href;
  } catch {
    return undefined;
  }
}

function labelEnd(source: string, open: number, end: number): number | undefined {
  let depth = 0;
  for (let i = open; i < end; i++) {
    const char = source[i];
    if (char === '\\') i++;
    else if (char === '[') depth++;
    else if (char === ']' && --depth === 0) return i;
  }
  return undefined;
}

function destinationSpan(source: string, from: number, end: number): Span | undefined {
  let start = from;
  while (start < end && /\s/.test(source[start] ?? '')) start++;
  if (source[start] === '<') {
    const close = source.indexOf('>', start);
    return close === -1 || close >= end ? undefined : { start, end: close + 1 };
  }
  let depth = 0;
  let i = start;
  for (; i < end; i++) {
    const char = source[i] ?? '';
    if (char === '\\') i++;
    else if (/\s/.test(char)) break;
    else if (char === '(') depth++;
    else if (char === ')' && --depth < 0) break;
  }
  return i > start ? { start, end: Math.min(i, end) } : undefined;
}

function nodeSpan(node: { position?: MdastNodes['position'] }): Span | undefined {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  return start === undefined || end === undefined ? undefined : { start, end };
}

function imageDestination(source: string, node: MdastNodes): Span | undefined {
  const span = nodeSpan(node);
  if (!span || !source.startsWith('![', span.start)) return undefined;
  const close = labelEnd(source, span.start + 1, span.end);
  if (close === undefined || source[close + 1] !== '(') return undefined;
  return destinationSpan(source, close + 2, span.end);
}

function referenceSpan(source: string, node: MdastNodes): Span | undefined {
  const span = nodeSpan(node);
  if (!span || !source.startsWith('![', span.start)) return undefined;
  const close = labelEnd(source, span.start + 1, span.end);
  return close === undefined ? undefined : { start: close + 1, end: span.end };
}

function definitionDestination(source: string, node: MdastNodes): Span | undefined {
  const span = nodeSpan(node);
  if (!span) return undefined;
  const close = labelEnd(source, span.start, span.end);
  if (close === undefined || source[close + 1] !== ':') return undefined;
  return destinationSpan(source, close + 2, span.end);
}

function attributeValueSpan(source: string, attribute: JsxAttribute): Span | undefined {
  const start = attribute.position?.start.offset;
  const end = attribute.position?.end.offset;
  if (start === undefined || end === undefined) return undefined;
  const match = /^[^=]*=\s*(["'])([\s\S]*)\1$/.exec(source.slice(start, end));
  if (!match) return undefined;
  return { start: end - 1 - (match[2] ?? '').length, end: end - 1 };
}

export function webImagesIn(markdown: string): WebImage[] {
  if (!/(?:https?:)?\/\//i.test(markdown)) return [];
  const { body } = stripFrontmatter(markdown);
  const offset = markdown.length - body.length;
  if (!markdown.endsWith(body)) return [];

  const found = new Map<number, WebImage>();
  const definitions: Array<{ identifier: string; node: MdastNodes; url: string }> = [];
  const imageReferences: Array<{ identifier: string; node: MdastNodes }> = [];
  const linkedIdentifiers = new Set<string>();
  const add = (raw: string, span: Span | undefined, inlineTitle?: string): void => {
    const url = webImageAddress(raw);
    if (url === undefined || span === undefined) return;
    found.set(span.start, {
      url,
      start: offset + span.start,
      end: offset + span.end,
      ...(inlineTitle === undefined ? {} : { inlineTitle }),
    });
  };
  const visit = (node: MdastNodes): void => {
    if (node.type === 'image') add(node.url, imageDestination(body, node));
    else if (node.type === 'imageReference') {
      imageReferences.push({ identifier: node.identifier, node });
    } else if (node.type === 'linkReference') linkedIdentifiers.add(node.identifier);
    else if (node.type === 'definition') {
      definitions.push({ identifier: node.identifier, node, url: node.url });
    } else if ('name' in node && 'attributes' in node && Array.isArray(node.attributes)) {
      const attributes = node.attributes as JsxAttribute[];
      const src = attributes.find(({ name }) => name === 'src');
      if (src && typeof src.value === 'string') {
        if (node.name === MARKDOWN_IMAGE_ELEMENT) add(src.value, imageDestination(body, node));
        else if (IMAGE_ELEMENTS.has(node.name ?? '')) add(src.value, attributeValueSpan(body, src));
      }
    }
    if ('children' in node) for (const child of node.children) visit(child);
  };
  visit(mdManager.parseToMdast(body));
  for (const { identifier, node: image } of imageReferences) {
    const definition = definitions.find((candidate) => candidate.identifier === identifier);
    if (!definition) continue;
    const destination = definitionDestination(body, definition.node);
    if (linkedIdentifiers.has(identifier)) {
      const title = body.slice(destination?.end, nodeSpan(definition.node)?.end).trim();
      add(definition.url, destination && referenceSpan(body, image), title);
    } else add(definition.url, destination);
  }
  return [...found.values()].sort((a, b) => a.start - b.start);
}

export function rewriteWebImages(
  markdown: string,
  paths: ReadonlyMap<string, string>,
): { markdown: string; rewrites: number } {
  let rewritten = '';
  let cursor = 0;
  let rewrites = 0;
  for (const image of webImagesIn(markdown)) {
    const path = paths.get(image.url);
    if (path === undefined) continue;
    const address = `/${encodeHrefPath(path)}`;
    const { inlineTitle } = image;
    const replacement =
      inlineTitle === undefined
        ? address
        : `(${[address, inlineTitle].filter((part) => part !== '').join(' ')})`;
    rewritten += markdown.slice(cursor, image.start) + replacement;
    cursor = image.end;
    rewrites++;
  }
  return { markdown: rewritten + markdown.slice(cursor), rewrites };
}

export function webImageFileName(url: string, extension: string): string {
  let name = new URL(url).pathname.split('/').at(-1) ?? '';
  try {
    name = decodeURIComponent(name);
  } catch {}
  const stem = sanitizeFilename(name.replace(/\.[a-z0-9]{2,5}$/i, ''));
  const short = [...stem].slice(0, MAX_FILE_STEM_LENGTH).join('').trim();
  return `${short === '' || short === 'upload' ? 'image' : short}.${extension}`;
}
