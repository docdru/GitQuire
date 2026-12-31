// @vitest-environment jsdom

import { MarkdownManager, sharedExtensions } from '@gitquire/core';
import { Editor } from '@tiptap/core';
import Collaboration from '@tiptap/extension-collaboration';
import { TextSelection } from '@tiptap/pm/state';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { readUndoManager } from '../editor/editor-rig.test-helper';
import { setEditorDocName } from '../editor/extensions/doc-context';
import { TitleEdits } from './title-edits';
import { onTitleSettled, type SettledTitle } from './title-settled';

const markdown = new MarkdownManager({ extensions: sharedExtensions });

let editors: Editor[] = [];
let settledTitles: SettledTitle[] = [];
let stopListening = () => {};

function open(ydoc: Y.Doc, extensions = [...sharedExtensions, TitleEdits]): Editor {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: [...extensions, Collaboration.configure({ document: ydoc })],
  });
  editors.push(editor);
  return editor;
}

async function mount(source: string, ydoc = new Y.Doc()): Promise<Editor> {
  const editor = open(ydoc);
  setEditorDocName(editor, 'notes/plan');
  editor.commands.setContent(markdown.parse(source));
  editor.view.dispatch(
    editor.state.tr.setSelection(
      TextSelection.create(editor.state.doc, editor.state.doc.content.size - 1),
    ),
  );
  await settle();
  readUndoManager(editor)?.clear();
  settledTitles = [];
  return editor;
}

function headingRange(editor: Editor, text: string): { from: number; to: number } {
  let range: { from: number; to: number } | undefined;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'heading' && node.textContent === text) {
      range = { from: pos + 1, to: pos + node.nodeSize - 1 };
    }
  });
  if (range === undefined) throw new Error(`no heading ${text}`);
  return range;
}

function typeAt(editor: Editor, pos: number, text: string): void {
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)));
  for (const ch of text) editor.view.dispatch(editor.state.tr.insertText(ch));
}

function leaveTitle(editor: Editor): void {
  editor.view.dispatch(
    editor.state.tr.setSelection(
      TextSelection.create(editor.state.doc, editor.state.doc.content.size - 1),
    ),
  );
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  settledTitles = [];
  stopListening = onTitleSettled((settled) => settledTitles.push(settled));
});

afterEach(() => {
  stopListening();
  for (const editor of editors) editor.destroy();
  editors = [];
  document.body.innerHTML = '';
});

describe('editing the title in the visual editor', () => {
  test('waits while the cursor is in the title, then reports it once', async () => {
    const editor = await mount('# Plan\n\ntext\n');
    typeAt(editor, headingRange(editor, 'Plan').to, ' B');
    await settle();
    expect(settledTitles).toEqual([]);

    leaveTitle(editor);
    await settle();
    expect(settledTitles).toEqual([
      { docName: 'notes/plan', title: 'Plan B', previousTitle: 'Plan', hasTitleProperty: false },
    ]);

    typeAt(editor, editor.state.doc.content.size - 1, ' more');
    await settle();
    expect(settledTitles).toHaveLength(1);
  });

  test('leaving the editor counts as leaving the title', async () => {
    const editor = await mount('# Plan\n\ntext\n');
    typeAt(editor, headingRange(editor, 'Plan').to, ' B');
    editor.view.dom.dispatchEvent(new FocusEvent('blur'));
    await settle();
    expect(settledTitles.map((settled) => settled.title)).toEqual(['Plan B']);
  });

  test('a title typed into a page without one has no previous title', async () => {
    const editor = await mount('# \n\ntext\n');
    typeAt(editor, headingRange(editor, '').to, 'Kick Off');
    leaveTitle(editor);
    await settle();
    expect(settledTitles).toEqual([
      {
        docName: 'notes/plan',
        title: 'Kick Off',
        previousTitle: undefined,
        hasTitleProperty: false,
      },
    ]);
  });

  test('other headings, an emptied title and a restored title change nothing', async () => {
    const editor = await mount('# Plan\n\n## Part\n\ntext\n');
    typeAt(editor, headingRange(editor, 'Part').to, ' two');
    leaveTitle(editor);
    await settle();

    const title = headingRange(editor, 'Plan');
    editor.view.dispatch(editor.state.tr.delete(title.from, title.to));
    leaveTitle(editor);
    await settle();
    expect(settledTitles).toEqual([]);

    typeAt(editor, headingRange(editor, '').to, 'Plan');
    typeAt(editor, headingRange(editor, 'Plan').to, 's');
    const plural = headingRange(editor, 'Plans');
    editor.view.dispatch(editor.state.tr.delete(plural.to - 1, plural.to));
    expect(settledTitles).toEqual([]);
  });

  test('deleting the title does not make the next heading the title', async () => {
    const editor = await mount('# Plan\n\n# Second\n\ntext\n');
    const title = headingRange(editor, 'Plan');
    editor.view.dispatch(editor.state.tr.delete(title.from - 1, title.to + 1));
    leaveTitle(editor);
    await settle();
    expect(settledTitles).toEqual([]);
  });

  test("another person's title edit is left to them", async () => {
    const ydoc = new Y.Doc();
    const peerDoc = new Y.Doc();
    const editor = await mount('# Plan\n\ntext\n', ydoc);
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(ydoc), 'remote');
    peerDoc.on('update', (update: Uint8Array) => Y.applyUpdate(ydoc, update, 'remote'));
    const peer = open(peerDoc, [...sharedExtensions]);
    typeAt(peer, headingRange(peer, 'Plan').to, ' B');
    leaveTitle(peer);
    await settle();
    expect(headingRange(editor, 'Plan B')).toBeDefined();
    expect(settledTitles).toEqual([]);
  });

  test('undoing a title edit reports the old title', async () => {
    const editor = await mount('# Plan\n\ntext\n');
    typeAt(editor, headingRange(editor, 'Plan').to, ' B');
    leaveTitle(editor);
    await settle();
    settledTitles = [];

    readUndoManager(editor)?.undo();
    leaveTitle(editor);
    await settle();
    expect(settledTitles).toEqual([
      { docName: 'notes/plan', title: 'Plan', previousTitle: 'Plan B', hasTitleProperty: false },
    ]);
  });

  test('says when the page has a title property', async () => {
    const ydoc = new Y.Doc();
    ydoc.getText('source').insert(0, '---\nTitle: Fixed\n---\n\n# Plan\n\ntext\n');
    const editor = await mount('# Plan\n\ntext\n', ydoc);
    typeAt(editor, headingRange(editor, 'Plan').to, ' B');
    leaveTitle(editor);
    await settle();
    expect(settledTitles).toEqual([
      { docName: 'notes/plan', title: 'Plan B', previousTitle: 'Plan', hasTitleProperty: true },
    ]);
  });

  test('a heading further down is not the title', async () => {
    const editor = await mount('[[Another Page]]\n\nnotes\n\n# Quotes\n\ntext\n');
    typeAt(editor, headingRange(editor, 'Quotes').to, ' B');
    leaveTitle(editor);
    await settle();
    expect(settledTitles).toEqual([]);
  });
});
