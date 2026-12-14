// @vitest-environment jsdom

import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
  sharedExtensions as coreExtensions,
  type HeadingSlugChange,
  MarkdownManager,
} from '@gitquire/core';
import { setupServerObservers } from '@gitquire/server';
import { Editor, getSchema } from '@tiptap/core';
import Collaboration from '@tiptap/extension-collaboration';
import { TextSelection, type Transaction } from '@tiptap/pm/state';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { afterEach, describe, expect, test } from 'vitest';
import { yCollab } from 'y-codemirror.next';
import * as Y from 'yjs';
import { setEditorDocName } from '../editor/extensions/doc-context';
import { HeadingRename } from './heading-rename';
import { sourceHeadingRename } from './heading-rename-source';

const DOC_NAME = 'guides/setup';

interface YSyncMeta {
  isChangeOrigin?: boolean;
  isUndoRedoOperation?: boolean;
}

interface Pair {
  client: Y.Doc;
  ytext: Y.Text;
  editor: Editor;
  source: EditorView;
  sourceUndo: Y.UndoManager;
  sentBySource: HeadingSlugChange[][];
  sentByVisual: HeadingSlugChange[][];
  visualMetas: YSyncMeta[];
}

const cleanups: Array<() => void> = [];

function pair(markdown: string): Pair {
  const server = new Y.Doc();
  const stopObservers = setupServerObservers({
    doc: server,
    xmlFragment: server.getXmlFragment('default'),
    ytext: server.getText('source'),
    mdManager: new MarkdownManager({ extensions: coreExtensions }),
    schema: getSchema(coreExtensions),
  });
  server.transact(() => server.getText('source').insert(0, markdown), { source: 'seed' });

  const client = new Y.Doc();
  const fromServer = { provider: 'server' };
  const fromClient = { connection: 'client' };
  Y.applyUpdate(client, Y.encodeStateAsUpdate(server), fromServer);
  const toClient = (update: Uint8Array, origin: unknown) => {
    if (origin !== fromClient) Y.applyUpdate(client, update, fromServer);
  };
  const toServer = (update: Uint8Array, origin: unknown) => {
    if (origin !== fromServer) Y.applyUpdate(server, update, fromClient);
  };
  server.on('update', toClient);
  client.on('update', toServer);

  const sentByVisual: HeadingSlugChange[][] = [];
  const visualMetas: YSyncMeta[] = [];
  const visualHost = document.createElement('div');
  document.body.appendChild(visualHost);
  const editor = new Editor({
    element: visualHost,
    extensions: [
      ...coreExtensions,
      Collaboration.configure({ document: client }),
      HeadingRename.configure({
        send: async (_docName, renames) => {
          sentByVisual.push([...renames]);
        },
      }),
    ],
  });
  setEditorDocName(editor, DOC_NAME);
  editor.on('transaction', ({ transaction }: { transaction: Transaction }) => {
    const meta = transaction.getMeta(ySyncPluginKey) as YSyncMeta | undefined;
    if (meta?.isChangeOrigin) visualMetas.push(meta);
  });

  const ytext = client.getText('source');
  const sourceUndo = new Y.UndoManager(ytext);
  const sentBySource: HeadingSlugChange[][] = [];
  const sourceHost = document.createElement('div');
  document.body.appendChild(sourceHost);
  const source = new EditorView({
    parent: sourceHost,
    state: EditorState.create({
      doc: ytext.toString(),
      extensions: [
        yCollab(ytext, null, { undoManager: sourceUndo }),
        sourceHeadingRename({
          docName: DOC_NAME,
          ytext,
          undoManager: sourceUndo,
          send: async (_docName, renames) => {
            sentBySource.push([...renames]);
          },
        }),
      ],
    }),
  });

  cleanups.push(() => {
    source.destroy();
    sourceUndo.destroy();
    editor.destroy();
    server.off('update', toClient);
    client.off('update', toServer);
    stopObservers();
    client.destroy();
    server.destroy();
  });
  return { client, ytext, editor, source, sourceUndo, sentBySource, sentByVisual, visualMetas };
}

function headings(editor: Editor): string[] {
  const texts: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'heading') texts.push(node.textContent);
    return node.type.name !== 'heading';
  });
  return texts;
}

function headingEnd(editor: Editor, text: string): number {
  let end = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'heading' && node.textContent === text) end = pos + node.nodeSize - 1;
  });
  if (end < 0) throw new Error(`no heading ${text}`);
  return end;
}

function typeInSource(view: EditorView, pos: number, text: string): void {
  view.dispatch({ selection: EditorSelection.cursor(pos) });
  for (const ch of text) {
    const at = view.state.selection.main.head;
    view.dispatch({ changes: { from: at, insert: ch }, selection: EditorSelection.cursor(at + 1) });
  }
}

function sourceCursorToEnd(view: EditorView): void {
  view.dispatch({ selection: EditorSelection.cursor(view.state.doc.length) });
}

function visualCursorToEnd(editor: Editor): void {
  editor.view.dispatch(
    editor.state.tr.setSelection(
      TextSelection.create(editor.state.doc, editor.state.doc.content.size - 1),
    ),
  );
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  document.body.innerHTML = '';
});

describe('one page open in source mode and in the cached visual editor', () => {
  test('undo in source mode is sent once, by source mode only', async () => {
    const p = pair('## Install\n\ntext\n');
    await tick();
    expect(headings(p.editor)).toEqual(['Install']);

    typeInSource(p.source, '## Install'.length, ' it');
    sourceCursorToEnd(p.source);
    await tick();
    expect(p.sentBySource).toEqual([
      [{ fromSlug: 'install', toSlug: 'install-it', toText: 'Install it' }],
    ]);
    expect(headings(p.editor)).toEqual(['Install it']);

    p.sentBySource.length = 0;
    p.visualMetas.length = 0;
    p.sourceUndo.undo();
    sourceCursorToEnd(p.source);
    visualCursorToEnd(p.editor);
    p.editor.view.dom.dispatchEvent(new FocusEvent('blur'));
    await tick();

    expect(p.ytext.toString()).toBe('## Install\n\ntext\n');
    expect(headings(p.editor)).toEqual(['Install']);
    expect(p.sentBySource).toEqual([
      [{ fromSlug: 'install-it', toSlug: 'install', toText: 'Install' }],
    ]);
    expect(p.visualMetas.length).toBeGreaterThan(0);
    expect(p.visualMetas.every((meta) => meta.isUndoRedoOperation === false)).toBe(true);
    expect(p.sentByVisual).toEqual([]);
  });

  test('only the visual editor’s own undo is flagged as an undo there, and source mode stays out', async () => {
    const p = pair('## Install\n\ntext\n');
    await tick();

    p.editor.view.dispatch(
      p.editor.state.tr.setSelection(
        TextSelection.create(p.editor.state.doc, headingEnd(p.editor, 'Install')),
      ),
    );
    p.editor.view.dispatch(p.editor.state.tr.insertText(' it'));
    visualCursorToEnd(p.editor);
    await tick();
    expect(p.sentByVisual).toEqual([
      [{ fromSlug: 'install', toSlug: 'install-it', toText: 'Install it' }],
    ]);
    expect(p.ytext.toString()).toBe('## Install it\n\ntext\n');

    p.visualMetas.length = 0;
    p.editor.commands.undo();
    visualCursorToEnd(p.editor);
    sourceCursorToEnd(p.source);
    await tick();

    expect(headings(p.editor)).toEqual(['Install']);
    expect(p.ytext.toString()).toBe('## Install\n\ntext\n');
    expect(p.visualMetas[0]).toEqual({ isChangeOrigin: true, isUndoRedoOperation: true });
    expect(p.sentBySource).toEqual([]);
  });
});
