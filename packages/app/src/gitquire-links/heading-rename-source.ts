import {
  type ChangeSet,
  type Extension,
  StateEffect,
  StateField,
  type Text,
  type Transaction,
} from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { detectHeadingRenames } from '@gitquire/core/gitquire/heading-renames';
import type * as Y from 'yjs';
import { type SendHeadingRenames, sendHeadingRenames } from './heading-rename';

interface Tracking {
  base: Text;
  local: ChangeSet;
  lines: readonly number[];
}

interface SourceHeadingRenameState {
  tracking: Tracking | null;
}

export interface SourceHeadingRenameOptions {
  docName: string;
  ytext: Y.Text;
  undoManager?: Y.UndoManager | null;
  send?: SendHeadingRenames | null;
}

const ATX_LINE_RE = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const SETEXT_UNDERLINE_RE = /^ {0,3}(?:=+|-+)[ \t]*$/;

const clearTracking = StateEffect.define<null>();

const settleByView = new WeakMap<EditorView, () => void>();

export function settleSourceHeadingRenames(view: EditorView): void {
  settleByView.get(view)?.();
}

function isHeadingLine(doc: Text, lineNumber: number): boolean {
  const text = doc.line(lineNumber).text;
  if (ATX_LINE_RE.test(text)) return true;
  if (text.trim() === '') return false;
  if (SETEXT_UNDERLINE_RE.test(text) && lineNumber > 1) {
    return doc.line(lineNumber - 1).text.trim() !== '';
  }
  return lineNumber < doc.lines && SETEXT_UNDERLINE_RE.test(doc.line(lineNumber + 1).text);
}

function headingLinesIn(doc: Text, from: number, to: number): number[] {
  const lines: number[] = [];
  const last = doc.lineAt(to).number;
  for (let n = doc.lineAt(from).number; n <= last; n++) {
    if (isHeadingLine(doc, n)) lines.push(doc.line(n).from);
  }
  return lines;
}

function touchedHeadingLines(tr: Transaction): number[] {
  const before = tr.startState.doc;
  const after = tr.newDoc;
  const touched: number[] = [];
  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    for (const from of headingLinesIn(before, fromA, toA)) {
      touched.push(after.lineAt(tr.changes.mapPos(from, -1)).from);
    }
    touched.push(...headingLinesIn(after, fromB, toB));
  });
  return touched;
}

function mapLines(lines: readonly number[], tr: Transaction): number[] {
  return lines.map((from) => tr.newDoc.lineAt(tr.changes.mapPos(from, -1)).from);
}

export interface YReplay {
  active: boolean;
  origin: unknown;
}

export function watchYReplay(ytext: Y.Text, replay: YReplay): () => void {
  const doc = ytext.doc;
  if (!doc) return () => {};
  const start = (transaction: Y.Transaction) => {
    replay.active = true;
    replay.origin = transaction.origin;
  };
  const end = () => {
    replay.active = false;
    replay.origin = null;
  };
  doc.on('beforeObserverCalls', start);
  doc.on('afterTransaction', end);
  return () => {
    doc.off('beforeObserverCalls', start);
    doc.off('afterTransaction', end);
    end();
  };
}

export function isLocalChange(replay: YReplay, undoManager: Y.UndoManager | null): boolean {
  return !replay.active || (undoManager !== null && replay.origin === undoManager);
}

function rebaseOnRemote(tracking: Tracking, tr: Transaction): Tracking {
  const undoLocal = tracking.local.invert(tracking.base);
  const base = tr.changes.map(undoLocal, true).apply(tracking.base);
  const local = undoLocal.map(tr.changes).invert(tr.newDoc);
  return { base, local, lines: mapLines(tracking.lines, tr) };
}

function trackLocalChange(tracking: Tracking | null, tr: Transaction): Tracking | null {
  const touched = touchedHeadingLines(tr);
  if (!tracking) {
    if (touched.length === 0) return null;
    return { base: tr.startState.doc, local: tr.changes, lines: [...new Set(touched)] };
  }
  return {
    base: tracking.base,
    local: tracking.local.compose(tr.changes),
    lines: [...new Set([...mapLines(tracking.lines, tr), ...touched])],
  };
}

function sourceHeadingRenameField(replay: YReplay, undoManager: Y.UndoManager | null) {
  return StateField.define<SourceHeadingRenameState>({
    create: () => ({ tracking: null }),
    update(value, tr) {
      if (tr.effects.some((effect) => effect.is(clearTracking))) return { tracking: null };
      if (!tr.docChanged) return value;
      if (isLocalChange(replay, undoManager))
        return { tracking: trackLocalChange(value.tracking, tr) };
      return value.tracking ? { tracking: rebaseOnRemote(value.tracking, tr) } : value;
    },
  });
}

function cursorInTrackedLine(view: EditorView, tracking: Tracking): boolean {
  const { doc, selection } = view.state;
  return tracking.lines.includes(doc.lineAt(selection.main.head).from);
}

export function sourceHeadingRename(options: SourceHeadingRenameOptions): Extension {
  const send = options.send === undefined ? sendHeadingRenames : options.send;
  const replay: YReplay = { active: false, origin: null };
  const field = sourceHeadingRenameField(replay, options.undoManager ?? null);

  const settle = (view: EditorView, clear: boolean) => {
    const tracking = view.state.field(field, false)?.tracking;
    if (!tracking) return;
    if (clear) view.dispatch({ effects: clearTracking.of(null) });
    const renames = detectHeadingRenames(tracking.base.toString(), view.state.doc.toString());
    if (renames.length === 0 || !options.docName || !send) return;
    void send(options.docName, renames, { includeSourcePage: true, origin: 'source-mode' });
  };

  const settler = ViewPlugin.define((view) => {
    let queued = false;
    let destroyed = false;
    const unwatch = watchYReplay(options.ytext, replay);
    settleByView.set(view, () => {
      if (!destroyed) settle(view, true);
    });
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
        const tracking = update.state.field(field, false)?.tracking;
        if (tracking && !cursorInTrackedLine(update.view, tracking)) settleSoon();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        settleByView.delete(view);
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
        if (view.state.field(field, false)?.tracking) view.plugin(settler)?.settleSoon();
        return false;
      },
    }),
  ];
}
