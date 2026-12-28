import { stripFrontmatter, unwrapFrontmatterFences } from '../extensions/frontmatter.ts';
import {
  applyPatchToDocument,
  parseFrontmatterYaml,
  withFences,
} from '../frontmatter/yaml-codec.ts';
import { toWikiLinkSlug } from '../utils/slug.ts';
import { type NamingRule, naturalSegment, retitleNewPage, slugifySegment } from './naming.ts';

const FIXED_NAME_RE = /^(?:readme|index|agents|claude|log)$/i;
const FIRST_LINE_RE = /^(#[ \t]+)(.*?)([ \t]*)$/;
const PAGE_EXTENSION_RE = /\.mdx?$/i;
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

export function titleProperty(content: string): string | undefined {
  const { frontmatter } = stripFrontmatter(content);
  if (frontmatter === '') return undefined;
  const title = parseFrontmatterYaml(unwrapFrontmatterFences(frontmatter)).map?.title;
  return typeof title === 'string' && title.trim() !== '' ? title.trim() : undefined;
}

export interface TitleLine {
  line: number;
  text: string;
}

function plainText(heading: string): string {
  return heading
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*`]/g, '')
    .trim();
}

function* titleLines(body: string): Generator<TitleLine> {
  let fence: string | undefined;
  const lines = body.split('\n');
  for (const [line, raw] of lines.entries()) {
    const text = raw.replace(/\r$/, '');
    const marker = FENCE_RE.exec(text)?.[1];
    if (marker !== undefined) {
      if (fence === undefined) fence = marker;
      else if (marker.startsWith(fence)) fence = undefined;
      continue;
    }
    if (fence !== undefined) continue;
    const heading = FIRST_LINE_RE.exec(text);
    if (heading) yield { line, text: plainText(heading[2] ?? '') };
  }
}

export function firstTitleLine(body: string): TitleLine | undefined {
  for (const found of titleLines(body)) return found;
  return undefined;
}

export function titleOf(content: string): string | undefined {
  return titleProperty(content) ?? firstTitleLine(stripFrontmatter(content).body)?.text;
}

export interface TitleChange {
  from: string;
  to: string;
}

export function titleChangeBetween(before: string, after: string): TitleChange | undefined {
  if (before === after) return undefined;
  const from = titleOf(before);
  const to = titleOf(after);
  if (from === undefined || from === '' || to === undefined || to === '' || from === to) {
    return undefined;
  }
  if (titleProperty(after) === undefined) {
    for (const heading of titleLines(stripFrontmatter(before).body)) {
      if (heading.text === to) return undefined;
    }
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

export function withPageTitle(content: string, title: string): string {
  const { frontmatter, body } = stripFrontmatter(content);
  if (titleProperty(content) !== undefined) {
    const { doc } = parseFrontmatterYaml(unwrapFrontmatterFences(frontmatter));
    return `${withFences(applyPatchToDocument(doc, { title }))}${body}`;
  }
  const found = firstTitleLine(body);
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
  const current = titleOf(content);
  if (current !== undefined && fileNameForTitle(current, rule) === names.to) return content;
  const title = titleForTypedName(names.typed, rule);
  const asNew = retitleNewPage(content, names.from, title, names.to);
  return asNew === content && title !== '' ? withPageTitle(content, title) : asNew;
}
