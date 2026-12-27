import { toWikiLinkSlug } from '../utils/slug.ts';

export const NAMING_RULES = ['natural', 'slug', 'off'] as const;
export type NamingRule = (typeof NAMING_RULES)[number];
export const DEFAULT_NAMING_RULE: NamingRule = 'natural';

const EXTENSION_RE = /^\.[a-z0-9]{1,8}$/;

export function parseNamingRule(value: string | undefined): NamingRule {
  const wanted = value?.trim().toLowerCase();
  return NAMING_RULES.find((rule) => rule === wanted) ?? DEFAULT_NAMING_RULE;
}

const NATURAL_EXTENSION_RE = /\.[A-Za-z0-9]{1,8}$/;
const PAGE_EXTENSION_RE = /^\.mdx?$/i;
const UNSEEN_RE = /[\p{Cc}\u200b\u2028-\u202e\u2060\u2066-\u2069\ufeff]/gu;
const DROPPED_RE = /[?*"<>#^]/g;
const DASHED_RE = /[:|\\]/g;
const RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?=\s*(?:\.|$))/iu;
const MAX_NAME_BYTES = 200;
const NAMELESS = 'Untitled';

function clipToBytes(text: string, max: number): string {
  const encoder = new TextEncoder();
  let kept = '';
  let bytes = 0;
  for (const character of text) {
    bytes += encoder.encode(character).length;
    if (bytes > max) break;
    kept += character;
  }
  return kept;
}

function trimEnds(text: string): string {
  return text.replace(/^[\s.]+|[\s.]+$/g, '');
}

function naturalStem(text: string, maxBytes: number): string {
  const cleaned = text
    .normalize('NFC')
    .replace(/\s/gu, ' ')
    .replace(UNSEEN_RE, '')
    .replace(/:\s*$/, '')
    .replace(/ *: +/g, ' - ')
    .replace(DASHED_RE, '-')
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(DROPPED_RE, '')
    .replace(/ {2,}/g, ' ');
  const named = trimEnds(cleaned).replace(RESERVED_NAME_RE, '$1 page');
  return trimEnds(clipToBytes(named, maxBytes)) || NAMELESS;
}

export function naturalSegment(segment: string, hasExtension: boolean): string {
  if (segment.startsWith('.') || segment.startsWith('_')) return segment;
  const found = hasExtension ? (NATURAL_EXTENSION_RE.exec(segment.trim())?.[0] ?? '') : '';
  const extension = PAGE_EXTENSION_RE.test(found) ? found.toLowerCase() : found;
  const trimmed = segment.trim();
  const stem = found === '' ? trimmed : trimmed.slice(0, -found.length);
  return `${naturalStem(stem, MAX_NAME_BYTES - extension.length)}${extension}`;
}

export function nameSegment(segment: string, hasExtension: boolean, rule: NamingRule): string {
  if (rule === 'off') return segment;
  return rule === 'natural'
    ? naturalSegment(segment, hasExtension)
    : slugifySegment(segment, hasExtension);
}

export function namesClash(name: string, existing: string, hasExtension: boolean): boolean {
  const fold = (value: string) => value.normalize('NFC').toLowerCase();
  if (fold(name) === fold(existing)) return true;
  return (
    existing === slugifySegment(name, hasExtension) ||
    name === slugifySegment(existing, hasExtension)
  );
}

function isExemptSegment(segment: string): boolean {
  return segment.startsWith('.') || segment.startsWith('_');
}

function slugOrKeep(text: string): string {
  const slug = toWikiLinkSlug(text);
  return slug === '' ? text : slug;
}

export function slugifySegment(segment: string, hasExtension: boolean): string {
  if (isExemptSegment(segment)) return segment;
  if (!hasExtension) return slugOrKeep(segment);
  const dot = segment.lastIndexOf('.');
  const extension = dot > 0 ? segment.slice(dot).toLowerCase() : '';
  if (!EXTENSION_RE.test(extension)) return slugOrKeep(segment);
  const stem = segment.slice(0, dot);
  return `${slugOrKeep(stem)}${extension}`;
}

export interface NamingOptions {
  rule: NamingRule;
  lastIsFile: boolean;
  keepFolder?: (folderPath: string) => boolean;
  keepLeaf?: boolean;
}

export function applyNamingRule(path: string, options: NamingOptions): string {
  if (options.rule === 'off') return path;
  const trailingSlash = path.endsWith('/');
  const segments = path.split('/').filter((segment) => segment !== '');
  const named: string[] = [];
  let original = '';
  segments.forEach((segment, index) => {
    original = original === '' ? segment : `${original}/${segment}`;
    const isLast = index === segments.length - 1;
    if (!isLast && options.keepFolder?.(original) === true) {
      named.push(segment);
      return;
    }
    if (isLast && options.keepLeaf === true) {
      named.push(segment);
      return;
    }
    named.push(nameSegment(segment, isLast && options.lastIsFile, options.rule));
  });
  const joined = named.join('/');
  return trailingSlash ? `${joined}/` : joined;
}

export function readableTitle(path: string): string {
  const segments = path.split('/').filter((segment) => segment !== '');
  const leaf = segments.at(-1) ?? '';
  const dot = leaf.lastIndexOf('.');
  const hasExtension = dot > 0 && EXTENSION_RE.test(leaf.slice(dot).toLowerCase());
  return (hasExtension ? leaf.slice(0, dot) : leaf).trim();
}

export function retitleNewPage(
  content: string,
  previousName: string,
  title: string,
  name: string,
): string {
  if (title === '') return content;
  const body = content.trim();
  if (body === '') return title === name ? content : `# ${title}\n`;
  const onlyHeading = /^#[ \t]+([^\r\n]+)$/.exec(body)?.[1];
  if (onlyHeading === undefined || !namesClash(onlyHeading, previousName, false)) return content;
  return `# ${title}\n`;
}

export function titleSeed(requestedPath: string, namedPath: string): string {
  if (requestedPath === namedPath) return '';
  const title = readableTitle(requestedPath);
  if (title === '' || title === readableTitle(namedPath)) return '';
  return `# ${title}\n`;
}
