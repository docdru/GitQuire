// @vitest-environment jsdom

import { type HeadingSlugChange, MarkdownManager, sharedExtensions } from '@gitquire/core';
import { Editor } from '@tiptap/core';
import Collaboration from '@tiptap/extension-collaboration';
import { TextSelection } from '@tiptap/pm/state';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { readUndoManager } from '../editor/editor-rig.test-helper';
import { setEditorDocName } from '../editor/extensions/doc-context';
import { __resetPageListCacheForTests } from '../editor/page-list-cache';
import { HeadingRename, rewriteLinksOnPage } from './heading-rename';

const markdown = new MarkdownManager({ extensions: sharedExtensions });

let editor: Editor | null = null;
let peer: Editor | null = null;
let sent: Array<{ docName: string; renames: readonly HeadingSlugChange[] }> = [];

async function mount(source: string): Promise<Editor> {
  const element = document.createElement('div');
  document.body.appendChild(element);
  editor = new Editor({
    element,
    extensions: [
      ...sharedExtensions,
      HeadingRename.configure({
        send: async (docName, renames) => {
          sent.push({ docName, renames });
        },
      }),
    ],
  });
  setEditorDocName(editor, 'guides/setup');
  editor.commands.setContent(markdown.parse(source));
  await settle();
  return editor;
}

async function mountShared(source: string, ydoc: Y.Doc): Promise<Editor> {
  const element = document.createElement('div');
  document.body.appendChild(element);
  editor = new Editor({
    element,
    extensions: [
      ...sharedExtensions,
      Collaboration.configure({ document: ydoc }),
      HeadingRename.configure({
        send: async (docName, renames) => {
          sent.push({ docName, renames });
        },
      }),
    ],
  });
  setEditorDocName(editor, 'guides/setup');
  editor.commands.setContent(markdown.parse(source));
  await settle();
  readUndoManager(editor)?.clear();
  sent = [];
  return editor;
}

function mountPeer(ydoc: Y.Doc): Editor {
  const element = document.createElement('div');
  document.body.appendChild(element);
  peer = new Editor({
    element,
    extensions: [...sharedExtensions, Collaboration.configure({ document: ydoc })],
  });
  return peer;
}

function linkPeers(a: Y.Doc, b: Y.Doc): void {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a), 'remote');
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b), 'remote');
  a.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'remote') Y.applyUpdate(b, update, 'remote');
  });
  b.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'remote') Y.applyUpdate(a, update, 'remote');
  });
}

function headingEnd(e: Editor, text: string): number {
  let end = -1;
  e.state.doc.descendants((node, pos) => {
    if (node.type.name === 'heading' && node.textContent === text) end = pos + node.nodeSize - 1;
  });
  if (end < 0) throw new Error(`no heading ${text}`);
  return end;
}

function typeAt(e: Editor, pos: number, text: string): void {
  e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, pos)));
  for (const ch of text) e.view.dispatch(e.state.tr.insertText(ch));
}

function moveToEnd(e: Editor): void {
  e.view.dispatch(
    e.state.tr.setSelection(TextSelection.create(e.state.doc, e.state.doc.content.size - 1)),
  );
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function saved(e: Editor): string {
  return markdown.serialize(e.getJSON());
}

beforeEach(() => {
  sent = [];
  __resetPageListCacheForTests();
});

afterEach(() => {
  editor?.destroy();
  editor = null;
  peer?.destroy();
  peer = null;
  document.body.innerHTML = '';
});

describe('renaming a heading', () => {
  test('waits while the cursor is in the heading, then updates links once it leaves', async () => {
    const e = await mount(
      '## Install\n\nSee [[#install]], [[#Install|here]] and [there](#install).\n',
    );
    typeAt(e, headingEnd(e, 'Install'), ' it');
    await settle();
    expect(sent).toEqual([]);

    moveToEnd(e);
    await settle();
    expect(sent).toEqual([
      {
        docName: 'guides/setup',
        renames: [{ fromSlug: 'install', toSlug: 'install-it', toText: 'Install it' }],
      },
    ]);
    expect(saved(e)).toBe(
      '## Install it\n\nSee [[#install-it]], [[#Install it|here]] and [there](#install-it).\n',
    );
  });

  test('leaving the editor counts as leaving the heading', async () => {
    const e = await mount('## Install\n\ntext\n');
    typeAt(e, headingEnd(e, 'Install'), 'er');
    e.view.dom.dispatchEvent(new FocusEvent('blur'));
    await settle();
    expect(sent.map((s) => s.renames)).toEqual([
      [{ fromSlug: 'install', toSlug: 'installer', toText: 'Installer' }],
    ]);
  });

  test('splitting a heading with Enter is not a rename', async () => {
    const e = await mount('## Install the app\n\nSee [[#install-the-app]].\n');
    const at = headingEnd(e, 'Install the app') - ' the app'.length;
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, at)));
    e.commands.splitBlock();
    moveToEnd(e);
    await settle();
    expect(sent).toEqual([]);
    expect(saved(e)).toContain('[[#install-the-app]]');
  });

  test('a heading typed from scratch is not a rename', async () => {
    const e = await mount('## Install\n\ntext\n');
    e.commands.insertContentAt(e.state.doc.content.size, { type: 'heading', attrs: { level: 2 } });
    typeAt(e, e.state.doc.content.size - 1, 'New part');
    moveToEnd(e);
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 1)));
    await settle();
    expect(sent).toEqual([]);
  });

  test('edits that arrive from someone else are not reported again from here', async () => {
    const e = await mount('## Install\n\ntext\n');
    const tr = e.state.tr.insertText(' it', headingEnd(e, 'Install'));
    tr.setMeta(ySyncPluginKey, { isChangeOrigin: true });
    e.view.dispatch(tr);
    moveToEnd(e);
    await settle();
    expect(sent).toEqual([]);
  });

  test('a rename made in source mode reaches this editor through Y and is left to source mode', async () => {
    const e = await mount('## Install\n\nSee [[#install]].\n');
    e.view.dispatch(
      e.state.tr.setSelection(TextSelection.create(e.state.doc, headingEnd(e, 'Install'))),
    );
    const tr = e.state.tr.insertText(' it', headingEnd(e, 'Install'));
    tr.setMeta(ySyncPluginKey, { isChangeOrigin: true, isUndoRedoOperation: false });
    e.view.dispatch(tr);
    moveToEnd(e);
    e.view.dom.dispatchEvent(new FocusEvent('blur'));
    await settle();
    expect(sent).toEqual([]);
    expect(saved(e)).toBe('## Install it\n\nSee [[#install]].\n');
  });

  test('a new duplicate above shifts the old heading’s slug, and links follow it', async () => {
    const e = await mount('## Intro\n\nSee [[#intro]].\n');
    e.commands.insertContentAt(0, {
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: 'Intro' }],
    });
    moveToEnd(e);
    await settle();
    expect(sent.map((s) => s.renames)).toEqual([
      [{ fromSlug: 'intro', toSlug: 'intro-1', toText: 'Intro' }],
    ]);
    expect(saved(e)).toBe('## Intro\n\n## Intro\n\nSee [[#intro-1]].\n');
  });

  test('typing back to the old text sends nothing', async () => {
    const e = await mount('## Install\n\ntext\n');
    const end = headingEnd(e, 'Install');
    typeAt(e, end, 'x');
    e.view.dispatch(e.state.tr.delete(end, end + 1));
    moveToEnd(e);
    await settle();
    expect(sent).toEqual([]);
  });
});

describe('undo and redo of a heading rename', () => {
  test('undo sends the reverse rename once and links follow; redo sends it forward again', async () => {
    const e = await mountShared('## Install\n\nSee [[#install]].\n', new Y.Doc());
    typeAt(e, headingEnd(e, 'Install'), ' it');
    moveToEnd(e);
    await settle();
    readUndoManager(e)?.stopCapturing();
    expect(saved(e)).toBe('## Install it\n\nSee [[#install-it]].\n');
    sent = [];

    e.commands.undo();
    await settle();
    expect(saved(e)).toBe('## Install\n\nSee [[#install]].\n');
    expect(sent).toEqual([
      {
        docName: 'guides/setup',
        renames: [{ fromSlug: 'install-it', toSlug: 'install', toText: 'Install' }],
      },
    ]);
    moveToEnd(e);
    await settle();
    expect(sent).toHaveLength(1);

    e.commands.redo();
    await settle();
    expect(saved(e)).toBe('## Install it\n\nSee [[#install-it]].\n');
    expect(sent.map((s) => s.renames)).toEqual([
      [{ fromSlug: 'install-it', toSlug: 'install', toText: 'Install' }],
      [{ fromSlug: 'install', toSlug: 'install-it', toText: 'Install it' }],
    ]);
  });

  test('undo while another heading is still being renamed sends only the undone rename', async () => {
    const e = await mountShared('## Install\n\n## Usage\n\ntext\n', new Y.Doc());
    typeAt(e, headingEnd(e, 'Install'), ' it');
    moveToEnd(e);
    await settle();
    readUndoManager(e)?.stopCapturing();
    sent = [];

    const usageEnd = headingEnd(e, 'Usage');
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, usageEnd)));
    e.view.dispatch(e.state.tr.insertText(' no').setMeta('addToHistory', false));
    e.commands.undo();
    e.view.dispatch(
      e.state.tr.setSelection(TextSelection.create(e.state.doc, headingEnd(e, 'Usage no'))),
    );
    await settle();
    expect(saved(e)).toBe('## Install\n\n## Usage no\n\ntext\n');
    expect(sent.map((s) => s.renames)).toEqual([
      [{ fromSlug: 'install-it', toSlug: 'install', toText: 'Install' }],
    ]);

    e.view.dispatch(e.state.tr.insertText('w'));
    moveToEnd(e);
    await settle();
    expect(sent.map((s) => s.renames)).toEqual([
      [{ fromSlug: 'install-it', toSlug: 'install', toText: 'Install' }],
      [{ fromSlug: 'usage', toSlug: 'usage-now', toText: 'Usage now' }],
    ]);
  });

  test('undoing a rename that was never sent sends nothing', async () => {
    const e = await mountShared('## Install\n\nSee [[#install]].\n', new Y.Doc());
    typeAt(e, headingEnd(e, 'Install'), ' it');
    await settle();
    expect(sent).toEqual([]);

    e.commands.undo();
    moveToEnd(e);
    await settle();
    expect(saved(e)).toBe('## Install\n\nSee [[#install]].\n');
    expect(sent).toEqual([]);
  });

  test('undoing an edit outside any heading sends nothing', async () => {
    const e = await mountShared('## Install\n\ntext\n', new Y.Doc());
    typeAt(e, e.state.doc.content.size - 1, ' more');
    readUndoManager(e)?.stopCapturing();
    e.commands.undo();
    await settle();
    expect(saved(e)).toBe('## Install\n\ntext\n');
    expect(sent).toEqual([]);
  });

  test('a heading renamed by someone else arrives without sending anything', async () => {
    const local = new Y.Doc();
    const remote = new Y.Doc();
    const e = await mountShared('## Install\n\ntext\n', local);
    const other = mountPeer(remote);
    linkPeers(local, remote);
    expect(other.getText()).toContain('Install');

    typeAt(other, headingEnd(other, 'Install'), ' it');
    await settle();
    expect(saved(e)).toBe('## Install it\n\ntext\n');
    expect(sent).toEqual([]);
  });

  test('undo after someone else renamed the heading again sends from their slug', async () => {
    const local = new Y.Doc();
    const remote = new Y.Doc();
    const e = await mountShared('## Install\n\ntext\n', local);
    const other = mountPeer(remote);
    linkPeers(local, remote);

    typeAt(e, headingEnd(e, 'Install'), ' it');
    moveToEnd(e);
    await settle();
    readUndoManager(e)?.stopCapturing();
    typeAt(other, headingEnd(other, 'Install it'), ' now');
    await settle();
    expect(saved(e)).toBe('## Install it now\n\ntext\n');
    sent = [];

    e.commands.undo();
    await settle();
    expect(saved(e)).toBe('## Install now\n\ntext\n');
    expect(sent.map((s) => s.renames)).toEqual([
      [{ fromSlug: 'install-it-now', toSlug: 'install-now', toText: 'Install now' }],
    ]);
  });
});

describe('rewriteLinksOnPage', () => {
  test('stays out of the undo history, so undo reverts the heading itself', async () => {
    const e = await mount('## Install\n\nSee [[#install]].\n');
    const tr = rewriteLinksOnPage(e.state, 'guides/setup', [
      { fromSlug: 'install', toSlug: 'setup', toText: 'Setup' },
    ]);
    expect(tr?.getMeta('addToHistory')).toBe(false);
  });

  test('a text link whose heading only gained a duplicate suffix takes the new slug', async () => {
    const e = await mount('## Intro\n\nSee [[#Intro]].\n');
    const tr = rewriteLinksOnPage(e.state, 'guides/setup', [
      { fromSlug: 'intro', toSlug: 'intro-1', toText: 'Intro' },
    ]);
    expect(tr).not.toBeNull();
    e.view.dispatch(tr as NonNullable<typeof tr>);
    expect(saved(e)).toContain('[[#intro-1]]');
  });

  test('nothing to change gives no transaction', async () => {
    const e = await mount('## Intro\n\nSee [[#faq]].\n');
    expect(
      rewriteLinksOnPage(e.state, 'guides/setup', [
        { fromSlug: 'intro', toSlug: 'intro-1', toText: 'Intro' },
      ]),
    ).toBeNull();
  });
});
