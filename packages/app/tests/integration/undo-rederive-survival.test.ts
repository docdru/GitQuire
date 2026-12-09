import { Plugin, PluginKey } from '@tiptap/pm/state';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import {
  insertLocal,
  mountCollabEditor,
  readUndoManager,
} from '../../src/editor/editor-rig.test-helper';
import { installDomGlobals } from '../../src/editor/walk-currency-test-harness';

let restoreDom: (() => void) | null = null;
beforeAll(() => {
  restoreDom = installDomGlobals();
}, 30_000);
afterAll(() => {
  restoreDom?.();
});

function makeHarmlessPlugin(name: string): Plugin {
  return new Plugin({ key: new PluginKey(name) });
}

describe('client undo survives editor plugin churn', () => {
  test('baseline: typing then undo reverts the edit (undo alive without any reconfigure)', () => {
    const ydoc = new Y.Doc();
    const editor = mountCollabEditor(ydoc, []);
    try {
      const um = readUndoManager(editor);
      expect(um).not.toBeNull();

      insertLocal(editor, 'hello world', 1);
      expect(editor.state.doc.textContent).toContain('hello world');
      expect((um as Y.UndoManager).undoStack.length).toBeGreaterThan(0);

      (um as Y.UndoManager).undo();
      expect(editor.state.doc.textContent).not.toContain('hello world');
    } finally {
      editor.destroy();
    }
  });

  test('registerPlugin before the first keystroke does not kill undo', () => {
    const ydoc = new Y.Doc();
    const editor = mountCollabEditor(ydoc, []);
    try {
      const umBefore = readUndoManager(editor) as Y.UndoManager;
      expect(umBefore).not.toBeNull();

      const obs = (ydoc as unknown as { _observers: Map<string, Set<unknown>> })._observers;
      const beforeHandlers = obs.get('afterTransaction')?.size ?? 0;

      editor.registerPlugin(makeHarmlessPlugin('probe-flash'));

      const umAfter = readUndoManager(editor) as Y.UndoManager;
      const afterHandlers = obs.get('afterTransaction')?.size ?? 0;

      insertLocal(editor, 'typed after register', 1);
      const captured = umAfter.undoStack.length;
      umAfter.undo();
      const revertedByUndo = !editor.state.doc.textContent.includes('typed after register');

      expect(umAfter).toBe(umBefore);
      expect(afterHandlers).toBe(beforeHandlers);
      expect(captured).toBeGreaterThan(0);
      expect(revertedByUndo).toBe(true);
    } finally {
      editor.destroy();
    }
  });

  test('register + unregister churn also preserves undo', () => {
    const ydoc = new Y.Doc();
    const editor = mountCollabEditor(ydoc, []);
    try {
      const key = new PluginKey('probe-removable');
      editor.registerPlugin(new Plugin({ key }));
      editor.unregisterPlugin(key);

      const um = readUndoManager(editor) as Y.UndoManager;
      insertLocal(editor, 'edit after churn', 1);
      const captured = um.undoStack.length;
      um.undo();
      const reverted = !editor.state.doc.textContent.includes('edit after churn');
      expect(captured).toBeGreaterThan(0);
      expect(reverted).toBe(true);
    } finally {
      editor.destroy();
    }
  });
});
