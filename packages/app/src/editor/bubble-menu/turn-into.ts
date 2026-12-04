import type { Node as PmNode, Schema } from '@tiptap/pm/model';
import { type EditorState, TextSelection, type Transaction } from '@tiptap/pm/state';

export type WrapKind = 'toggle' | 'toggleHeading' | 'callout';

const COMPONENT_FOR: Record<WrapKind, string> = {
  toggle: 'HtmlDetailsToggle',
  toggleHeading: 'HtmlDetailsToggle',
  callout: 'GFMCallout',
};

function componentNode(
  schema: Schema,
  componentName: string,
  props: Record<string, unknown>,
  content: PmNode[],
): PmNode {
  return schema.nodes.jsxComponent.create(
    {
      componentName,
      kind: 'element',
      attributes: [],
      sourceRaw: '',
      sourceDirty: true,
      props,
    },
    content.length > 0 ? content : [schema.nodes.paragraph.create()],
  );
}

function headingLevelOf(block: PmNode): string {
  const level = block.type.name === 'heading' ? Number(block.attrs.level) : 2;
  return String(Math.min(Math.max(level, 1), 3));
}

const TITLE_BLOCKS = new Set(['paragraph', 'heading']);

function isPlainText(block: PmNode): boolean {
  let plain = true;
  block.forEach((child) => {
    if (!child.isText || child.marks.length > 0) plain = false;
  });
  return plain;
}

export function turnIntoTr(state: EditorState, kind: WrapKind): Transaction | null {
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to);
  if (!range) return null;
  const blocks: PmNode[] = [];
  for (let i = range.startIndex; i < range.endIndex; i++) blocks.push(range.parent.child(i));
  if (blocks.length === 0) return null;
  const { schema } = state;
  const single =
    blocks.length === 1 && TITLE_BLOCKS.has(blocks[0].type.name) && isPlainText(blocks[0])
      ? blocks[0]
      : null;

  let node: PmNode;
  if (kind === 'callout') {
    node = componentNode(schema, COMPONENT_FOR.callout, { type: 'note' }, blocks);
  } else {
    const props: Record<string, unknown> = {};
    if (kind === 'toggleHeading' && single) props.heading = headingLevelOf(single);
    if (single) props.title = single.textContent;
    node = componentNode(schema, COMPONENT_FOR[kind], props, single ? [] : blocks);
  }
  if (
    !schema.nodes.jsxComponent ||
    !range.parent.canReplaceWith(range.startIndex, range.endIndex, node.type)
  ) {
    return null;
  }
  const tr = state.tr.replaceWith(range.start, range.end, node);
  const inside = tr.doc.resolve(Math.min(range.start + 2, tr.doc.content.size));
  return tr.setSelection(TextSelection.near(inside)).scrollIntoView();
}

export function canTurnInto(state: EditorState): boolean {
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to);
  if (!range) return false;
  const type = state.schema.nodes.jsxComponent;
  return Boolean(type) && range.parent.canReplaceWith(range.startIndex, range.endIndex, type);
}
