import { stripFrontmatter, unwrapFrontmatterFences } from '../extensions/frontmatter.ts';
import { parseFrontmatterYaml } from '../frontmatter/yaml-codec.ts';
import { toWikiLinkSlug } from '../utils/slug.ts';
import {
  type NamingRule,
  namesClash,
  naturalSegment,
  retitleNewPage,
  slugifySegment,
} from './naming.ts';

const FIXED_NAME_RE = /^(?:readme|index|agents|claude|log)$/i;
const PAGE_EXTENSION_RE = /\.mdx?$/i;
const FOLDER_PAGE_RE = /^(?:readme|index|skill)$/i;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

export function keepsFixedName(name: string): boolean {
  return FIXED_NAME_RE.test(name) || name.startsWith('.') || name.startsWith('_');
}

export function fileNameForTitle(title: string, rule: NamingRule): string | undefined {
  if (rule === 'off') return undefined;
  const wanted = title.replace(/\//g, '-').replace(/\s+/g, ' ').trim();
  if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(wanted) || keepsFixedName(wanted)) {
    return undefined;
  }
  const file = `${wanted}.md`;
  const named = rule === 'natural' ? naturalSegment(file, true) : slugifySegment(file, true);
  return named.slice(0, -'.md'.length);
}

export function titleForTypedName(typed: string, rule: NamingRule): string {
  const name = typed.trim();
  if (rule !== 'slug' || name !== toWikiLinkSlug(name)) return name;
  const words = name.replace(/-+/g, ' ').trim();
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

const TITLE_LINE_RE = /^title[ \t]*:(.*)$/i;

function unquoted(value: string): string {
  const trimmed = value.trim();
  const quote = trimmed[0];
  const quoted = trimmed.length > 1 && (quote === '"' || quote === "'") && trimmed.endsWith(quote);
  return quoted ? trimmed.slice(1, -1).trim() : trimmed;
}

function titleLineIn(yaml: string): string {
  for (const line of yaml.split(/\r?\n/)) {
    const found = TITLE_LINE_RE.exec(line);
    if (found) return unquoted(found[1] ?? '');
  }
  return '';
}

function parsedMap(yaml: string): Record<string, unknown> | null {
  try {
    return parseFrontmatterYaml(yaml).map;
  } catch {
    return null;
  }
}

function titleKeyIn(map: Record<string, unknown>): string | undefined {
  const keys = Object.keys(map).filter((key) => key.toLowerCase() === 'title');
  return keys.includes('title') ? 'title' : keys[0];
}

function titleIn(yaml: string): string {
  const map = parsedMap(yaml);
  if (map === null) return titleLineIn(yaml);
  const raw = map[titleKeyIn(map) ?? ''];
  return typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
}

export function titlePropertyKey(content: string): string | undefined {
  const { frontmatter } = stripFrontmatter(content);
  if (frontmatter === '' || titleProperty(content) === undefined) return undefined;
  const map = parsedMap(unwrapFrontmatterFences(frontmatter));
  return map === null ? undefined : titleKeyIn(map);
}

export function titleProperty(content: string): string | undefined {
  const { frontmatter } = stripFrontmatter(content);
  if (frontmatter === '') return undefined;
  const title = titleIn(unwrapFrontmatterFences(frontmatter));
  return title === '' ? undefined : title;
}

export interface TitleLine {
  line: number;
  text: string;
}

function withoutClosingMarks(text: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === '#') end -= 1;
  if (end === 0) return '';
  const before = text[end - 1];
  return end < text.length && (before === ' ' || before === '\t') ? text.slice(0, end) : text;
}

function headingText(line: string): string | undefined {
  if (!line.startsWith('# ') && !line.startsWith('#\t')) return undefined;
  return withoutClosingMarks(line.slice(1).trim())
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*`]/g, '')
    .trim();
}

function* topHeadings(body: string): Generator<string> {
  let fence: string | undefined;
  for (const raw of body.split('\n')) {
    const text = raw.replace(/\r$/, '');
    const marker = FENCE_RE.exec(text)?.[1];
    if (marker !== undefined) {
      if (fence === undefined) fence = marker;
      else if (marker.startsWith(fence)) fence = undefined;
      continue;
    }
    if (fence !== undefined) continue;
    const heading = headingText(text);
    if (heading !== undefined) yield heading;
  }
}

export function leadingHeading(body: string): TitleLine | undefined {
  let inComment = false;
  for (const [line, raw] of body.split('\n').entries()) {
    const text = raw.replace(/\r$/, '');
    if (inComment) {
      inComment = !text.includes('-->');
      continue;
    }
    if (text.trim() === '') continue;
    if (text.trimStart().startsWith('<!--')) {
      inComment = !text.includes('-->');
      continue;
    }
    const heading = headingText(text);
    return heading === undefined ? undefined : { line, text: heading };
  }
  return undefined;
}

function pageNameOf(docName: string): { folder: string; name: string } {
  const slash = docName.lastIndexOf('/');
  const leaf = docName.slice(slash + 1);
  const parent = docName.slice(0, Math.max(slash, 0));
  return {
    folder: parent.slice(parent.lastIndexOf('/') + 1),
    name: leaf.replace(PAGE_EXTENSION_RE, ''),
  };
}

export function sameName(title: string, name: string): boolean {
  const natural = fileNameForTitle(title, 'natural');
  if (natural !== undefined && namesClash(natural, name, false)) return true;
  const slug = toWikiLinkSlug(title);
  return slug !== '' && slug === toWikiLinkSlug(name);
}

export function namingHeading(
  content: string,
  docName: string,
  rule: NamingRule,
): TitleLine | undefined {
  const { name } = pageNameOf(docName);
  if (rule === 'off' || keepsFixedName(name)) return undefined;
  const found = leadingHeading(stripFrontmatter(content).body);
  if (found === undefined || found.text === '') return undefined;
  if (rule === 'natural') return sameName(found.text, name) ? found : undefined;
  return titleProperty(content) === undefined ? found : undefined;
}

interface HeadingName {
  title: string;
  differs: boolean;
}

export function headingNameOf(
  content: string,
  docName: string,
  rule: NamingRule,
): HeadingName | undefined {
  if (rule !== 'natural') {
    const title = namingHeading(content, docName, rule)?.text;
    return title === undefined ? undefined : { title, differs: false };
  }
  const { name } = pageNameOf(docName);
  const title = leadingHeading(stripFrontmatter(content).body)?.text ?? '';
  if (title === '' || keepsFixedName(name)) return undefined;
  return { title, differs: !sameName(title, name) };
}

type TitleSource = 'property' | 'heading' | 'name';

interface PageTitle {
  title: string;
  source: TitleSource;
}

export function pageTitle(content: string, docName: string, rule: NamingRule): PageTitle {
  const property = titleProperty(content);
  if (property !== undefined) return { title: property, source: 'property' };
  const { folder, name } = pageNameOf(docName);
  const heading = leadingHeading(stripFrontmatter(content).body)?.text ?? '';
  const standsForFolder = FOLDER_PAGE_RE.test(name);
  if (standsForFolder || keepsFixedName(name)) {
    if (heading !== '') return { title: heading, source: 'heading' };
    return { title: standsForFolder && folder !== '' ? folder : name, source: 'name' };
  }
  if (heading !== '' && (rule !== 'natural' || sameName(heading, name))) {
    return { title: heading, source: 'heading' };
  }
  return { title: rule === 'slug' ? titleForTypedName(name, rule) : name, source: 'name' };
}

export interface TitleChange {
  from: string;
  to: string;
}

export function titleChangeBetween(
  before: string,
  after: string,
  docName: string,
  rule: NamingRule,
): TitleChange | undefined {
  if (before === after) return undefined;
  const from = namingHeading(before, docName, rule)?.text;
  const to = leadingHeading(stripFrontmatter(after).body)?.text ?? '';
  if (from === undefined || to === '' || from === to) return undefined;
  if (rule === 'slug' && titleProperty(after) !== undefined) return undefined;
  for (const heading of topHeadings(stripFrontmatter(before).body)) {
    if (heading === to) return undefined;
  }
  return { from, to };
}

export interface TitleRename {
  fromPath: string;
  toPath: string;
}

export function renameForTitle(
  docName: string,
  title: string,
  rule: NamingRule,
): TitleRename | undefined {
  const slash = docName.lastIndexOf('/');
  const folder = docName.slice(0, slash + 1);
  const leaf = docName.slice(slash + 1);
  const extension = PAGE_EXTENSION_RE.exec(leaf)?.[0] ?? '';
  const name = extension === '' ? leaf : leaf.slice(0, -extension.length);
  if (keepsFixedName(name)) return undefined;
  const wanted = fileNameForTitle(title, rule);
  if (wanted === undefined || wanted === name) return undefined;
  return { fromPath: docName, toPath: `${folder}${wanted}${extension}` };
}

export function withLeadingHeading(content: string, title: string): string {
  const { frontmatter, body } = stripFrontmatter(content);
  const found = leadingHeading(body);
  if (found === undefined) return content;
  const lines = body.split('\n');
  const ending = lines[found.line]?.endsWith('\r') ? '\r' : '';
  lines[found.line] = `# ${title}${ending}`;
  return `${frontmatter}${lines.join('\n')}`;
}

export function retitleForName(
  content: string,
  names: { from: string; to: string; typed: string },
  rule: NamingRule,
): string {
  if (rule === 'off' || keepsFixedName(names.from) || keepsFixedName(names.to)) return content;
  const current = leadingHeading(stripFrontmatter(content).body)?.text ?? '';
  if (current !== '' && fileNameForTitle(current, rule) === names.to) return content;
  const title = titleForTypedName(names.typed, rule);
  const asNew = retitleNewPage(content, names.from, title, names.to);
  if (asNew !== content || title === '') return asNew;
  const heading = namingHeading(content, names.from, rule);
  if (heading === undefined) return content;
  return withLeadingHeading(content, title);
}
