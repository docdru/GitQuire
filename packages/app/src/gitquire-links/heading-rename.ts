import { isSamePageWikiLink } from '@gitquire/core/extensions/wiki-link';
import {
  detectHeadingRenamesBetween,
  HEADING_RENAME_MAX_SLUG_LENGTH,
  HEADING_RENAME_MAX_TEXT_LENGTH,
  type HeadingSlugChange,
} from '@gitquire/core/gitquire/heading-renames';
import type { HeadingRenameOrigin } from '@gitquire/core/schemas/api';
import { classifyMarkdownHref } from '@gitquire/core/utils/link-targets';
import { getHeadingSlug, toWikiLinkSlug } from '@gitquire/core/utils/slug';
import { resolveWikiLinkTargetDocName } from '@gitquire/core/utils/wiki-link-resolve';
import { t } from '@lingui/core/macro';
import { type Editor, Extension } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { type EditorState, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { toast } from 'sonner';
import { getEditorDocName } from '../editor/extensions/doc-context';
import { getPageListCache } from '../editor/page-list-cache';

interface HeadingAt {
  pos: number;
  slug: string;
  text: string;
}

interface AlignableHeadingAt extends HeadingAt {
  level: number;
  section: string;
}

interface PendingHeading {
  fromSlug: string | null;
  fromUndoRedo?: boolean;
}

interface HeadingRenameState {
  pending: ReadonlyMap<number, PendingHeading>;
}

export interface SendHeadingRenamesOptions {
  includeSourcePage?: boolean;
  origin?: HeadingRenameOrigin;
}

export type SendHeadingRenames = (
  docName: string,
  renames: readonly HeadingSlugChange[],
  options?: SendHeadingRenamesOptions,
) => Promise<void>;

const WIKI_ANCHOR_UNSAFE_RE = /[[\]|#\\`\n\r]/;

export const headingRenameKey = new PluginKey<HeadingRenameState>('gqHeadingRename');

export function headingsOf(doc: PmNode): HeadingAt[] {
  const headings: HeadingAt[] = [];
  const slugCounts = new Map<string, number>();
  doc.descendants((node, pos) => {
    if (node.type.name !== 'heading') return true;
    headings.push({
      pos,
      slug: getHeadingSlug(node.textContent, slugCounts),
      text: node.textContent.trim(),
    });
    return false;
  });
  return headings;
}

function alignableHeadingsOf(doc: PmNode): AlignableHeadingAt[] {
  const headings: AlignableHeadingAt[] = [];
  const slugCounts = new Map<string, number>();
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      headings.push({
        pos,
        level: typeof node.attrs.level === 'number' ? node.attrs.level : 1,
        slug: getHeadingSlug(node.textContent, slugCounts),
        text: node.textContent.trim(),
        section: '',
      });
      return false;
    }
    const current = headings.at(-1);
    if (current && node.childCount === 0) current.section += JSON.stringify(node.toJSON());
    return true;
  });
  return headings;
}

function syncMeta(tr: Transaction): { isChangeOrigin?: boolean; isUndoRedoOperation?: boolean } {
  return (
    (tr.getMeta(ySyncPluginKey) as
      | { isChangeOrigin?: boolean; isUndoRedoOperation?: boolean }
      | undefined) ?? {}
  );
}

export function isLocalEdit(tr: Transaction): boolean {
  return syncMeta(tr).isChangeOrigin !== true;
}

export function isUndoRedo(tr: Transaction): boolean {
  const meta = syncMeta(tr);
  return meta.isChangeOrigin === true && meta.isUndoRedoOperation === true;
}

function trackUndoRedo(tr: Transaction, previous: HeadingRenameState): HeadingRenameState {
  const before = alignableHeadingsOf(tr.before);
  const after = alignableHeadingsOf(tr.doc);
  const renamed = new Map(
    detectHeadingRenamesBetween(before, after).map((change) => [change.fromSlug, change.toSlug]),
  );
  const afterBySlug = new Map(after.map((heading) => [heading.slug, heading]));
  const pending = new Map<number, PendingHeading>();
  for (const heading of before) {
    const now = afterBySlug.get(renamed.get(heading.slug) ?? heading.slug);
    if (!now) continue;
    const entry = previous.pending.get(heading.pos);
    const fromSlug = entry ? entry.fromSlug : heading.slug;
    if (fromSlug === now.slug) continue;
    const fromUndoRedo =
      (fromSlug !== null && heading.slug !== now.slug) || entry?.fromUndoRedo === true;
    pending.set(now.pos, fromUndoRedo ? { fromSlug, fromUndoRedo } : { fromSlug });
  }
  return { pending };
}

function wasSplit(tr: Transaction, pos: number, oldText: string, newText: string): boolean {
  if (newText === oldText || !oldText.startsWith(newText)) return false;
  const node = tr.doc.nodeAt(pos);
  if (!node) return false;
  const next = tr.doc.nodeAt(pos + node.nodeSize);
  const rest = oldText.slice(newText.length).trim();
  return rest !== '' && next?.isTextblock === true && next.textContent.trim().startsWith(rest);
}

export function trackHeadingEdits(
  tr: Transaction,
  previous: HeadingRenameState,
): HeadingRenameState {
  if (!tr.docChanged) return previous;
  if (isUndoRedo(tr)) return trackUndoRedo(tr, previous);
  const pending = new Map<number, PendingHeading>();
  for (const [pos, entry] of previous.pending) {
    const mapped = tr.mapping.mapResult(pos, 1);
    if (mapped.deleted) continue;
    if (tr.doc.nodeAt(mapped.pos)?.type.name !== 'heading') continue;
    pending.set(mapped.pos, entry);
  }
  if (!isLocalEdit(tr)) return { pending };

  const before = headingsOf(tr.before);
  const after = new Map(headingsOf(tr.doc).map((h) => [h.pos, h]));
  const matched = new Set<number>();
  for (const heading of before) {
    const mapped = tr.mapping.mapResult(heading.pos, 1);
    if (mapped.deleted) continue;
    const now = after.get(mapped.pos);
    if (!now) continue;
    matched.add(mapped.pos);
    if (now.slug === heading.slug || pending.has(mapped.pos)) continue;
    const split = wasSplit(tr, mapped.pos, heading.text, now.text);
    pending.set(mapped.pos, { fromSlug: heading.slug === '' || split ? null : heading.slug });
  }
  for (const pos of after.keys()) {
    if (!matched.has(pos) && !pending.has(pos)) pending.set(pos, { fromSlug: null });
  }
  return { pending };
}

export function settledRenames(state: EditorState, onlyUndoRedo = false): HeadingSlugChange[] {
  const pending = headingRenameKey.getState(state)?.pending;
  if (!pending || pending.size === 0) return [];
  const byPos = new Map(headingsOf(state.doc).map((h) => [h.pos, h]));
  const renames: HeadingSlugChange[] = [];
  for (const [pos, entry] of pending) {
    if (onlyUndoRedo && entry.fromUndoRedo !== true) continue;
    const now = byPos.get(pos);
    if (!now || entry.fromSlug === null || now.slug === '' || now.slug === entry.fromSlug) continue;
    if (
      now.slug.length > HEADING_RENAME_MAX_SLUG_LENGTH ||
      entry.fromSlug.length > HEADING_RENAME_MAX_SLUG_LENGTH
    )
      continue;
    renames.push({
      fromSlug: entry.fromSlug,
      toSlug: now.slug,
      toText: now.text.length > HEADING_RENAME_MAX_TEXT_LENGTH ? '' : now.text,
    });
  }
  return renames;
}

function hasUndoRedoPending(state: EditorState): boolean {
  const pending = headingRenameKey.getState(state)?.pending;
  if (!pending) return false;
  for (const entry of pending.values()) if (entry.fromUndoRedo === true) return true;
  return false;
}

function selectionInPendingHeading(state: EditorState): boolean {
  const pending = headingRenameKey.getState(state)?.pending;
  if (!pending || pending.size === 0) return false;
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.name === 'heading') return pending.has($from.before(depth));
  }
  return false;
}

function decodeAnchor(anchor: string): string {
  try {
    return decodeURIComponent(anchor);
  } catch {
    return anchor;
  }
}

function changeFor(
  anchor: string,
  renames: readonly HeadingSlugChange[],
): HeadingSlugChange | undefined {
  const trimmed = anchor.trim();
  return (
    renames.find((change) => trimmed === change.fromSlug) ??
    renames.find((change) => toWikiLinkSlug(decodeAnchor(trimmed)) === change.fromSlug)
  );
}

function nextWikiAnchor(anchor: string, change: HeadingSlugChange): string {
  if (anchor.trim() === change.fromSlug) return change.toSlug;
  const text = change.toText.trim();
  return text !== '' && !WIKI_ANCHOR_UNSAFE_RE.test(text) && toWikiLinkSlug(text) === change.toSlug
    ? text
    : change.toSlug;
}

function replaceFragment(href: string, slug: string): string {
  const hashAt = href.indexOf('#');
  return `${hashAt < 0 ? href : href.slice(0, hashAt)}#${encodeURIComponent(slug)}`;
}

export function rewriteLinksOnPage(
  state: EditorState,
  docName: string,
  renames: readonly HeadingSlugChange[],
): Transaction | null {
  const cache = getPageListCache();
  const tr = state.tr;
  let changed = false;
  state.doc.descendants((node, pos) => {
    if (node.type.name === 'wikiLink') {
      const target = typeof node.attrs.target === 'string' ? node.attrs.target : '';
      const anchor = typeof node.attrs.anchor === 'string' ? node.attrs.anchor : null;
      if (!anchor) return false;
      const onThisPage =
        isSamePageWikiLink({ target, anchor }) ||
        (cache !== null && resolveWikiLinkTargetDocName(target, cache) === docName);
      const change = onThisPage ? changeFor(anchor, renames) : undefined;
      const nextAnchor = change ? nextWikiAnchor(anchor, change) : anchor.trim();
      if (nextAnchor !== anchor.trim()) {
        tr.setNodeMarkup(pos, undefined, {
          ...node.attrs,
          anchor: nextAnchor,
          sourceAnchor: null,
        });
        changed = true;
      }
      return false;
    }
    if (!node.isText) return true;
    const link = node.marks.find((m) => m.type.name === 'link');
    const href = typeof link?.attrs.href === 'string' ? link.attrs.href : '';
    if (!link || !href) return false;
    const classified = classifyMarkdownHref(href, docName);
    const anchor =
      classified?.kind === 'anchor'
        ? classified.anchor
        : classified?.kind === 'doc' && classified.docName === docName
          ? classified.anchor
          : null;
    const change = anchor ? changeFor(anchor, renames) : undefined;
    const nextHref = change ? replaceFragment(href, change.toSlug) : href;
    if (nextHref !== href) {
      const from = pos;
      const to = pos + node.nodeSize;
      tr.removeMark(from, to, link);
      tr.addMark(from, to, link.type.create({ ...link.attrs, href: nextHref }));
      changed = true;
    }
    return false;
  });
  return changed ? tr.setMeta(headingRenameKey, 'links').setMeta('addToHistory', false) : null;
}

export const sendHeadingRenames: SendHeadingRenames = async (docName, renames, options = {}) => {
  try {
    const response = await fetch('/api/rename-heading', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ docName, renames, ...options }),
    });
    if (!response.ok) throw new Error(`rename-heading responded ${response.status}`);
    const body = (await response.json()) as { rewrittenDocs?: Array<{ docName?: unknown }> };
    const count = (body.rewrittenDocs ?? []).filter((doc) => doc.docName !== docName).length;
    if (count > 0) toast.success(t`Updated links to the renamed heading in other pages`);
  } catch (err) {
    console.warn('[heading-rename] could not update links to the renamed heading', err);
    toast.error(
      options.includeSourcePage
        ? t`Could not update links to the renamed heading`
        : t`Could not update links to the renamed heading in other pages`,
    );
  }
};

interface HeadingRenameOptions {
  send: SendHeadingRenames | null;
}

function commit(editor: Editor, send: SendHeadingRenames | null, onlyUndoRedo: boolean): void {
  if (editor.isDestroyed) return;
  const { state } = editor;
  const renames = settledRenames(state, onlyUndoRedo);
  const clear = state.tr
    .setMeta(headingRenameKey, onlyUndoRedo ? 'clear-undo-redo' : 'clear')
    .setMeta('addToHistory', false);
  editor.view.dispatch(clear);
  const docName = getEditorDocName(editor);
  if (renames.length === 0 || !docName) return;
  const links = rewriteLinksOnPage(editor.state, docName, renames);
  if (links) editor.view.dispatch(links);
  if (send) void send(docName, renames);
}

export const HeadingRename = Extension.create<HeadingRenameOptions>({
  name: 'gqHeadingRename',

  addOptions() {
    return { send: null };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    const send = this.options.send;
    let queued = false;
    let queuedAll = false;
    const commitSoon = (all: boolean) => {
      queuedAll ||= all;
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        const onlyUndoRedo = !queuedAll;
        queued = false;
        queuedAll = false;
        commit(editor, send, onlyUndoRedo);
      });
    };
    return [
      new Plugin<HeadingRenameState>({
        key: headingRenameKey,
        state: {
          init: () => ({ pending: new Map() }),
          apply: (tr, previous) => {
            const meta = tr.getMeta(headingRenameKey);
            if (meta === 'clear') return { pending: new Map() };
            if (meta === 'clear-undo-redo') {
              const kept = [...previous.pending].filter(([, entry]) => entry.fromUndoRedo !== true);
              return { pending: new Map(kept) };
            }
            return trackHeadingEdits(tr, previous);
          },
        },
        props: {
          handleDOMEvents: {
            blur: () => {
              if ((headingRenameKey.getState(editor.state)?.pending.size ?? 0) > 0)
                commitSoon(true);
              return false;
            },
          },
        },
        view() {
          return {
            update(view) {
              const state = headingRenameKey.getState(view.state);
              if (!state || state.pending.size === 0) return;
              if (!selectionInPendingHeading(view.state)) commitSoon(true);
              else if (hasUndoRedoPending(view.state)) commitSoon(false);
            },
          };
        },
      }),
    ];
  },
});
