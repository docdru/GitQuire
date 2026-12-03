import { MarkdownManager, sharedExtensions } from '@gitquire/core';
import { Editor, type JSONContent } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { installDomGlobals } from '../walk-currency-test-harness';

vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>();
  return { ...actual, toast: { error: vi.fn() } };
});

const mdManager = new MarkdownManager({ extensions: sharedExtensions });

let createHandlePaste: typeof import('./handle-paste').createHandlePaste;
let restoreDomGlobals: (() => void) | null = null;
const editors: Editor[] = [];

beforeAll(async () => {
  restoreDomGlobals = installDomGlobals();
  const emptyRect = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
  const proto = (globalThis as unknown as { Element: typeof Element }).Element.prototype;
  const rangeProto = (globalThis as unknown as { Range: typeof Range }).Range.prototype;
  for (const target of [proto, rangeProto] as unknown as Record<string, unknown>[]) {
    target.getClientRects = () => [emptyRect];
    target.getBoundingClientRect = () => emptyRect;
  }
  ({ createHandlePaste } = await import('./handle-paste'));
});

afterAll(() => {
  restoreDomGlobals?.();
  restoreDomGlobals = null;
});

afterEach(() => {
  while (editors.length > 0) editors.pop()?.destroy();
});

const TOGGLE_DOC: JSONContent = {
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
    {
      type: 'jsxComponent',
      attrs: {
        componentName: 'Toggle',
        kind: 'element',
        attributes: [],
        sourceRaw: '',
        sourceDirty: true,
        props: { title: 'Toggle' },
      },
      content: [{ type: 'paragraph' }],
    },
    { type: 'paragraph', content: [{ type: 'text', text: 'after' }] },
  ],
};

function mountEditor(): Editor {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const editor = new Editor({
    element: host,
    content: TOGGLE_DOC,
    extensions: [...sharedExtensions],
  });
  editors.push(editor);
  return editor;
}

function togglePos(doc: ProseMirrorNode): number {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.type.name === 'jsxComponent') found = pos;
    return true;
  });
  if (found < 0) throw new Error('toggle not found');
  return found;
}

function placeVisibleCaret(editor: Editor, pos: number): void {
  const { node, offset } = editor.view.domAtPos(pos);
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function pasteMarkdown(editor: Editor, md: string): boolean {
  const event = {
    clipboardData: {
      types: ['text/plain'],
      getData: (k: string) => (k === 'text/plain' ? md : ''),
    },
  } as unknown as ClipboardEvent;
  return createHandlePaste({ mdManager })(editor.view, event);
}

function toggleBodyText(doc: ProseMirrorNode): string[] {
  const toggle = doc.nodeAt(togglePos(doc));
  const texts: string[] = [];
  toggle?.forEach((child) => {
    texts.push(child.textContent);
  });
  return texts;
}

describe('paste uses the visible caret when the editor selection is stale', () => {
  test('a selected empty toggle with the caret in its body keeps the pasted blocks inside', () => {
    const editor = mountEditor();
    const pos = togglePos(editor.state.doc);
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
    placeVisibleCaret(editor, pos + 2);

    expect(pasteMarkdown(editor, '# First line\n\nSecond line')).toBe(true);

    expect(toggleBodyText(editor.state.doc)).toEqual(['First line', 'Second line']);
    expect(editor.state.doc.childCount).toBe(3);
    expect(editor.state.doc.lastChild?.textContent).toBe('after');
  });

  test('a caret left after the toggle while the visible caret is in its body pastes inside', () => {
    const editor = mountEditor();
    const pos = togglePos(editor.state.doc);
    const afterPara = pos + (editor.state.doc.nodeAt(pos)?.nodeSize ?? 0) + 1;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, afterPara)),
    );
    placeVisibleCaret(editor, pos + 2);

    expect(pasteMarkdown(editor, '# One\n\nTwo')).toBe(true);

    expect(toggleBodyText(editor.state.doc)).toEqual(['One', 'Two']);
    expect(editor.state.doc.lastChild?.textContent).toBe('after');
  });

  test('a caret already in the same block is left as it is', () => {
    const editor = mountEditor();
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 4)));
    placeVisibleCaret(editor, 2);

    expect(pasteMarkdown(editor, 'X')).toBe(true);

    expect(editor.state.doc.firstChild?.textContent).toBe('befXore');
  });

  test('a toggle selected with a range in the page still has its paste replace the block', () => {
    const editor = mountEditor();
    const pos = togglePos(editor.state.doc);
    const size = editor.state.doc.nodeAt(pos)?.nodeSize ?? 0;
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
    const start = editor.view.domAtPos(pos);
    const end = editor.view.domAtPos(pos + size);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);

    expect(pasteMarkdown(editor, 'Pasted')).toBe(true);

    const texts: string[] = [];
    editor.state.doc.forEach((child) => {
      texts.push(`${child.type.name}:${child.textContent}`);
    });
    expect(texts).toEqual(['paragraph:before', 'paragraph:Pasted', 'paragraph:after']);
  });

  test('a selected toggle with the visible caret outside it is not moved there', () => {
    const editor = mountEditor();
    const pos = togglePos(editor.state.doc);
    const size = editor.state.doc.nodeAt(pos)?.nodeSize ?? 0;
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
    placeVisibleCaret(editor, pos + size + 2);

    expect(pasteMarkdown(editor, 'Pasted')).toBe(true);

    expect(editor.state.doc.lastChild?.textContent).toBe('after');
    let toggles = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'jsxComponent') toggles += 1;
      return true;
    });
    expect(toggles).toBe(0);
  });
});
