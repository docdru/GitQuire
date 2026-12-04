import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { emojiColonQueryBefore } from '../extensions/emoji-colon-trigger';
import { sharedExtensions } from '../extensions/shared';
import { openEmojiPickerForEditor } from '../slash-command/emoji-picker-event';
import {
  EmojiInsertPopover,
  insertEmojiAtCaret,
  replaceColonQueryWithEmoji,
} from './EmojiInsertPopover';

vi.mock('@/components/emoji-picker', () => ({ FrimousseEmojiPicker: () => null }));

function mountEditor(): { editor: Editor; container: HTMLDivElement } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const editor = new Editor({
    element: container,
    extensions: sharedExtensions,
    editable: true,
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
  });
  return { editor, container };
}

afterEach(cleanup);

describe('EmojiInsertPopover', () => {
  test('the open event mounts the picker anchored at the caret', async () => {
    const { editor, container } = mountEditor();
    try {
      render(<EmojiInsertPopover />);
      expect(screen.queryByTestId('emoji-picker-anchor')).toBeNull();

      openEmojiPickerForEditor({ editor });

      await waitFor(() => {
        expect(screen.getByTestId('emoji-picker-anchor')).toBeTruthy();
      });
    } finally {
      editor.destroy();
      container.remove();
    }
  });

  test('insertEmojiAtCaret lands the emoji as plain text at the caret', () => {
    const { editor, container } = mountEditor();
    try {
      editor.commands.insertContent({ type: 'text', text: 'before after' });
      editor.commands.setTextSelection(1 + 'before'.length);

      insertEmojiAtCaret(editor, '🎉');

      expect(editor.state.doc.textContent).toBe('before🎉 after');
    } finally {
      editor.destroy();
      container.remove();
    }
  });

  test('the open event with a destroyed editor mounts nothing', () => {
    const { editor, container } = mountEditor();
    render(<EmojiInsertPopover />);
    editor.destroy();
    container.remove();

    openEmojiPickerForEditor({ editor });

    expect(screen.queryByTestId('emoji-picker-anchor')).toBeNull();
  });

  test('dismissing after the editor was destroyed closes without throwing', async () => {
    const { editor, container } = mountEditor();
    render(<EmojiInsertPopover />);
    openEmojiPickerForEditor({ editor });
    await waitFor(() => {
      expect(screen.getByTestId('emoji-picker-anchor')).toBeTruthy();
    });

    editor.destroy();
    container.remove();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    await waitFor(() => {
      expect(screen.queryByTestId('emoji-picker-anchor')).toBeNull();
    });
  });

  test('pointer-down outside dismisses WITHOUT stealing focus back to the editor', async () => {
    const { editor, container } = mountEditor();
    const outside = document.createElement('button');
    outside.type = 'button';
    document.body.appendChild(outside);
    try {
      render(<EmojiInsertPopover />);
      openEmojiPickerForEditor({ editor });
      await waitFor(() => {
        expect(screen.getByTestId('emoji-picker-anchor')).toBeTruthy();
      });

      outside.focus();
      outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));

      await waitFor(() => {
        expect(screen.queryByTestId('emoji-picker-anchor')).toBeNull();
      });
      expect(document.activeElement).toBe(outside);
      expect(editor.isFocused).toBe(false);
    } finally {
      outside.remove();
      editor.destroy();
      container.remove();
    }
  });

  test('dismissing the popover unmounts it and refocuses the editor', async () => {
    const { editor, container } = mountEditor();
    try {
      render(<EmojiInsertPopover />);
      openEmojiPickerForEditor({ editor });
      await waitFor(() => {
        expect(screen.getByTestId('emoji-picker-anchor')).toBeTruthy();
      });

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

      await waitFor(() => {
        expect(screen.queryByTestId('emoji-picker-anchor')).toBeNull();
      });
      await waitFor(() => {
        expect(editor.isFocused).toBe(true);
      });
    } finally {
      editor.destroy();
      container.remove();
    }
  });
});

describe(':emoji typing', () => {
  test('two letters after a colon at a word start are an emoji query', () => {
    const { editor, container } = mountEditor();
    try {
      editor.commands.insertContent({ type: 'text', text: 'hello :sm' });
      const found = emojiColonQueryBefore(editor.state, editor.state.selection.from);
      expect(found?.query).toBe('sm');
      expect(editor.state.doc.textBetween(found?.from ?? 0, editor.state.selection.from)).toBe(
        ':sm',
      );
    } finally {
      editor.destroy();
      container.remove();
    }
  });

  test.each(['10:30', 'note:ab', 'hello :s', 'hello :smi'])('%s is not an emoji query', (text) => {
    const { editor, container } = mountEditor();
    try {
      editor.commands.insertContent({ type: 'text', text });
      expect(emojiColonQueryBefore(editor.state, editor.state.selection.from)).toBeNull();
    } finally {
      editor.destroy();
      container.remove();
    }
  });

  test('a colon query inside inline code is left alone', () => {
    const { editor, container } = mountEditor();
    try {
      editor.commands.insertContent({
        type: 'text',
        text: 'x :sm',
        marks: [{ type: 'code' }],
      });
      expect(emojiColonQueryBefore(editor.state, editor.state.selection.from)).toBeNull();
    } finally {
      editor.destroy();
      container.remove();
    }
  });

  test('choosing an emoji replaces the typed :query', () => {
    const { editor, container } = mountEditor();
    try {
      editor.commands.insertContent({ type: 'text', text: 'hi :sm' });
      const to = editor.state.selection.from;
      replaceColonQueryWithEmoji(editor, { from: to - 3, to }, 'sm', '😄');
      expect(editor.state.doc.textContent).toBe('hi 😄');
    } finally {
      editor.destroy();
      container.remove();
    }
  });

  test('if the :query text changed meanwhile, the emoji goes in at the caret instead', () => {
    const { editor, container } = mountEditor();
    try {
      editor.commands.insertContent({ type: 'text', text: 'hi :xy' });
      const to = editor.state.selection.from;
      replaceColonQueryWithEmoji(editor, { from: to - 3, to }, 'sm', '😄');
      expect(editor.state.doc.textContent).toBe('hi :xy😄');
    } finally {
      editor.destroy();
      container.remove();
    }
  });
});
