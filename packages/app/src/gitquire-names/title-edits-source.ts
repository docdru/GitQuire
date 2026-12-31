import { type Extension, StateEffect, StateField, type Text } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { leadingHeading, titleProperty } from '@gitquire/core/gitquire/page-title';
import type * as Y from 'yjs';
import { isLocalChange, watchYReplay, type YReplay } from '../gitquire-links/heading-rename-source';
import { announceTitle } from './title-settled';

const SEARCHED_LINES = 200;

interface TitleAt {
  line: number;
  text: string;
}

interface EditedTitle {
  previous: string | undefined;
}

export interface SourceTitleEditsOptions {
  docName: string;
  ytext: Y.Text;
  undoManager?: Y.UndoManager | null;
}

const clearEdit = StateEffect.define<null>();

function titleIn(doc: Text): TitleAt | undefined {
  const last = Math.min(doc.lines, SEARCHED_LINES);
  let first = 1;
  if (doc.line(1).text.trimEnd() === '---') {
    for (let n = 2; n <= last; n++) {
      if (doc.line(n).text.trimEnd() !== '---') continue;
      first = n + 1;
      break;
    }
  }
  if (first > last) return undefined;
  const found = leadingHeading(doc.sliceString(doc.line(first).from, doc.line(last).to));
  return found === undefined ? undefined : { line: first + found.line, text: found.text };
}

export function sourceTitleEdits(options: SourceTitleEditsOptions): Extension {
  const replay: YReplay = { active: false, origin: null };
  const field = StateField.define<EditedTitle | null>({
    create: () => null,
    update(edited, tr) {
      if (tr.effects.some((effect) => effect.is(clearEdit))) return null;
      if (!tr.docChanged || !isLocalChange(replay, options.undoManager ?? null)) return edited;
      const before = titleIn(tr.startState.doc);
      const after = titleIn(tr.newDoc);
      if (after === undefined || before?.text === after.text) return edited;
      if (before !== undefined) {
        const old = tr.startState.doc.line(before.line);
        if (tr.newDoc.lineAt(tr.changes.mapPos(old.from, -1)).number !== after.line) return null;
        const cameFrom = tr.changes.invertedDesc.mapPos(tr.newDoc.line(after.line).from, 1);
        if (cameFrom > old.to) return null;
      }
      return edited ?? { previous: before?.text === '' ? undefined : before?.text };
    },
  });

  const settle = (view: EditorView, clear: boolean) => {
    const edited = view.state.field(field, false);
    if (!edited) return;
    const title = titleIn(view.state.doc)?.text ?? '';
    if (clear) view.dispatch({ effects: clearEdit.of(null) });
    if (options.docName === '' || title === '' || title === edited.previous) return;
    announceTitle({
      docName: options.docName,
      title,
      previousTitle: edited.previous,
      hasTitleProperty: titleProperty(view.state.doc.toString()) !== undefined,
    });
  };

  const settler = ViewPlugin.define((view) => {
    let queued = false;
    let destroyed = false;
    const unwatch = watchYReplay(options.ytext, replay);
    const settleSoon = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (!destroyed) settle(view, true);
      });
    };
    return {
      settleSoon,
      update(update) {
        if (!update.state.field(field, false)) return;
        const { doc, selection } = update.state;
        if (titleIn(doc)?.line !== doc.lineAt(selection.main.head).number) settleSoon();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        unwatch();
        settle(view, false);
      },
    };
  });

  return [
    field,
    settler,
    EditorView.domEventHandlers({
      blur: (_event, view) => {
        if (view.state.field(field, false)) view.plugin(settler)?.settleSoon();
        return false;
      },
    }),
  ];
}
