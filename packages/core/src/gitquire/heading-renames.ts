import type { JSONContent } from '@tiptap/core';
import { stripFrontmatter } from '../extensions/frontmatter.ts';
import { sharedExtensions } from '../extensions/shared.ts';
import { MarkdownManager } from '../markdown/index.ts';
import {
  getHeadingSlug,
  HEADING_RENAME_MAX_SLUG_LENGTH,
  HEADING_RENAME_MAX_TEXT_LENGTH,
  type HeadingEntry,
  toWikiLinkSlug,
} from '../utils/slug.ts';

export { HEADING_RENAME_MAX_SLUG_LENGTH, HEADING_RENAME_MAX_TEXT_LENGTH };

export interface HeadingSlugChange {
  fromSlug: string;
  toSlug: string;
  toText: string;
}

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

export interface SectionedHeading extends HeadingEntry {
  section: string;
}

export function markdownHeadings(markdown: string): SectionedHeading[] {
  return bodyHeadings(stripFrontmatter(markdown).body);
}

function bodyHeadings(body: string): SectionedHeading[] {
  const headings: SectionedHeading[] = [];
  const slugCounts = new Map<string, number>();
  const visit = (node: JSONContent): void => {
    if (node.type === 'heading') {
      const text = textContent(node);
      const level = typeof node.attrs?.level === 'number' ? node.attrs.level : 1;
      headings.push({
        level,
        text: text.trim(),
        slug: getHeadingSlug(text, slugCounts),
        section: '',
      });
      return;
    }
    const current = headings.at(-1);
    if (current && !node.content?.length) current.section += JSON.stringify(node);
    for (const child of node.content ?? []) visit(child);
  };
  visit(parseBody(body));
  return headings;
}

interface AlignedPair {
  before: number;
  after: number;
}

interface AlignmentKey {
  key: string;
  section: string;
}

function sameHeading(a: AlignmentKey | undefined, b: AlignmentKey | undefined): boolean {
  return a !== undefined && b !== undefined && a.key === b.key && a.section === b.section;
}

function alignByKey(
  before: readonly AlignmentKey[],
  after: readonly AlignmentKey[],
): AlignedPair[] | null {
  let prefix = 0;
  while (
    prefix < before.length &&
    prefix < after.length &&
    sameHeading(before[prefix], after[prefix])
  ) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    sameHeading(before[before.length - 1 - suffix], after[after.length - 1 - suffix])
  ) {
    suffix++;
  }
  const oldMiddle = before.slice(prefix, before.length - suffix);
  const newMiddle = after.slice(prefix, after.length - suffix);
  const rows = oldMiddle.length + 1;
  const cols = newMiddle.length + 1;
  if (rows * cols > MAX_ALIGNMENT_CELLS) return null;
  const keyWeight = Math.min(oldMiddle.length, newMiddle.length) + 1;
  const matchScore = (i: number, j: number): number => {
    const a = oldMiddle[i];
    const b = newMiddle[j];
    if (!a || !b || a.key !== b.key) return 0;
    return keyWeight + (a.section === b.section ? 1 : 0);
  };
  const table = new Uint32Array(rows * cols);
  const at = (i: number, j: number): number => table[i * cols + j] ?? 0;
  for (let i = oldMiddle.length - 1; i >= 0; i--) {
    for (let j = newMiddle.length - 1; j >= 0; j--) {
      const score = matchScore(i, j);
      table[i * cols + j] = Math.max(
        score > 0 ? score + at(i + 1, j + 1) : 0,
        at(i + 1, j),
        at(i, j + 1),
      );
    }
  }
  const pairs: AlignedPair[] = [];
  for (let n = 0; n < prefix; n++) pairs.push({ before: n, after: n });
  let i = 0;
  let j = 0;
  while (i < oldMiddle.length && j < newMiddle.length) {
    const score = matchScore(i, j);
    if (score > 0 && at(i, j) === score + at(i + 1, j + 1)) {
      pairs.push({ before: prefix + i, after: prefix + j });
      i++;
      j++;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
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

type AlignableHeading = HeadingEntry & { section?: string };

function gapRenames(
  oldGap: readonly AlignableHeading[],
  newGap: readonly AlignableHeading[],
  anchored: boolean,
): HeadingSlugChange[] {
  if (oldGap.length === 0 || oldGap.length !== newGap.length) return [];
  if (oldGap.some((heading, index) => heading.level !== newGap[index]?.level)) return [];
  return oldGap.flatMap((heading, index) => {
    const next = newGap[index];
    if (!next || (!anchored && (heading.section ?? '') !== (next.section ?? ''))) return [];
    const change = changeBetween(heading, next);
    return change ? [change] : [];
  });
}

function alignmentKey(heading: AlignableHeading): AlignmentKey {
  return { key: toWikiLinkSlug(heading.text), section: heading.section ?? '' };
}

export function detectHeadingRenamesBetween(
  before: readonly AlignableHeading[],
  after: readonly AlignableHeading[],
): HeadingSlugChange[] {
  const pairs = alignByKey(before.map(alignmentKey), after.map(alignmentKey));
  if (pairs === null) return [];
  const anchored = pairs.length > 0;
  const changes: HeadingSlugChange[] = [];
  let oldStart = 0;
  let newStart = 0;
  for (const pair of [...pairs, { before: before.length, after: after.length }]) {
    changes.push(
      ...gapRenames(
        before.slice(oldStart, pair.before),
        after.slice(newStart, pair.after),
        anchored,
      ),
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
