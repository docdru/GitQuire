import { Extension, isMacOS } from '@tiptap/core';

export const FormattingShortcuts = Extension.create({
  name: 'formattingShortcuts',

  addKeyboardShortcuts() {
    return {
      'Mod-Shift-x': () => this.editor.commands.toggleStrike(),
      ...(isMacOS() ? {} : { 'Mod-Shift-0': () => this.editor.commands.setParagraph() }),
    };
  },
});
