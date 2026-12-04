import { Extension } from '@tiptap/core';
import type { EditorState } from '@tiptap/pm/state';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { openEmojiPickerForEditor } from '../slash-command/emoji-picker-event';

const emojiColonTriggerKey = new PluginKey('emojiColonTrigger');

const COLON_QUERY = /(?:^|\s):([a-z0-9_+-]{2})$/i;

export function emojiColonQueryBefore(
  state: EditorState,
  pos: number,
): { query: string; from: number } | null {
  const $pos = state.doc.resolve(pos);
  const parent = $pos.parent;
  if (!parent.isTextblock || parent.type.spec.code) return null;
  if ($pos.marks().some((mark) => mark.type.spec.code)) return null;
  const textBefore = parent.textBetween(0, $pos.parentOffset, undefined, '￼');
  const match = COLON_QUERY.exec(textBefore);
  if (!match?.[1]) return null;
  const query = match[1];
  return { query, from: pos - query.length - 1 };
}

export const EmojiColonTrigger = Extension.create({
  name: 'emojiColonTrigger',

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: emojiColonTriggerKey,
        props: {
          handleTextInput(view, _from, _to, text) {
            if (view.composing || text.length !== 1) return false;
            requestAnimationFrame(() => {
              if (editor.isDestroyed) return;
              const { state } = editor;
              if (!state.selection.empty) return;
              const cursor = state.selection.from;
              const found = emojiColonQueryBefore(state, cursor);
              if (!found) return;
              openEmojiPickerForEditor({
                editor,
                query: found.query,
                replaceRange: { from: found.from, to: cursor },
              });
            });
            return false;
          },
        },
      }),
    ];
  },
});
