import { sharedExtensions } from '@gitquire/core';
import { Editor } from '@tiptap/core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { installDomGlobals } from '../editor/walk-currency-test-harness';
import { insertSlashTrigger, slashTriggerText } from './insert-block';

describe('slashTriggerText', () => {
  test('types a bare slash at the start of a line or after a space', () => {
    expect(slashTriggerText('')).toBe('/');
    expect(slashTriggerText('Hello ')).toBe('/');
  });

  test('adds a space after a word so the menu can open', () => {
    expect(slashTriggerText('Hello')).toBe(' /');
  });
});

describe('insertSlashTrigger', () => {
  let restore: (() => void) | null = null;
  beforeAll(() => {
    restore = installDomGlobals();
  });
  afterAll(() => restore?.());

  test('keeps selected text and types the slash after it', () => {
    const editor = new Editor({
      extensions: sharedExtensions,
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello world' }] }],
      },
    });
    editor.commands.setTextSelection({ from: 1, to: 6 });
    insertSlashTrigger(editor);
    expect(editor.state.doc.textContent).toBe('Hello / world');
    editor.destroy();
  });
});
