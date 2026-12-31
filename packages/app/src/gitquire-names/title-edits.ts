import { titleProperty } from '@gitquire/core/gitquire/page-title';
import { type Editor, Extension } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { type EditorState, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { getEditorDocName } from '../editor/extensions/doc-context';
import { isLocalEdit, isUndoRedo } from '../gitquire-links/heading-rename';
import { announceTitle } from './title-settled';

interface TitleHeading {
  pos: number;
  end: number;
  text: string;
}

export interface EditedTitle {
  previous: string | undefined;
}

export const titleEditsKey = new PluginKey<EditedTitle | null>('gqTitleEdits');

function titleHeadingOf(doc: PmNode): TitleHeading | undefined {
  let pos = 0;
  for (let index = 0; index < doc.childCount; index += 1) {
    const node = doc.child(index);
    if (node.type.name !== 'commentBlock') {
      if (node.type.name !== 'heading' || node.attrs.level !== 1) return undefined;
      return { pos, end: pos + node.nodeSize, text: node.textContent.trim() };
    }
    pos += node.nodeSize;
  }
  return undefined;
}

export function trackTitleEdit(tr: Transaction, edited: EditedTitle | null): EditedTitle | null {
  if (!tr.docChanged || !(isLocalEdit(tr) || isUndoRedo(tr))) return edited;
  const before = titleHeadingOf(tr.before);
  const after = titleHeadingOf(tr.doc);
  if (after === undefined || before?.text === after.text) return edited;
  if (before !== undefined && !isUndoRedo(tr)) {
    const mapped = tr.mapping.mapResult(before.pos, 1);
    if (mapped.deleted || mapped.pos > after.end) return null;
  }
  return edited ?? { previous: before?.text === '' ? undefined : before?.text };
}

function cursorInTitle(state: EditorState): boolean {
  const title = titleHeadingOf(state.doc);
  const { head } = state.selection;
  return title !== undefined && head > title.pos && head < title.end;
}

function settle(editor: Editor): void {
  if (editor.isDestroyed) return;
  const edited = titleEditsKey.getState(editor.state);
  if (!edited) return;
  const title = titleHeadingOf(editor.state.doc)?.text ?? '';
  editor.view.dispatch(
    editor.state.tr.setMeta(titleEditsKey, 'clear').setMeta('addToHistory', false),
  );
  const docName = getEditorDocName(editor);
  const source = ySyncPluginKey.getState(editor.state)?.doc?.getText('source').toString() ?? '';
  if (!docName || title === '' || title === edited.previous) return;
  announceTitle({
    docName,
    title,
    previousTitle: edited.previous,
    hasTitleProperty: titleProperty(source) !== undefined,
  });
}

export const TitleEdits = Extension.create({
  name: 'gqTitleEdits',

  addProseMirrorPlugins() {
    const editor = this.editor;
    let queued = false;
    const settleSoon = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        settle(editor);
      });
    };
    return [
      new Plugin<EditedTitle | null>({
        key: titleEditsKey,
        state: {
          init: () => null,
          apply: (tr, edited) =>
            tr.getMeta(titleEditsKey) === 'clear' ? null : trackTitleEdit(tr, edited),
        },
        props: {
          handleDOMEvents: {
            blur: () => {
              if (titleEditsKey.getState(editor.state)) settleSoon();
              return false;
            },
          },
        },
        view: () => ({
          update: (view) => {
            if (titleEditsKey.getState(view.state) && !cursorInTitle(view.state)) settleSoon();
          },
        }),
      }),
    ];
  },
});
