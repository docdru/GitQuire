import type { JSONContent } from '@tiptap/core';
import { stripFrontmatter } from '../extensions/frontmatter.ts';
import { sharedExtensions } from '../extensions/shared.ts';
import { MarkdownManager } from '../markdown/index.ts';
import { getHeadingSlug, type HeadingEntry, toWikiLinkSlug } from '../utils/slug.ts';

export interface HeadingSlugChange {
  fromSlug: string;
  toSlug: string;
  toText: string;
}

export const HEADING_RENAME_MAX_SLUG_LENGTH = 500;
export const HEADING_RENAME_MAX_TEXT_LENGTH = 1000;
const MAX_ALIGNMENT_CELLS = 4_000_000;

let markdownManager: MarkdownManager | null = null;

function parseBody(body: string): JSONContent {
  markdownManager ??= new MarkdownManager({ extensions: sharedExtensions });
  return markdownManager.parseWithFallback(body);
}

function textContent(node: JSONContent): string {
  if (node.type === 'text') return node.text ?? '';
  return (node.content ?? []).map(textContent).join('');
}

export function markdownHeadings(markdown: string): HeadingEntry[] {
  return bodyHeadings(stripFrontmatter(markdown).body);
}

function bodyHeadings(body: string): HeadingEntry[] {
  const headings: HeadingEntry[] = [];
  const slugCounts = new Map<string, number>();
  const visit = (node: JSONContent): void => {
    if (node.type === 'heading') {
      const text = textContent(node);
      const level = typeof node.attrs?.level === 'number' ? node.attrs.level : 1;
      headings.push({ level, text: text.trim(), slug: getHeadingSlug(text, slugCounts) });
      return;
    }
    for (const child of node.content ?? []) visit(child);
  };
  visit(parseBody(body));
  return headings;
}

interface AlignedPair {
  before: number;
  after: number;
}

function commonPrefixLength(a: readonly string[], b: readonly string[]): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

function alignByKey(before: readonly string[], after: readonly string[]): AlignedPair[] | null {
  const prefix = commonPrefixLength(before, after);
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++;
  }
  const oldMiddle = before.slice(prefix, before.length - suffix);
  const newMiddle = after.slice(prefix, after.length - suffix);
  const rows = oldMiddle.length + 1;
  const cols = newMiddle.length + 1;
  if (rows * cols > MAX_ALIGNMENT_CELLS) return null;
  const table = new Uint32Array(rows * cols);
  for (let i = oldMiddle.length - 1; i >= 0; i--) {
    for (let j = newMiddle.length - 1; j >= 0; j--) {
      table[i * cols + j] =
        oldMiddle[i] === newMiddle[j]
          ? (table[(i + 1) * cols + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * cols + j] ?? 0, table[i * cols + j + 1] ?? 0);
    }
  }
  const pairs: AlignedPair[] = [];
  for (let n = 0; n < prefix; n++) pairs.push({ before: n, after: n });
  let i = 0;
  let j = 0;
  while (i < oldMiddle.length && j < newMiddle.length) {
    if (oldMiddle[i] === newMiddle[j]) {
      pairs.push({ before: prefix + i, after: prefix + j });
      i++;
      j++;
    } else if ((table[(i + 1) * cols + j] ?? 0) >= (table[i * cols + j + 1] ?? 0)) {
      i++;
    } else {
      j++;
    }
  }
  for (let n = suffix; n > 0; n--) {
    pairs.push({ before: before.length - n, after: after.length - n });
  }
  return pairs;
}

function changeBetween(from: HeadingEntry, to: HeadingEntry): HeadingSlugChange | null {
  if (from.slug === '' || to.slug === '' || from.slug === to.slug) return null;
  if (
    from.slug.length > HEADING_RENAME_MAX_SLUG_LENGTH ||
    to.slug.length > HEADING_RENAME_MAX_SLUG_LENGTH
  ) {
    return null;
  }
  return {
    fromSlug: from.slug,
    toSlug: to.slug,
    toText: to.text.length > HEADING_RENAME_MAX_TEXT_LENGTH ? '' : to.text,
  };
}

function gapRenames(
  oldGap: readonly HeadingEntry[],
  newGap: readonly HeadingEntry[],
): HeadingSlugChange[] {
  if (oldGap.length === 0 || oldGap.length !== newGap.length) return [];
  if (oldGap.some((heading, index) => heading.level !== newGap[index]?.level)) return [];
  return oldGap.flatMap((heading, index) => {
    const next = newGap[index];
    const change = next ? changeBetween(heading, next) : null;
    return change ? [change] : [];
  });
}

export function detectHeadingRenamesBetween(
  before: readonly HeadingEntry[],
  after: readonly HeadingEntry[],
): HeadingSlugChange[] {
  const pairs = alignByKey(
    before.map((heading) => toWikiLinkSlug(heading.text)),
    after.map((heading) => toWikiLinkSlug(heading.text)),
  );
  if (pairs === null) return [];
  const changes: HeadingSlugChange[] = [];
  let oldStart = 0;
  let newStart = 0;
  for (const pair of [...pairs, { before: before.length, after: after.length }]) {
    changes.push(
      ...gapRenames(before.slice(oldStart, pair.before), after.slice(newStart, pair.after)),
    );
    const matchedOld = before[pair.before];
    const matchedNew = after[pair.after];
    const shifted = matchedOld && matchedNew ? changeBetween(matchedOld, matchedNew) : null;
    if (shifted) changes.push(shifted);
    oldStart = pair.before + 1;
    newStart = pair.after + 1;
  }
  const seen = new Set<string>();
  return changes.filter((change) => {
    if (seen.has(change.fromSlug)) return false;
    seen.add(change.fromSlug);
    return true;
  });
}

export function detectHeadingRenames(before: string, after: string): HeadingSlugChange[] {
  if (before === after) return [];
  const beforeBody = stripFrontmatter(before).body;
  const afterBody = stripFrontmatter(after).body;
  if (beforeBody === afterBody) return [];
  try {
    return detectHeadingRenamesBetween(bodyHeadings(beforeBody), bodyHeadings(afterBody));
  } catch {
    return [];
  }
}
