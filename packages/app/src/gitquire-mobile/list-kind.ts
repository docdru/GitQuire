import type { EditorState } from '@tiptap/pm/state';

export type ListKind = 'bullet' | 'ordered' | 'task';

export function nearestListKind(state: EditorState): ListKind | null {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type.name !== 'listItem') continue;
    if (node.attrs.checked === true || node.attrs.checked === false) return 'task';
    return $from.node(depth - 1).attrs.ordered === true ? 'ordered' : 'bullet';
  }
  return null;
}
