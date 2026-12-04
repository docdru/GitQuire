import type { Editor } from '@tiptap/react';

export const EMOJI_PICKER_OPEN_EVENT = 'gq:emoji-picker-open';

export interface EmojiPickerOpenDetail {
  editor: Editor;
  query?: string;
  replaceRange?: { from: number; to: number };
}

export function openEmojiPickerForEditor(detail: EmojiPickerOpenDetail): void {
  if (typeof document === 'undefined') return;
  document.dispatchEvent(
    new CustomEvent<EmojiPickerOpenDetail>(EMOJI_PICKER_OPEN_EVENT, { detail }),
  );
}
