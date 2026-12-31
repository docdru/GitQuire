// @vitest-environment jsdom

import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { yCollab } from 'y-codemirror.next';
import * as Y from 'yjs';
import { sourceTitleEdits } from './title-edits-source';
import { onTitleSettled, type SettledTitle } from './title-settled';

let view: EditorView | null = null;
let ytext: Y.Text;
let undoManager: Y.UndoManager;
let settledTitles: SettledTitle[] = [];
let stopListening = () => {};

function mount(source: string): EditorView {
  const ydoc = new Y.Doc();
  ytext = ydoc.getText('source');
  ytext.insert(0, source);
  undoManager = new Y.UndoManager(ytext);
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  view = new EditorView({
    parent,
    state: EditorState.create({
      doc: source,
      extensions: [
        yCollab(ytext, null, { undoManager }),
        sourceTitleEdits({ docName: 'notes/plan', ytext, undoManager }),
      ],
    }),
  });
  return view;
}

function typeAfter(v: EditorView, text: string, typed: string): void {
  const at = v.state.doc.toString().indexOf(text);
  if (at < 0) throw new Error(`no text ${text}`);
  v.dispatch({ selection: EditorSelection.cursor(at + text.length) });
  for (const ch of typed) {
    const { head } = v.state.selection.main;
    v.dispatch({
      changes: { from: head, insert: ch },
      selection: EditorSelection.cursor(head + 1),
    });
  }
}

function moveToEnd(v: EditorView): void {
  v.dispatch({ selection: EditorSelection.cursor(v.state.doc.length) });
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
  view?.destroy();
  view = null;
  stopListening();
  undoManager.destroy();
  document.body.innerHTML = '';
});

describe('editing the title in source mode', () => {
  test('waits while the cursor is on the title line, then reports it', async () => {
    const v = mount('---\nstatus: open\n---\n\n# Plan\n\ntext\n');
    typeAfter(v, '# Plan', ' B');
    await settle();
    expect(settledTitles).toEqual([]);

    moveToEnd(v);
    await settle();
    expect(settledTitles).toEqual([
      { docName: 'notes/plan', title: 'Plan B', previousTitle: 'Plan', hasTitleProperty: false },
    ]);
  });

  test('leaving or closing the editor counts as leaving the title', async () => {
    const v = mount('# Plan\n\ntext\n');
    typeAfter(v, '# Plan', ' B');
    v.contentDOM.dispatchEvent(new FocusEvent('blur'));
    await settle();
    typeAfter(v, '# Plan B', '2');
    v.destroy();
    expect(settledTitles.map((settled) => settled.title)).toEqual(['Plan B', 'Plan B2']);
  });

  test("other headings, code and another person's edit change nothing", async () => {
    const v = mount('# Plan\n\n## Part\n\n```\n# code\n```\n');
    typeAfter(v, '## Part', ' two');
    typeAfter(v, '# code', ' more');
    ytext.doc?.transact(() => ytext.insert('# Plan'.length, ' B'), 'remote');
    moveToEnd(v);
    await settle();
    expect(v.state.doc.toString()).toContain('# Plan B\n');
    expect(settledTitles).toEqual([]);
  });

  test('deleting the title line does not make the next heading the title', async () => {
    const v = mount('# Plan\n\n# Second\n\ntext\n');
    v.dispatch({ changes: { from: 0, to: '# Plan\n\n'.length } });
    moveToEnd(v);
    await settle();
    expect(settledTitles).toEqual([]);
  });

  test('undoing a title edit reports the old title', async () => {
    const v = mount('# Plan\n\ntext\n');
    typeAfter(v, '# Plan', ' B');
    moveToEnd(v);
    await settle();
    settledTitles = [];
    undoManager.undo();
    moveToEnd(v);
    await settle();
    expect(settledTitles).toEqual([
      { docName: 'notes/plan', title: 'Plan', previousTitle: 'Plan B', hasTitleProperty: false },
    ]);
  });

  test('says when the page has a title property', async () => {
    const v = mount('---\nTitle: Fixed\n---\n\n# Plan\n\ntext\n');
    typeAfter(v, '# Plan', ' B');
    moveToEnd(v);
    await settle();
    expect(settledTitles).toEqual([
      { docName: 'notes/plan', title: 'Plan B', previousTitle: 'Plan', hasTitleProperty: true },
    ]);
  });

  test('a heading further down is not the title', async () => {
    const v = mount('---\ntype: book\n---\n[[Another Page]]\n\nnotes\n\n# Quotes\n\ntext\n');
    typeAfter(v, '# Quotes', ' B');
    moveToEnd(v);
    await settle();
    expect(settledTitles).toEqual([]);
  });
});
