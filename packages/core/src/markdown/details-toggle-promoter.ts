import type { Nodes, Paragraph, Parent, Root, Text } from 'mdast';
import type { MdxJsxAttribute, MdxJsxFlowElement } from 'mdast-util-mdx';
import { visit } from 'unist-util-visit';
import type { VFile } from 'vfile';
import { decodeEntityRefs } from './entity-ref-guard.ts';

type FlowChildren = MdxJsxFlowElement['children'];

const SINGLE_LINE_DETAILS_RE =
  /^<details(\s[^>]*)?>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>\s*$/;

const OPENER_RE = /^<details(\s[^>]*)?>(?:\s*<summary>([\s\S]*?)<\/summary>)?\s*$/;

const CLOSER_RE = /^\s*<\/details>\s*$/;

const UNESCAPED_CLOSER_RE = /(^|[^\\])<\/details>/;

interface DetailsAttrs {
  defaultOpen: boolean;
  name: string | null;
  id: string | null;
  htmlAttrs: string | null;
}

function parseDetailsAttrs(rawAttrs: string | undefined): DetailsAttrs {
  let defaultOpen = false;
  let name: string | null = null;
  let id: string | null = null;
  const others: string[] = [];
  if (!rawAttrs) return { defaultOpen, name, id, htmlAttrs: null };

  const attrRe = /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g;
  let m = attrRe.exec(rawAttrs);
  while (m !== null) {
    const attrName = m[1].toLowerCase();
    const attrValue = m[2] ?? m[3] ?? m[4] ?? null;
    if (attrName === 'open') defaultOpen = true;
    else if (attrName === 'name') name = attrValue;
    else if (attrName === 'id') id = attrValue;
    else others.push(m[0]);
    m = attrRe.exec(rawAttrs);
  }
  return { defaultOpen, name, id, htmlAttrs: others.length > 0 ? others.join(' ') : null };
}

const HEADING_SUMMARY_RE = /^<h([1-3])>([\s\S]*?)<\/h\1>$/i;

const SUMMARY_TAG_RE = /<[A-Za-z/!]/;

interface SummaryParts {
  title: string | null;
  heading: string | null;
  summaryHtml: string | null;
}

function splitSummary(raw: string | undefined): SummaryParts {
  const trimmed = raw?.trim() ?? '';
  const m = trimmed.match(HEADING_SUMMARY_RE);
  const inner = m ? m[2].trim() : trimmed;
  const heading = m ? m[1] : null;
  if (SUMMARY_TAG_RE.test(inner)) {
    const text = decodeEntityRefs(inner.replace(/<[^>]*>/g, '')).trim();
    return { title: text || null, heading, summaryHtml: trimmed };
  }
  return { title: decodeEntityRefs(inner) || null, heading, summaryHtml: null };
}

function buildToggleAttrs(opts: {
  title: string | null;
  heading: string | null;
  summaryHtml: string | null;
  defaultOpen: boolean;
  name: string | null;
  id: string | null;
  htmlAttrs: string | null;
}): MdxJsxAttribute[] {
  const attrs: MdxJsxAttribute[] = [];
  if (opts.title !== null) {
    attrs.push({ type: 'mdxJsxAttribute', name: 'title', value: opts.title });
  }
  if (opts.heading !== null) {
    attrs.push({ type: 'mdxJsxAttribute', name: 'heading', value: opts.heading });
  }
  if (opts.summaryHtml !== null) {
    attrs.push({ type: 'mdxJsxAttribute', name: 'summaryHtml', value: opts.summaryHtml });
  }
  if (opts.defaultOpen) {
    attrs.push({ type: 'mdxJsxAttribute', name: 'defaultOpen', value: null });
  }
  if (opts.name !== null) {
    attrs.push({ type: 'mdxJsxAttribute', name: 'name', value: opts.name });
  }
  if (opts.id !== null) {
    attrs.push({ type: 'mdxJsxAttribute', name: 'id', value: opts.id });
  }
  if (opts.htmlAttrs !== null) {
    attrs.push({ type: 'mdxJsxAttribute', name: 'htmlAttrs', value: opts.htmlAttrs });
  }
  return attrs;
}

function isTextOnlyParagraph(node: Nodes): node is Paragraph {
  if (node.type !== 'paragraph') return false;
  const children = (node as Paragraph).children;
  return children.length === 1 && children[0].type === 'text';
}

function textValue(paragraph: Paragraph): string {
  return (paragraph.children[0] as Text).value ?? '';
}

function promoteSingleLineParagraph(paragraph: Paragraph): MdxJsxFlowElement | null {
  if (!isTextOnlyParagraph(paragraph)) return null;
  const value = textValue(paragraph);
  const m = value.match(SINGLE_LINE_DETAILS_RE);
  if (!m) return null;

  const detailsAttrs = parseDetailsAttrs(m[1]);
  const summary = splitSummary(m[2]);
  const bodyText = m[3].trim();

  const children: FlowChildren = bodyText
    ? ([
        { type: 'paragraph', children: [{ type: 'text', value: bodyText }] } satisfies Paragraph,
      ] as FlowChildren)
    : [];

  return {
    type: 'mdxJsxFlowElement',
    name: 'HtmlDetailsToggle',
    attributes: buildToggleAttrs({ ...summary, ...detailsAttrs }),
    children,
    position: paragraph.position,
  };
}

interface OpenerMatch extends SummaryParts, DetailsAttrs {
  closerIdx: number;
}

function rawParagraphText(node: Nodes, source: string): string | null {
  if (node.type !== 'paragraph') return null;
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (source && typeof start === 'number' && typeof end === 'number' && end <= source.length) {
    return source.slice(start, end).replace(/\n[ \t>]*/g, '\n');
  }
  return isTextOnlyParagraph(node) ? textValue(node) : null;
}

function isOpenerText(text: string): boolean {
  return text.startsWith('<details') && !text.includes('</details>') && OPENER_RE.test(text);
}

function findOpenerMatch(children: Nodes[], startIdx: number, source: string): OpenerMatch | null {
  const openerText = rawParagraphText(children[startIdx], source);
  if (openerText === null || !isOpenerText(openerText)) return null;

  const openerMatch = openerText.match(OPENER_RE);
  if (!openerMatch) return null;

  const detailsAttrs = parseDetailsAttrs(openerMatch[1]);
  const summary = splitSummary(openerMatch[2]);

  let depth = 0;
  for (let j = startIdx + 1; j < children.length; j++) {
    const candidate = children[j];
    const candidateText = rawParagraphText(candidate, source);
    if (candidateText === null) continue;
    if (candidateText.startsWith('<details') && !candidateText.includes('</details>')) {
      depth++;
      continue;
    }
    if (CLOSER_RE.test(candidateText)) {
      if (depth === 0) return { closerIdx: j, ...summary, ...detailsAttrs };
      depth--;
      continue;
    }
    const withoutCode = candidateText.replace(/`+[^`]*`+/g, '');
    if (UNESCAPED_CLOSER_RE.test(withoutCode) && !SINGLE_LINE_DETAILS_RE.test(candidateText)) {
      return null;
    }
  }
  return null;
}

function promoteInParent(parent: Parent, source: string): void {
  const children = parent.children as Nodes[];
  let i = 0;
  while (i < children.length) {
    const child = children[i];

    if (child.type === 'paragraph') {
      const single = isTextOnlyParagraph(child) ? promoteSingleLineParagraph(child) : null;
      if (single) {
        (children as unknown[])[i] = single;
        i++;
        continue;
      }

      const match = findOpenerMatch(children, i, source);
      if (match) {
        const opener = child;
        const closer = children[match.closerIdx];
        const bodyStart = i + 1;
        const bodyEnd = match.closerIdx;
        const body = children.slice(bodyStart, bodyEnd) as FlowChildren;

        const openerPos = opener.position;
        const closerPos = closer.position;
        const replacement: MdxJsxFlowElement = {
          type: 'mdxJsxFlowElement',
          name: 'HtmlDetailsToggle',
          attributes: buildToggleAttrs(match),
          children: body,
          position:
            openerPos && closerPos
              ? {
                  start: openerPos.start,
                  end: closerPos.end,
                }
              : undefined,
        };

        const removeCount = match.closerIdx - i + 1;
        (children as unknown[]).splice(i, removeCount, replacement);
        i++;
        continue;
      }
    }

    i++;
  }
}

export function detailsTogglePromoterPlugin() {
  return (tree: Root, file?: VFile) => {
    const source = typeof file?.value === 'string' ? file.value : '';
    visit(tree, (node) => {
      if ('children' in node && Array.isArray((node as Parent).children)) {
        promoteInParent(node as Parent, source);
      }
    });
  };
}

function paragraphText(node: Paragraph): string {
  return node.children.map((child) => ('value' in child ? child.value : '')).join('');
}

function markForEscape(node: Paragraph): void {
  visit(node, 'text', (text) => {
    text.data = { ...text.data, escapeDetailsTags: true };
  });
}

export function markLooseDetailsTags(children: readonly unknown[]): void {
  const open: Paragraph[] = [];
  for (const child of children as Nodes[]) {
    if (child.type !== 'paragraph') continue;
    const text = paragraphText(child);
    if (SINGLE_LINE_DETAILS_RE.test(text)) continue;
    if (text.startsWith('<details') && !text.includes('</details>')) {
      open.push(child);
    } else if (CLOSER_RE.test(text)) {
      if (open.pop() === undefined) markForEscape(child);
    } else if (
      UNESCAPED_CLOSER_RE.test(text.replace(/`+[^`]*`+/g, '')) ||
      /^<summary>/i.test(text)
    ) {
      markForEscape(child);
    }
  }
  for (const child of open) markForEscape(child);
}
