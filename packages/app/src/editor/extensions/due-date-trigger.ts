import { Extension } from '@tiptap/core';
import type { EditorState } from '@tiptap/pm/state';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { isInTaskItem, openDatePickerForEditor } from '../slash-command/date-picker-event';

const dueDateTriggerKey = new PluginKey('dueDateTrigger');

const DUE_PREFIX = /(?:^|[^\w-])due:\s$/i;

export function endsWithDuePrefix(state: EditorState): boolean {
  if (!state.selection.empty || !isInTaskItem(state)) return false;
  const { $from } = state.selection;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼');
  return DUE_PREFIX.test(before);
}

export const DueDateTrigger = Extension.create({
  name: 'dueDateTrigger',

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: dueDateTriggerKey,
        props: {
          handleTextInput(view, _from, _to, text) {
            if (view.composing || text !== ' ') return false;
            requestAnimationFrame(() => {
              if (editor.isDestroyed || !endsWithDuePrefix(editor.state)) return;
              openDatePickerForEditor({ editor });
            });
            return false;
          },
        },
      }),
    ];
  },
});
