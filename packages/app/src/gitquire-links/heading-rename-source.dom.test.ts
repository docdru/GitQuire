// @vitest-environment jsdom

import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { HeadingSlugChange } from '@gitquire/core/gitquire/heading-renames';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { yCollab } from 'y-codemirror.next';
import * as Y from 'yjs';
import type { SendHeadingRenamesOptions } from './heading-rename';
import { sendHeadingRenames } from './heading-rename';
import { settleSourceHeadingRenames, sourceHeadingRename } from './heading-rename-source';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

interface Sent {
  docName: string;
  renames: readonly HeadingSlugChange[];
  options: SendHeadingRenamesOptions | undefined;
}

let view: EditorView | null = null;
let ydoc: Y.Doc;
let ytext: Y.Text;
let undoManager: Y.UndoManager;
let sent: Sent[] = [];

function mount(source: string): EditorView {
  ydoc = new Y.Doc();
  ytext = ydoc.getText('source');
  ytext.insert(0, source);
  undoManager = new Y.UndoManager(ytext);
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  view = new EditorView({
    parent,
    state: EditorState.create({
      doc: ytext.toString(),
      extensions: [
        yCollab(ytext, null, { undoManager }),
        sourceHeadingRename({
          docName: 'guides/setup',
          ytext,
          undoManager,
          send: async (docName, renames, options) => {
            sent.push({ docName, renames, options });
          },
        }),
      ],
    }),
  });
  return view;
}

function lineEnd(v: EditorView, text: string): number {
  for (let n = 1; n <= v.state.doc.lines; n++) {
    const line = v.state.doc.line(n);
    if (line.text === text) return line.to;
  }
  throw new Error(`no line ${text}`);
}

function typeAt(v: EditorView, pos: number, text: string): void {
  v.dispatch({ selection: EditorSelection.cursor(pos) });
  for (const ch of text) {
    const at = v.state.selection.main.head;
    v.dispatch({ changes: { from: at, insert: ch }, selection: EditorSelection.cursor(at + 1) });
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
  sent = [];
});

afterEach(() => {
  view?.destroy();
  view = null;
  undoManager?.destroy();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('renaming a heading in source mode', () => {
  test('waits while the cursor is on the heading line, then sends once it leaves', async () => {
    const v = mount('## Install\n\nSee [[#install]].\n');
    typeAt(v, lineEnd(v, '## Install'), ' it');
    await settle();
    expect(sent).toEqual([]);

    moveToEnd(v);
    await settle();
    expect(sent).toEqual([
      {
        docName: 'guides/setup',
        renames: [{ fromSlug: 'install', toSlug: 'install-it', toText: 'Install it' }],
        options: { includeSourcePage: true, origin: 'source-mode' },
      },
    ]);
    expect(v.state.doc.toString()).toBe('## Install it\n\nSee [[#install]].\n');
  });

  test('retyping the whole heading line keeps waiting until the cursor leaves', async () => {
    const v = mount('## Install\n\ntext\n');
    const end = lineEnd(v, '## Install');
    v.dispatch({ changes: { from: 0, to: end }, selection: EditorSelection.cursor(0) });
    typeAt(v, 0, '## Setup');
    await settle();
    expect(sent).toEqual([]);

    moveToEnd(v);
    await settle();
    expect(sent.map((s) => s.renames)).toEqual([
      [{ fromSlug: 'install', toSlug: 'setup', toText: 'Setup' }],
    ]);
  });

  test('leaving the editor counts as leaving the heading', async () => {
    const v = mount('## Install\n\ntext\n');
    typeAt(v, lineEnd(v, '## Install'), 'er');
    v.contentDOM.dispatchEvent(new FocusEvent('blur'));
    await settle();
    expect(sent.map((s) => s.renames)).toEqual([
      [{ fromSlug: 'install', toSlug: 'installer', toText: 'Installer' }],
    ]);
  });

  test('a setext heading counts too', async () => {
    const v = mount('Install\n=======\n\ntext\n');
    typeAt(v, lineEnd(v, 'Install'), ' it');
    moveToEnd(v);
    await settle();
    expect(sent.map((s) => s.renames)).toEqual([
      [{ fromSlug: 'install', toSlug: 'install-it', toText: 'Install it' }],
    ]);
  });

  test('edits that arrive from someone else are not sent from here', async () => {
    const v = mount('## Install\n\ntext\n');
    v.dispatch({ selection: EditorSelection.cursor(lineEnd(v, '## Install')) });
    ydoc.transact(() => ytext.insert('## Install'.length, ' it'), 'remote');
    moveToEnd(v);
    await settle();
    expect(v.state.doc.toString()).toBe('## Install it\n\ntext\n');
    expect(sent).toEqual([]);
  });

  test('a remote rename while a local one is pending is not sent again', async () => {
    const v = mount('## Install\n\n## Usage\n\ntext\n');
    typeAt(v, lineEnd(v, '## Install'), ' it');
    ydoc.transact(() => ytext.insert(ytext.toString().indexOf('## Usage') + 8, ' notes'), 'remote');
    moveToEnd(v);
    await settle();
    expect(v.state.doc.toString()).toBe('## Install it\n\n## Usage notes\n\ntext\n');
    expect(sent.map((s) => s.renames)).toEqual([
      [{ fromSlug: 'install', toSlug: 'install-it', toText: 'Install it' }],
    ]);
  });

  test('undo is a local edit, so undoing a rename sends the way back', async () => {
    const v = mount('## Install\n\ntext\n');
    typeAt(v, lineEnd(v, '## Install'), ' it');
    moveToEnd(v);
    await settle();
    sent = [];

    undoManager.undo();
    v.dispatch({ selection: EditorSelection.cursor(v.state.doc.length) });
    await settle();
    expect(v.state.doc.toString()).toBe('## Install\n\ntext\n');
    expect(sent.map((s) => s.renames)).toEqual([
      [{ fromSlug: 'install-it', toSlug: 'install', toText: 'Install' }],
    ]);
  });

  test('deleting a heading sends nothing', async () => {
    const v = mount('## Install\n\n## Usage\n\ntext\n');
    v.dispatch({ changes: { from: 0, to: '## Install\n\n'.length } });
    moveToEnd(v);
    await settle();
    expect(v.state.doc.toString()).toBe('## Usage\n\ntext\n');
    expect(sent).toEqual([]);
  });

  test('adding a heading sends nothing', async () => {
    const v = mount('## Install\n\ntext\n');
    typeAt(v, v.state.doc.length, '\n## New part');
    moveToEnd(v);
    v.dispatch({ selection: EditorSelection.cursor(0) });
    await settle();
    expect(sent).toEqual([]);
  });

  test('editing text below a heading sends nothing', async () => {
    const v = mount('## Install\n\ntext\n');
    typeAt(v, lineEnd(v, 'text'), ' more');
    moveToEnd(v);
    await settle();
    expect(sent).toEqual([]);
  });

  test('typing back to the old text sends nothing', async () => {
    const v = mount('## Install\n\ntext\n');
    const end = lineEnd(v, '## Install');
    typeAt(v, end, 'x');
    v.dispatch({ changes: { from: end, to: end + 1 } });
    moveToEnd(v);
    await settle();
    expect(sent).toEqual([]);
  });
});

describe('settling when the source view goes away with the caret on the heading', () => {
  test('settling from outside sends once while the caret is still on the heading', async () => {
    const v = mount('## Install\n\ntext\n');
    typeAt(v, lineEnd(v, '## Install'), ' it');
    settleSourceHeadingRenames(v);
    expect(sent.map((s) => s.renames)).toEqual([
      [{ fromSlug: 'install', toSlug: 'install-it', toText: 'Install it' }],
    ]);
    moveToEnd(v);
    await settle();
    expect(sent).toHaveLength(1);
  });

  test('destroying the view sends once', async () => {
    const v = mount('## Install\n\ntext\n');
    typeAt(v, lineEnd(v, '## Install'), ' it');
    v.destroy();
    view = null;
    await settle();
    expect(sent.map((s) => s.renames)).toEqual([
      [{ fromSlug: 'install', toSlug: 'install-it', toText: 'Install it' }],
    ]);
  });

  test('a blur, an outside settle and destroying the view together send once', async () => {
    const v = mount('## Install\n\ntext\n');
    typeAt(v, lineEnd(v, '## Install'), ' it');
    v.contentDOM.dispatchEvent(new FocusEvent('blur'));
    settleSourceHeadingRenames(v);
    v.destroy();
    view = null;
    await settle();
    expect(sent).toHaveLength(1);
  });

  test('nothing pending sends nothing', async () => {
    const v = mount('## Install\n\ntext\n');
    settleSourceHeadingRenames(v);
    v.destroy();
    view = null;
    await settle();
    expect(sent).toEqual([]);
  });
});

describe('sendHeadingRenames', () => {
  test('passes the source-page options and counts only other pages for the toast', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ rewrittenDocs: [{ docName: 'guides/setup' }] }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    await sendHeadingRenames(
      'guides/setup',
      [{ fromSlug: 'install', toSlug: 'setup', toText: 'Setup' }],
      { includeSourcePage: true, origin: 'source-mode' },
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/rename-heading');
    expect(JSON.parse(String(init.body))).toEqual({
      docName: 'guides/setup',
      renames: [{ fromSlug: 'install', toSlug: 'setup', toText: 'Setup' }],
      includeSourcePage: true,
      origin: 'source-mode',
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  test('a failure for a source-mode rename does not blame only other pages', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await sendHeadingRenames(
      'guides/setup',
      [{ fromSlug: 'install', toSlug: 'setup', toText: 'Setup' }],
      { includeSourcePage: true, origin: 'source-mode' },
    );
    warn.mockRestore();
    expect(toast.error).toHaveBeenCalledWith('Could not update links to the renamed heading');
  });
});
