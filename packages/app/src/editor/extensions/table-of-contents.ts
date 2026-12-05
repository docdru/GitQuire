import { t } from '@lingui/core/macro';
import { Extension } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

export const TOC_MARKER = 'toc';

export interface TocHeading {
  level: number;
  text: string;
  pos: number;
}

export function isTocMarker(node: PmNode): boolean {
  return (
    node.type.name === 'commentBlock' &&
    node.attrs.sourceForm === 'html' &&
    node.textContent.trim().toLowerCase() === TOC_MARKER
  );
}

function toggleHeadingLevel(node: PmNode): number | null {
  if (node.type.name !== 'jsxComponent') return null;
  const props = node.attrs.props as { heading?: unknown } | null | undefined;
  const level = Number(props?.heading);
  return level >= 1 && level <= 3 ? level : null;
}

export function collectHeadings(doc: PmNode): TocHeading[] {
  const headings: TocHeading[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      const text = node.textContent.trim();
      if (text !== '') headings.push({ level: Number(node.attrs.level) || 1, text, pos });
      return false;
    }
    const toggleLevel = toggleHeadingLevel(node);
    if (toggleLevel !== null) {
      const title = (node.attrs.props as { title?: unknown }).title;
      const text = typeof title === 'string' ? title.trim() : '';
      if (text !== '') headings.push({ level: toggleLevel, text, pos });
    }
    return node.type.name !== 'commentBlock';
  });
  return headings;
}

function renderToc(view: EditorView, headings: readonly TocHeading[]): HTMLElement {
  const nav = document.createElement('nav');
  nav.className = 'gq-toc';
  nav.setAttribute('aria-label', t`Table of contents`);
  nav.contentEditable = 'false';
  nav.setAttribute('data-gq-toc', '');
  if (headings.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'gq-toc-empty';
    empty.textContent = t`Add headings to this page to fill the table of contents.`;
    nav.appendChild(empty);
    return nav;
  }
  const top = Math.min(...headings.map((h) => h.level));
  const list = document.createElement('ul');
  headings.forEach((heading, index) => {
    const item = document.createElement('li');
    item.className = 'gq-toc-item';
    item.style.paddingInlineStart = `${(heading.level - top) * 1}rem`;
    const link = document.createElement('a');
    link.href = '#';
    link.textContent = heading.text;
    link.addEventListener('mousedown', (event) => event.preventDefault());
    link.addEventListener('click', (event) => {
      event.preventDefault();
      const target = collectHeadings(view.state.doc)[index];
      if (target === undefined) return;
      const dom = view.nodeDOM(target.pos);
      if (dom instanceof HTMLElement) dom.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
    item.appendChild(link);
    list.appendChild(item);
  });
  nav.appendChild(list);
  return nav;
}

const tocKey = new PluginKey<DecorationSet>('gitquireTableOfContents');

export function tocDecorations(doc: PmNode): DecorationSet {
  const markers: Array<{ pos: number; end: number }> = [];
  doc.descendants((node, pos) => {
    if (isTocMarker(node)) {
      markers.push({ pos, end: pos + node.nodeSize });
      return false;
    }
    return node.isBlock;
  });
  if (markers.length === 0) return DecorationSet.empty;
  const headings = collectHeadings(doc);
  const signature = headings.map((h) => `${h.level}:${h.text}`).join('|');
  const decorations: Decoration[] = [];
  for (const marker of markers) {
    decorations.push(Decoration.node(marker.pos, marker.end, { class: 'gq-toc-marker' }));
    decorations.push(
      Decoration.widget(marker.end, (view) => renderToc(view, headings), {
        side: -1,
        key: `toc-${signature}`,
        ignoreSelection: true,
      }),
    );
  }
  return DecorationSet.create(doc, decorations);
}

export const TableOfContents = Extension.create({
  name: 'gitquireTableOfContents',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: tocKey,
        state: {
          init: (_config, state) => tocDecorations(state.doc),
          apply: (tr, previous, _old, next) =>
            tr.docChanged ? tocDecorations(next.doc) : previous,
        },
        props: {
          decorations: (state) => tocKey.getState(state),
        },
      }),
    ];
  },
});
