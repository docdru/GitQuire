// @vitest-environment jsdom

import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const clipboardWrites: string[] = [];
const toastSuccess = vi.fn();
const toastError = vi.fn();

vi.doMock('sonner', () => ({ toast: { success: toastSuccess, error: toastError } }));
vi.doMock('../lib/share/clipboard-adapter', () => ({
  scheduleClipboardWrite: (text: string) => {
    clipboardWrites.push(text);
    return Promise.resolve();
  },
}));

const { HeadingAnchors } = await import('../editor/extensions/heading-anchors');
const { setEditorDocName } = await import('../editor/extensions/doc-context');
const { headingLinkUrl } = await import('./heading-link-button');

let editor: Editor | null = null;

function mount(content: string, docName: string | null = 'guides/setup'): Editor {
  const element = document.createElement('div');
  document.body.appendChild(element);
  editor = new Editor({ element, extensions: [StarterKit, HeadingAnchors], content });
  setEditorDocName(editor, docName);
  return editor;
}

function linkButtons(): HTMLButtonElement[] {
  return Array.from(
    editor?.view.dom.querySelectorAll<HTMLButtonElement>('button[data-heading-link]') ?? [],
  );
}

beforeEach(() => {
  clipboardWrites.length = 0;
  toastSuccess.mockReset();
  toastError.mockReset();
  window.history.replaceState(null, '', '/?wiki=team#/elsewhere');
});

afterEach(() => {
  editor?.destroy();
  editor = null;
  document.body.innerHTML = '';
});

describe('heading link button', () => {
  test('each heading gets a copy-link button carrying its slug, duplicates disambiguated', () => {
    mount('<h1>Install</h1><p>text</p><h2>Run it</h2><h2>Install</h2>');
    expect(linkButtons().map((b) => b.dataset.headingLink)).toEqual([
      'install',
      'run-it',
      'install-1',
    ]);
  });

  test('the button adds no text to the heading and stays out of its accessible name', () => {
    mount('<h2>Run it</h2>');
    expect(editor?.view.dom.querySelector('h2')?.textContent).toBe('Run it');
    expect(editor?.getText()).toBe('Run it');
    expect(linkButtons()[0]?.getAttribute('aria-hidden')).toBe('true');
    expect(linkButtons()[0]?.tabIndex).toBe(-1);
  });

  test('an empty heading gets no button', () => {
    mount('<h2></h2><h2>Next</h2>');
    expect(linkButtons().map((b) => b.dataset.headingLink)).toEqual(['next']);
  });

  test('clicking copies the full address of the heading', async () => {
    mount('<h1>Install</h1><h2>Run it</h2>');
    linkButtons()[1]?.click();
    await Promise.resolve();
    expect(clipboardWrites).toEqual([`${window.location.origin}/?wiki=team#/guides/setup#run-it`]);
    expect(toastSuccess).toHaveBeenCalledTimes(1);
  });

  test('a click without a known page copies nothing', async () => {
    mount('<h1>Install</h1>', null);
    linkButtons()[0]?.click();
    await Promise.resolve();
    expect(clipboardWrites).toEqual([]);
  });

  test('the address encodes page and heading', () => {
    expect(headingLinkUrl('notes/a b', 'über-uns')).toBe(
      `${window.location.origin}/?wiki=team#/notes/a%20b#%C3%BCber-uns`,
    );
  });

  test('the button follows the heading text as it changes', () => {
    mount('<h2>Run it</h2>');
    editor?.commands.setTextSelection(7);
    editor?.commands.insertContent(' now');
    expect(linkButtons().map((b) => b.dataset.headingLink)).toEqual(['run-it-now']);
  });
});
