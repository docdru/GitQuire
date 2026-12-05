import type { Blockquote, Paragraph, Root } from 'mdast';
import type { MdxJsxAttribute, MdxJsxFlowElement } from 'mdast-util-mdx';
import remarkGithubAlerts from 'remark-github-alerts';
import type { Processor } from 'unified';
import { visit } from 'unist-util-visit';
import type { VFile } from 'vfile';

type CalloutType =
  | 'note'
  | 'tip'
  | 'important'
  | 'warning'
  | 'caution'
  | 'abstract'
  | 'info'
  | 'success'
  | 'question'
  | 'failure'
  | 'danger'
  | 'bug'
  | 'example';

const ACCEPTED_TYPES: ReadonlySet<string> = new Set<CalloutType>([
  'note',
  'tip',
  'important',
  'warning',
  'caution',
  'abstract',
  'info',
  'success',
  'question',
  'failure',
  'danger',
  'bug',
  'example',
]);

const TYPE_ALIAS_MAP: Readonly<Record<string, CalloutType>> = {
  note: 'note',
  tip: 'tip',
  important: 'important',
  warning: 'warning',
  caution: 'caution',
  abstract: 'abstract',
  info: 'info',
  success: 'success',
  question: 'question',
  failure: 'failure',
  danger: 'danger',
  bug: 'bug',
  example: 'example',
  summary: 'abstract',
  tldr: 'abstract',
  check: 'success',
  done: 'success',
  help: 'question',
  faq: 'question',
  fail: 'failure',
  missing: 'failure',
  error: 'danger',
  idea: 'tip',
  hint: 'tip',
  warn: 'warning',
  attention: 'warning',
};

const CALLOUT_CLASS_PREFIX = 'ok-alert';

const CLASS_TYPE_RE = new RegExp(`(?:^|\\s)${CALLOUT_CLASS_PREFIX}-(\\w+)(?:\\s|$)`);

interface OpenerInspection {
  rawType: string;
  foldableMarker: '+' | '-' | null;
  title: string | null;
}

const OPENER_RE = /^>\s*\[!(\w+)\]([+-])?(?:\s+(.*?))?\s*$/i;

function inspectOpenerLine(source: string, offset: number): OpenerInspection | null {
  if (offset < 0 || offset >= source.length) return null;
  const nl = source.indexOf('\n', offset);
  const line = nl === -1 ? source.slice(offset) : source.slice(offset, nl);
  const m = line.match(OPENER_RE);
  if (!m) return null;
  const rawType = m[1];
  const foldableMarker = m[2] === '+' || m[2] === '-' ? m[2] : null;
  const title = m[3]?.trim() || null;
  return { rawType, foldableMarker, title };
}

function extractTaggedType(node: Blockquote): string | null {
  const hName = (node.data as { hName?: string } | undefined)?.hName;
  if (hName !== 'div') return null;
  const hProps = (node.data as { hProperties?: { class?: string } } | undefined)?.hProperties;
  const klass = hProps?.class;
  if (typeof klass !== 'string') return null;
  const m = klass.match(CLASS_TYPE_RE);
  return m ? m[1].toLowerCase() : null;
}

function normalizeType(rawType: string): CalloutType | null {
  const lower = rawType.toLowerCase();
  return TYPE_ALIAS_MAP[lower] ?? null;
}

function buildCalloutElement(
  blockquote: Blockquote,
  type: CalloutType,
  title: string | null,
  foldableMarker: '+' | '-' | null,
  authoredAsAlias: string | null = null,
): MdxJsxFlowElement {
  const attrs: MdxJsxAttribute[] = [{ type: 'mdxJsxAttribute', name: 'type', value: type }];
  if (title) {
    attrs.push({ type: 'mdxJsxAttribute', name: 'title', value: title });
  }
  if (authoredAsAlias) {
    attrs.push({
      type: 'mdxJsxAttribute',
      name: 'data-authored-as',
      value: authoredAsAlias,
    });
  }
  if (foldableMarker !== null) {
    attrs.push({ type: 'mdxJsxAttribute', name: 'collapsible', value: null });
    if (foldableMarker === '+') {
      attrs.push({ type: 'mdxJsxAttribute', name: 'defaultOpen', value: null });
    } else {
      attrs.push({
        type: 'mdxJsxAttribute',
        name: 'defaultOpen',
        value: { type: 'mdxJsxAttributeValueExpression', value: 'false' },
      });
    }
  }

  const rawBody = blockquote.children.slice(1);
  const openerLineNumber = blockquote.position?.start.line;
  const body =
    rawBody.length > 0 &&
    openerLineNumber !== undefined &&
    isResidualTitleParagraph(rawBody[0], openerLineNumber) &&
    (title || isEmptyParagraph(rawBody[0]))
      ? rawBody.slice(1)
      : rawBody;

  const element: MdxJsxFlowElement = {
    type: 'mdxJsxFlowElement',
    name: 'GFMCallout',
    attributes: attrs,
    children: body,
    position: blockquote.position,
  };

  return element;
}

function isEmptyParagraph(node: unknown): boolean {
  const children = (node as { children?: { type?: string; value?: string }[] }).children ?? [];
  return children.every((child) => child.type === 'text' && !child.value?.trim());
}

function isResidualTitleParagraph(node: unknown, openerLineNumber: number): boolean {
  if (!node || typeof node !== 'object') return false;
  const n = node as {
    type?: string;
    position?: { start?: { line?: number }; end?: { line?: number } };
  };
  if (n.type !== 'paragraph') return false;
  const start = n.position?.start?.line;
  const end = n.position?.end?.line;
  return start === openerLineNumber && end === openerLineNumber;
}

function isPluginTitleParagraph(paragraph: unknown): paragraph is Paragraph {
  if (
    !paragraph ||
    typeof paragraph !== 'object' ||
    (paragraph as { type?: string }).type !== 'paragraph'
  ) {
    return false;
  }
  const data = (paragraph as Paragraph).data as { hProperties?: { class?: string } } | undefined;
  const klass = data?.hProperties?.class;
  return typeof klass === 'string' && klass.includes(`${CALLOUT_CLASS_PREFIX}-title`);
}

export function calloutTransformerPlugin() {
  return (tree: Root, file: VFile) => {
    const source = typeof file.value === 'string' ? file.value : '';

    const found: { node: Blockquote; parent: { children: unknown[] } }[] = [];
    visit(tree, 'blockquote', (node, _index, parent) => {
      if (parent !== undefined) found.push({ node, parent: parent as { children: unknown[] } });
    });

    for (const { node, parent } of found.reverse()) {
      const index = parent.children.indexOf(node);
      if (index < 0) continue;

      const taggedType = extractTaggedType(node);
      if (!taggedType) continue;

      let type = normalizeType(taggedType);

      let title: string | null = null;
      let opener: ReturnType<typeof inspectOpenerLine> | null = null;
      if (node.position?.start?.offset !== undefined) {
        opener = inspectOpenerLine(source, node.position.start.offset);
        if (opener) {
          title = opener.title;
          type ||= normalizeType(opener.rawType);
        }
      }

      const resolvedType: CalloutType = type ?? 'note';

      const foldableMarker: '+' | '-' | null =
        opener && ACCEPTED_TYPES.has(resolvedType) ? opener.foldableMarker : null;

      const sourceAuthoredToken = (() => {
        if (node.position?.start?.offset !== undefined) {
          const opener = inspectOpenerLine(source, node.position.start.offset);
          if (opener?.rawType) return opener.rawType;
        }
        return taggedType;
      })();
      const authoredAsAlias =
        sourceAuthoredToken.toLowerCase() !== resolvedType ? sourceAuthoredToken : null;

      if (!isPluginTitleParagraph(node.children[0])) continue;

      const element = buildCalloutElement(
        node,
        resolvedType,
        title,
        foldableMarker,
        authoredAsAlias,
      );
      parent.children[index] = element;
    }
  };
}

const PLACEHOLDER_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16"></svg>';

const PLUGIN_ICON_MAP: Readonly<Record<string, string>> = new Proxy({} as Record<string, string>, {
  get: () => PLACEHOLDER_SVG,
});

export const REMARK_GITHUB_ALERTS_OPTIONS = {
  markers: Object.keys(TYPE_ALIAS_MAP),
  classPrefix: CALLOUT_CLASS_PREFIX,
  matchCaseSensitive: false,
  icons: PLUGIN_ICON_MAP,
};

export function githubAlertsPlugin(this: Processor, options: typeof REMARK_GITHUB_ALERTS_OPTIONS) {
  const tagAlerts = remarkGithubAlerts.call(this, options) as unknown as (tree: Root) => void;
  return (tree: Root) => {
    const held: { type: string }[] = [];
    visit(tree, 'blockquote', (node) => {
      if (node.children[0]?.type !== 'paragraph') held.push(node);
    });
    for (const node of held) node.type = 'heldBlockquote';
    try {
      tagAlerts(tree);
    } finally {
      for (const node of held) node.type = 'blockquote';
    }
  };
}
