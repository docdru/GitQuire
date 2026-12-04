import { stripFrontmatter } from '@gitquire/core/extensions/frontmatter';
import type { MarkdownManager } from '@gitquire/core/markdown';
import type { JSONContent } from '@tiptap/core';

export type SlideBreak = 'rule' | 'heading' | 'none';

export interface SlideDeck {
  breakOn: SlideBreak;
  slides: JSONContent[];
}

const SLIDE_HEADING_MAX_LEVEL = 2;

function isRule(node: JSONContent): boolean {
  return node.type === 'thematicBreak';
}

function isSlideHeading(node: JSONContent): boolean {
  if (node.type !== 'heading') return false;
  const level = Number(node.attrs?.level ?? 1);
  return level <= SLIDE_HEADING_MAX_LEVEL;
}

function isBlank(node: JSONContent): boolean {
  return node.type === 'paragraph' && (node.content === undefined || node.content.length === 0);
}

function slideBreakFor(blocks: readonly JSONContent[]): SlideBreak {
  if (blocks.some(isRule)) return 'rule';
  if (blocks.some(isSlideHeading)) return 'heading';
  return 'none';
}

export function groupBlocksIntoSlides(blocks: readonly JSONContent[]): {
  breakOn: SlideBreak;
  groups: JSONContent[][];
} {
  const breakOn = slideBreakFor(blocks);
  const groups: JSONContent[][] = [];
  let current: JSONContent[] = [];
  const flush = () => {
    if (current.some((block) => !isBlank(block))) groups.push(current);
    current = [];
  };
  for (const block of blocks) {
    if (breakOn === 'rule' && isRule(block)) {
      flush();
      continue;
    }
    if (breakOn === 'heading' && isSlideHeading(block)) flush();
    current.push(block);
  }
  flush();
  return { breakOn, groups };
}

export function splitIntoSlides(source: string, markdown: MarkdownManager): SlideDeck {
  const { body } = stripFrontmatter(source);
  const doc = markdown.parseWithFallback(body);
  const { breakOn, groups } = groupBlocksIntoSlides(doc.content ?? []);
  return {
    breakOn,
    slides: groups.map((content) => ({ ...doc, content })),
  };
}
