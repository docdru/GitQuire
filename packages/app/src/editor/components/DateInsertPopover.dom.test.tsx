import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, test } from 'vitest';
import { endsWithDuePrefix } from '../extensions/due-date-trigger';
import { sharedExtensions } from '../extensions/shared';
import { dateTextFor, openDatePickerForEditor } from '../slash-command/date-picker-event';
import { DateInsertPopover, insertDateAtCaret } from './DateInsertPopover';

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

describe('dates in the editor', () => {
  test('outside an action item a date is inserted as it is', () => {
    const { editor, container } = mountEditor();
    try {
      editor.commands.insertContent({ type: 'text', text: 'Meeting on ' });
      insertDateAtCaret(editor, '2026-12-07');
      expect(editor.state.doc.textContent).toBe('Meeting on 2026-12-07');
    } finally {
      editor.destroy();
      container.remove();
    }
  });

  test('inside an action item a date becomes the due date', () => {
    const { editor, container } = mountEditor();
    try {
      editor.commands.toggleTaskList();
      editor.commands.insertContent({ type: 'text', text: 'Send notes @bob' });
      expect(dateTextFor(editor.state, '2026-12-07')).toBe(' due: 2026-12-07');
      insertDateAtCaret(editor, '2026-12-07');
      expect(editor.state.doc.textContent).toBe('Send notes @bob due: 2026-12-07');
    } finally {
      editor.destroy();
      container.remove();
    }
  });

  test('after a typed "due: " only the date is added, and the picker trigger sees it', () => {
    const { editor, container } = mountEditor();
    try {
      editor.commands.toggleTaskList();
      editor.commands.insertContent({ type: 'text', text: 'Send notes due: ' });
      expect(endsWithDuePrefix(editor.state)).toBe(true);
      expect(dateTextFor(editor.state, '2026-12-07')).toBe('2026-12-07');
    } finally {
      editor.destroy();
      container.remove();
    }
  });

  test('"due: " in a plain paragraph does not open the picker', () => {
    const { editor, container } = mountEditor();
    try {
      editor.commands.insertContent({ type: 'text', text: 'The report is due: ' });
      expect(endsWithDuePrefix(editor.state)).toBe(false);
    } finally {
      editor.destroy();
      container.remove();
    }
  });

  test('the picker inserts the chosen date', async () => {
    const { editor, container } = mountEditor();
    try {
      render(<DateInsertPopover />);
      editor.commands.insertContent({ type: 'text', text: 'On ' });
      openDatePickerForEditor({ editor });
      const input = await waitFor(() => screen.getByLabelText('Date'));
      fireEvent.change(input, { target: { value: '2027-01-15' } });
      fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
      expect(editor.state.doc.textContent).toBe('On 2027-01-15');
    } finally {
      editor.destroy();
      container.remove();
    }
  });
});
