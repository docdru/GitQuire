import { Extension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { type DoneTaskPartKind, doneTaskParts } from '@/lib/gitquire/task-resolution';

export const DONE_TASK_PARTS_CLASS = 'gq-done-task-parts';

const PART_CLASS: Record<DoneTaskPartKind, string | null> = {
  done: 'gq-task-done-text',
  mention: null,
  arrow: 'gq-task-resolution-arrow',
  resolution: 'gq-task-resolution',
};

const LEAF = '￼';

function isTask(node: PMNode): boolean {
  return node.type.name === 'listItem' && node.attrs.checked !== null;
}

function textblockDecorations(block: PMNode, start: number, into: Decoration[]): void {
  if (block.type.spec.code === true) return;
  const text = block.textBetween(0, block.content.size, undefined, LEAF);
  if (text.length !== block.content.size) return;
  for (const part of doneTaskParts(text)) {
    const className = PART_CLASS[part.kind];
    if (className === null || part.from === part.to) continue;
    into.push(Decoration.inline(start + part.from, start + part.to, { class: className }));
  }
}

function doneItemDecorations(item: PMNode, pos: number, into: Decoration[]): void {
  item.descendants((child, offset) => {
    if (isTask(child)) return false;
    if (child.isTextblock) {
      textblockDecorations(child, pos + 1 + offset + 1, into);
      return false;
    }
    return true;
  });
}

export function doneTaskDecorations(doc: PMNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.spec.code === true) return false;
    if (isTask(node) && node.attrs.checked === true) doneItemDecorations(node, pos, decorations);
    return !node.isTextblock;
  });
  return decorations.length === 0 ? DecorationSet.empty : DecorationSet.create(doc, decorations);
}

const doneTaskPartsKey = new PluginKey<DecorationSet>('gitquireDoneTaskParts');

export const GitQuireDoneTaskParts = Extension.create({
  name: 'gitquireDoneTaskParts',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: doneTaskPartsKey,
        state: {
          init: (_config, state) => doneTaskDecorations(state.doc),
          apply: (tr, previous) => (tr.docChanged ? doneTaskDecorations(tr.doc) : previous),
        },
        props: {
          decorations: (state) => doneTaskPartsKey.getState(state),
          attributes: { class: DONE_TASK_PARTS_CLASS },
        },
      }),
    ];
  },
});
