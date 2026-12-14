// @vitest-environment jsdom

import { sharedExtensions as coreExtensions, MarkdownManager } from '@gitquire/core';
import { Editor } from '@tiptap/core';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { LINT_NAV_EVENT, type LintNavDetail } from '@/components/ProblemsPanel';
import { blockIndexForLine, computeSourceBlockSpans } from '../block-spans.ts';
import {
  __resetScrollRestoreCoordination,
  registerLandingScrollOwner,
} from '../scroll-restore-coordination.ts';
import {
  peekPendingSourceNavigation,
  rememberPendingSourceNavigation,
} from '../source-editor-navigation.ts';
import { LintNavigation } from './lint-navigation.ts';

const md = new MarkdownManager({ extensions: coreExtensions });

describe('computeSourceBlockSpans', () => {
  test('spans are in full-source coordinates when frontmatter is present', () => {
    const { spans, fmLineCount } = computeSourceBlockSpans(
      '---\ntitle: X\n---\n# Heading\n\nParagraph.\n',
      md,
    );
    expect(fmLineCount).toBe(3);
    expect(spans).toEqual([
      { start: 4, end: 4 },
      { start: 6, end: 6 },
    ]);
  });

  test('no frontmatter → zero offset', () => {
    const { spans, fmLineCount } = computeSourceBlockSpans('# H\n\nP\n', md);
    expect(fmLineCount).toBe(0);
    expect(spans[0]).toEqual({ start: 1, end: 1 });
  });

  test('empty body → no spans', () => {
    expect(computeSourceBlockSpans('', md).spans).toHaveLength(0);
  });

  test('a preserved blank run keeps span/child parity', () => {
    const source = 'a\n\n\n\nb\n';
    expect(computeSourceBlockSpans(source, md).spans).toHaveLength(
      md.parse(source).content?.length ?? 0,
    );
  });

  test('each blank line of a run gets its own single-line span', () => {
    expect(computeSourceBlockSpans('a\n\n\n\nb\n', md).spans).toEqual([
      { start: 1, end: 1 },
      { start: 3, end: 3 },
      { start: 4, end: 4 },
      { start: 5, end: 5 },
    ]);
  });

  test('synthesized spans shift with frontmatter like every other span', () => {
    const { spans, fmLineCount } = computeSourceBlockSpans('---\nt: X\n---\na\n\n\nb\n', md);
    expect(fmLineCount).toBe(3);
    expect(spans).toEqual([
      { start: 4, end: 4 },
      { start: 6, end: 6 },
      { start: 7, end: 7 },
    ]);
  });
});

describe('diagnostics on a preserved blank run', () => {
  test('anchor to the blank line they are about, not the next block', () => {
    const { spans } = computeSourceBlockSpans('a\n\n\n\nb\n', md);
    expect(blockIndexForLine(spans, 3)).toBe(1);
  });

  test('the canonical single blank line still anchors to the next block', () => {
    const { spans } = computeSourceBlockSpans('a\n\nb\n', md);
    expect(blockIndexForLine(spans, 2)).toBe(1);
  });
});

describe('blockIndexForLine', () => {
  const spans = [
    { start: 1, end: 1 },
    { start: 3, end: 6 },
    { start: 8, end: 8 },
  ];

  test('line inside a span → that block', () => {
    expect(blockIndexForLine(spans, 4)).toBe(1);
  });

  test('line in a gap → the following block', () => {
    expect(blockIndexForLine(spans, 2)).toBe(1);
    expect(blockIndexForLine(spans, 7)).toBe(2);
  });

  test('line past the last span → the last block', () => {
    expect(blockIndexForLine(spans, 12)).toBe(2);
  });

  test('line on a span boundary → that block', () => {
    expect(blockIndexForLine(spans, 3)).toBe(1);
    expect(blockIndexForLine(spans, 6)).toBe(1);
    expect(blockIndexForLine(spans, 8)).toBe(2);
  });

  test('line before the first block → the first block', () => {
    const offset = [
      { start: 3, end: 4 },
      { start: 7, end: 8 },
    ];
    expect(blockIndexForLine(offset, 1)).toBe(0);
    expect(blockIndexForLine(offset, 5)).toBe(1);
  });

  test('no spans → null', () => {
    expect(blockIndexForLine([], 1)).toBeNull();
  });
});

describe('Problems-row navigation — scroll suppression', () => {
  const DOC = 'lint-nav-doc';
  const BODY = '# Heading\n\nFirst paragraph.\n\nSecond paragraph.\n';
  let editor: Editor | null = null;
  let host: HTMLElement | null = null;
  let scrollIntoView: ReturnType<typeof vi.fn>;
  let originalScrollIntoView: PropertyDescriptor | undefined;

  function mountEditor(): Editor {
    host = document.createElement('div');
    document.body.appendChild(host);
    const mounted = new Editor({
      element: host,
      extensions: [
        ...coreExtensions,
        LintNavigation.configure({ docName: DOC, getSource: () => BODY }),
      ],
      content: md.parse(BODY),
    });
    Object.defineProperty(mounted.view.dom, 'offsetParent', { value: host, configurable: true });
    return mounted;
  }

  function clickProblemsRow(
    line: number,
    over: Pick<LintNavDetail, 'source' | 'frontmatterScope'> = {},
  ): void {
    const detail: LintNavDetail = { docName: DOC, line, column: 1, ...over };
    window.dispatchEvent(new CustomEvent<LintNavDetail>(LINT_NAV_EVENT, { detail }));
  }

  beforeEach(() => {
    __resetScrollRestoreCoordination();
    scrollIntoView = vi.fn();
    originalScrollIntoView = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'scrollIntoView',
    );
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      value: scrollIntoView,
      configurable: true,
      writable: true,
    });
    editor = mountEditor();
  });

  afterEach(() => {
    editor?.destroy();
    editor = null;
    host?.remove();
    host = null;
    if (originalScrollIntoView) {
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
    __resetScrollRestoreCoordination();
  });

  test('scrolls the diagnostic block into view and places the caret in it', () => {
    clickProblemsRow(3);

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    const { $from } = editor?.state.selection ?? {};
    expect($from?.parent.textContent).toBe('First paragraph.');
  });

  test('declines a frontmatter row rather than selecting the first body block', () => {
    const before = editor?.state.selection.from;

    clickProblemsRow(1, { source: 'frontmatter', frontmatterScope: 'missing' });

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(editor?.state.selection.from).toBe(before);
  });

  test('declines an invalid-frontmatter row on the same scope-not-producer basis', () => {
    const before = editor?.state.selection.from;

    clickProblemsRow(1, { source: 'frontmatter', frontmatterScope: 'invalid' });

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(editor?.state.selection.from).toBe(before);
  });

  test('supersedes a position-preserving landing rather than standing down under it', () => {
    const supersede = vi.fn();
    registerLandingScrollOwner(DOC, { yieldsToNavigation: true, supersede });

    clickProblemsRow(3);

    expect(supersede).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    const { $from } = editor?.state.selection ?? {};
    expect($from?.parent.textContent).toBe('First paragraph.');
  });

  test('stands down whole while a landing that is itself a navigation owns the scroller', () => {
    registerLandingScrollOwner(DOC, { yieldsToNavigation: false, supersede: vi.fn() });
    const before = editor?.state.selection.$from.parent.textContent;

    clickProblemsRow(3);

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(editor?.state.selection.$from.parent.textContent).toBe(before);
  });

  test('a landing on another document does not gate this one', () => {
    registerLandingScrollOwner('some-other-doc', {
      yieldsToNavigation: false,
      supersede: vi.fn(),
    });

    clickProblemsRow(3);

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  test('lands a navigation remembered before the editor mounted', () => {
    editor?.destroy();
    host?.remove();
    vi.useFakeTimers();
    try {
      const onNavigated = vi.fn();
      rememberPendingSourceNavigation(DOC, {
        kind: 'lint',
        detail: { docName: DOC, line: 5, column: 1, onNavigated },
      });
      editor = mountEditor();

      vi.advanceTimersByTime(500);

      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(editor.state.selection.$from.parent.textContent).toBe('Second paragraph.');
      expect(onNavigated).toHaveBeenCalledTimes(1);
      expect(peekPendingSourceNavigation(DOC)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
