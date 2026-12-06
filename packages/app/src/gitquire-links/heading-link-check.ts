import { isSamePageWikiLink } from '@gitquire/core/extensions/wiki-link';
import { classifyMarkdownHref } from '@gitquire/core/utils/link-targets';
import { getHeadingSlug, type HeadingEntry, toWikiLinkSlug } from '@gitquire/core/utils/slug';
import { resolveWikiLinkTargetDocName } from '@gitquire/core/utils/wiki-link-resolve';
import { type Editor, Extension } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { type EditorState, Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { mirrorSourceNameFromProps } from '../editor/components/use-mirror-source';
import { getEditorDocName } from '../editor/extensions/doc-context';
import {
  isLinkValidationVisible,
  subscribeToLinkValidationPolicy,
} from '../editor/link-validation-policy';
import {
  getPageListCache,
  type PageListCacheSnapshot,
  subscribePageListCache,
} from '../editor/page-list-cache';

export const HEADING_MISSING_ATTR = 'data-heading-missing';
const MISSING_SPEC = { headingMissing: true };

const REMOTE_TTL_MS = 30_000;
const UNCHECKED_ANCHOR_RE = /^(?:source:|fn-|fnref-|\^)/;

export interface PageAnchors {
  slugs: ReadonlySet<string>;
  names: ReadonlySet<string>;
}

type HeadingsFetcher = (docName: string) => Promise<HeadingEntry[]>;

interface RemoteEntry {
  anchors: PageAnchors | null;
  fetchedAt: number;
}

const remoteAnchors = new Map<string, RemoteEntry>();
const inflight = new Map<string, Promise<void>>();

export function __resetHeadingLinkCheckForTests(): void {
  remoteAnchors.clear();
  inflight.clear();
}

function decodeAnchor(anchor: string): string {
  try {
    return decodeURIComponent(anchor);
  } catch {
    return anchor;
  }
}

export function collectPageAnchors(doc: PmNode): PageAnchors {
  const slugs = new Set<string>();
  const names = new Set<string>();
  const slugCounts = new Map<string, number>();
  doc.descendants((node) => {
    if (node.type.name === 'heading') {
      const slug = getHeadingSlug(node.textContent, slugCounts);
      if (slug) slugs.add(slug);
      return false;
    }
    if (node.type.name === 'jsxComponent' && node.attrs.componentName === 'MirrorSource') {
      const name = mirrorSourceNameFromProps(
        (node.attrs.props as Record<string, unknown> | null) ?? {},
      );
      if (name !== '') names.add(name);
    }
    return true;
  });
  return { slugs, names };
}

export function anchorFound(anchor: string, anchors: PageAnchors): boolean {
  const decoded = decodeAnchor(anchor.trim());
  if (decoded === '' || UNCHECKED_ANCHOR_RE.test(decoded)) return true;
  if (anchors.slugs.has(decoded) || anchors.names.has(decoded)) return true;
  const slug = toWikiLinkSlug(decoded);
  return slug === '' || anchors.slugs.has(slug);
}

type AnchorLookup = (docName: string) => PageAnchors | 'pending' | null;

interface LinkAnchorTarget {
  docName: string | null;
  anchor: string;
}

function wikiLinkAnchorTarget(
  node: PmNode,
  cache: PageListCacheSnapshot | null,
): LinkAnchorTarget | null {
  const target = typeof node.attrs.target === 'string' ? node.attrs.target : '';
  const anchor = typeof node.attrs.anchor === 'string' ? node.attrs.anchor : null;
  if (!anchor) return null;
  if (isSamePageWikiLink({ target, anchor })) return { docName: null, anchor };
  if (!cache) return null;
  const docName = resolveWikiLinkTargetDocName(target, cache);
  return docName ? { docName, anchor } : null;
}

function markdownLinkAnchorTarget(
  href: string,
  currentDocName: string,
  cache: PageListCacheSnapshot | null,
): LinkAnchorTarget | null {
  const classified = classifyMarkdownHref(href, currentDocName);
  if (classified?.kind === 'anchor') return { docName: null, anchor: classified.anchor };
  if (classified?.kind !== 'doc' || !classified.anchor || !cache) return null;
  if (!cache.pages.has(classified.docName)) return null;
  return { docName: classified.docName, anchor: classified.anchor };
}

interface HeadingLinkCheckResult {
  decorations: DecorationSet;
  wanted: ReadonlySet<string>;
}

export function checkHeadingLinks(
  doc: PmNode,
  currentDocName: string | null,
  cache: PageListCacheSnapshot | null,
  lookup: AnchorLookup,
): HeadingLinkCheckResult {
  const wanted = new Set<string>();
  if (!currentDocName) return { decorations: DecorationSet.empty, wanted };
  let local: PageAnchors | null = null;
  const anchorsFor = (docName: string | null): PageAnchors | null => {
    if (docName === null || docName === currentDocName) {
      local ??= collectPageAnchors(doc);
      return local;
    }
    const found = lookup(docName);
    if (found === 'pending') {
      wanted.add(docName);
      return null;
    }
    return found;
  };
  const isMissing = (target: LinkAnchorTarget | null): boolean => {
    if (!target) return false;
    const anchors = anchorsFor(target.docName);
    return anchors !== null && !anchorFound(target.anchor, anchors);
  };

  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'wikiLink') {
      if (isMissing(wikiLinkAnchorTarget(node, cache))) {
        decos.push(
          Decoration.node(
            pos,
            pos + node.nodeSize,
            { [HEADING_MISSING_ATTR]: 'true' },
            MISSING_SPEC,
          ),
        );
      }
      return false;
    }
    if (!node.isText) return true;
    const link = node.marks.find((m) => m.type.name === 'link');
    const href = typeof link?.attrs.href === 'string' ? link.attrs.href : '';
    if (href && isMissing(markdownLinkAnchorTarget(href, currentDocName, cache))) {
      decos.push(
        Decoration.inline(
          pos,
          pos + node.nodeSize,
          { [HEADING_MISSING_ATTR]: 'true' },
          MISSING_SPEC,
        ),
      );
    }
    return false;
  });
  return { decorations: DecorationSet.create(doc, decos), wanted };
}

function lookupRemote(
  docName: string,
  now: number,
  stale: Set<string>,
): PageAnchors | 'pending' | null {
  const entry = remoteAnchors.get(docName);
  if (!entry) return 'pending';
  if (now - entry.fetchedAt > REMOTE_TTL_MS) stale.add(docName);
  return entry.anchors;
}

function fetchRemoteAnchors(
  docName: string,
  fetchHeadings: HeadingsFetcher,
  now: () => number = Date.now,
): Promise<void> {
  const running = inflight.get(docName);
  if (running) return running;
  const request = fetchHeadings(docName)
    .then((headings) => {
      remoteAnchors.set(docName, {
        anchors: { slugs: new Set(headings.map((h) => h.slug)), names: new Set() },
        fetchedAt: now(),
      });
    })
    .catch(() => {
      remoteAnchors.set(docName, { anchors: null, fetchedAt: now() });
    })
    .finally(() => {
      inflight.delete(docName);
    });
  inflight.set(docName, request);
  return request;
}

const headingLinkCheckKey = new PluginKey<HeadingLinkCheckResult>('gqHeadingLinkCheck');

interface HeadingLinkCheckOptions {
  fetchHeadings: HeadingsFetcher | null;
}

function computeFor(editor: Editor, doc: PmNode): HeadingLinkCheckResult {
  if (!isLinkValidationVisible()) return { decorations: DecorationSet.empty, wanted: new Set() };
  const now = Date.now();
  const stale = new Set<string>();
  const result = checkHeadingLinks(doc, getEditorDocName(editor), getPageListCache(), (docName) =>
    lookupRemote(docName, now, stale),
  );
  return { decorations: result.decorations, wanted: new Set([...result.wanted, ...stale]) };
}

export const HeadingLinkCheck = Extension.create<HeadingLinkCheckOptions>({
  name: 'gqHeadingLinkCheck',

  addOptions() {
    return { fetchHeadings: null };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    const fetchHeadings = this.options.fetchHeadings;
    return [
      new Plugin<HeadingLinkCheckResult>({
        key: headingLinkCheckKey,
        state: {
          init: (_config, state) => computeFor(editor, state.doc),
          apply: (tr, previous, _old, next) =>
            tr.docChanged || tr.getMeta(headingLinkCheckKey)
              ? computeFor(editor, next.doc)
              : previous,
        },
        props: {
          decorations: (state) => headingLinkCheckKey.getState(state)?.decorations ?? null,
        },
        view(view) {
          let destroyed = false;
          let recheck: ReturnType<typeof setTimeout> | null = null;
          let onVisible: (() => void) | null = null;
          const waiting = new Set<string>();
          const refresh = () => {
            if (destroyed || view.isDestroyed) return;
            view.dispatch(view.state.tr.setMeta(headingLinkCheckKey, true));
          };
          const scheduleRecheck = () => {
            if (recheck !== null || destroyed) return;
            recheck = setTimeout(() => {
              recheck = null;
              if (document.visibilityState !== 'hidden') {
                refresh();
                return;
              }
              if (onVisible) return;
              const listener = () => {
                if (document.visibilityState === 'hidden') return;
                document.removeEventListener('visibilitychange', listener);
                onVisible = null;
                refresh();
              };
              onVisible = listener;
              document.addEventListener('visibilitychange', listener);
            }, REMOTE_TTL_MS + 1);
          };
          const fetchWanted = () => {
            if (!fetchHeadings) return;
            const result = headingLinkCheckKey.getState(view.state);
            const docNames = result?.wanted ?? new Set<string>();
            for (const docName of docNames) {
              if (waiting.has(docName)) continue;
              waiting.add(docName);
              void fetchRemoteAnchors(docName, fetchHeadings).then(() => {
                waiting.delete(docName);
                refresh();
                scheduleRecheck();
              });
            }
          };
          const unsubscribePageList = subscribePageListCache(refresh);
          const unsubscribePolicy = subscribeToLinkValidationPolicy(refresh);
          fetchWanted();
          return {
            update: fetchWanted,
            destroy() {
              destroyed = true;
              if (recheck !== null) clearTimeout(recheck);
              if (onVisible) document.removeEventListener('visibilitychange', onVisible);
              unsubscribePageList();
              unsubscribePolicy();
            },
          };
        },
      }),
    ];
  },
});

export function isHeadingMissingAt(state: EditorState, from: number, to: number): boolean {
  const decorations = headingLinkCheckKey.getState(state)?.decorations;
  if (!decorations) return false;
  return decorations
    .find(from, to, (spec) => (spec as { headingMissing?: boolean }).headingMissing === true)
    .some((decoration) => decoration.from < to && decoration.to > from);
}
