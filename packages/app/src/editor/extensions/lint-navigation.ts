import { sharedExtensions as coreExtensions } from '@gitquire/core/extensions/shared';
import { MarkdownManager } from '@gitquire/core/markdown';
import { isFrontmatterScoped } from '@gitquire/core/markdown/lint';
import { Extension } from '@tiptap/core';
import { Plugin, TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { LINT_NAV_EVENT, type LintNavDetail } from '@/components/ProblemsPanel';
import {
  clearPendingSourceNavigation,
  peekPendingSourceNavigation,
} from '@/editor/source-editor-navigation';
import { blockIndexForLine, comparableChildCount, computeSourceBlockSpans } from '../block-spans';
import { runScrollNavigation } from '../scroll-restore-coordination';

const PENDING_CHECK_DEBOUNCE_MS = 400;

interface LintNavigationOptions {
  docName: string;
  getSource?: () => string;
}

export const LintNavigation = Extension.create<LintNavigationOptions>({
  name: 'lintNavigation',

  addOptions() {
    return { docName: '', getSource: undefined };
  },

  addProseMirrorPlugins() {
    const { docName, getSource } = this.options;
    const md = new MarkdownManager({ extensions: coreExtensions });

    function scrollToLintBlock(view: EditorView, detail: LintNavDetail): boolean {
      if (!view.dom.isConnected || view.dom.offsetParent === null) return false;
      if (isFrontmatterScoped(detail)) return false;
      const source = getSource?.() ?? md.serialize(view.state.doc.toJSON());
      const { spans, fmLineCount } = computeSourceBlockSpans(source, md);
      if (spans.length !== comparableChildCount(view.state.doc)) return false;
      if (fmLineCount > 0 && detail.line <= fmLineCount) return false;
      const index = blockIndexForLine(spans, detail.line);
      if (index === null) return false;
      let blockOffset = -1;
      view.state.doc.forEach((_node, offset, i) => {
        if (i === index) blockOffset = offset;
      });
      if (blockOffset < 0) return false;
      return runScrollNavigation(docName, 'problems-row', () => {
        view.dispatch(
          view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(blockOffset + 1))),
        );
        view.focus();
        const blockDom = view.nodeDOM(blockOffset);
        if (blockDom instanceof HTMLElement) {
          blockDom.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    }

    return [
      new Plugin({
        view(view) {
          let timer: ReturnType<typeof setTimeout> | null = null;
          let destroyed = false;

          function landPendingNavigation() {
            if (destroyed) return;
            const pending = peekPendingSourceNavigation(docName);
            if (pending?.kind === 'lint' && scrollToLintBlock(view, pending.detail)) {
              clearPendingSourceNavigation(docName);
              pending.detail.onNavigated?.(view.dom);
            }
          }

          function schedule() {
            if (timer) clearTimeout(timer);
            timer = setTimeout(landPendingNavigation, PENDING_CHECK_DEBOUNCE_MS);
          }

          function onLintNav(event: Event) {
            const detail = (event as CustomEvent<LintNavDetail>).detail;
            if (!detail || detail.docName !== docName || destroyed) return;
            if (scrollToLintBlock(view, detail)) {
              clearPendingSourceNavigation(docName);
              detail.onNavigated?.(view.dom);
            }
          }

          schedule();
          window.addEventListener(LINT_NAV_EVENT, onLintNav);

          return {
            update(updatedView, prevState) {
              if (updatedView.state.doc !== prevState.doc) schedule();
            },
            destroy() {
              destroyed = true;
              if (timer) clearTimeout(timer);
              window.removeEventListener(LINT_NAV_EVENT, onLintNav);
            },
          };
        },
      }),
    ];
  },
});
