import type { Editor } from '@tiptap/core';

export function slashTriggerText(textBeforeCaret: string): string {
  return textBeforeCaret === '' || /\s$/.test(textBeforeCaret) ? '/' : ' /';
}

export function insertSlashTrigger(editor: Editor): void {
  const { $to } = editor.state.selection;
  if (!$to.parent.isTextblock) return;
  const before = $to.parent.textBetween(0, $to.parentOffset, undefined, '￼');
  editor
    .chain()
    .focus()
    .setTextSelection($to.pos)
    .insertContent({ type: 'text', text: slashTriggerText(before) })
    .run();
}
