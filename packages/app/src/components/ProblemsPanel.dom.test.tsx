import type { LintDiagnostic, ValidationAuditResponse } from '@gitquire/core';
import {
  act,
  cleanup,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { renderLinguiTemplate } from '@/test-utils/lingui-mock';
import type { LintNavDetail } from './ProblemsPanel';

const linguiMacroMock = {
  t: renderLinguiTemplate,
  msg: renderLinguiTemplate,
  plural: (value: number, { one, other }: { one: string; other: string }) =>
    (value === 1 ? one : other).replace('#', String(value)),
  Trans: ({ children }: { children: ReactNode }) => children,
  Plural: ({ value, one, other }: { value: number; one: string; other: string }) => (
    <>{(value === 1 ? one : other).replace('#', String(value))}</>
  ),
  useLingui: () => ({ t: renderLinguiTemplate }),
};
vi.doMock('@lingui/core/macro', () => linguiMacroMock);
vi.doMock('@lingui/react/macro', () => linguiMacroMock);

let auditCalls = 0;
const AUDIT_SUPERSEDED = 'audit-superseded' as const;
let runLintAuditImpl: () => Promise<ValidationAuditResponse | null | typeof AUDIT_SUPERSEDED> =
  async () => null;
let projectLintConfigData: unknown = null;
const toastError = vi.fn((_message: string) => {});

const toastSuccess = vi.fn((_message: string) => {});
const toastInfo = vi.fn((_message: string) => {});
vi.doMock('sonner', () => ({
  toast: { error: toastError, success: toastSuccess, info: toastInfo },
}));
const lintConfigListeners = new Set<() => void>();
function emitLintConfigChangedForTest(): void {
  for (const listener of lintConfigListeners) listener();
}
vi.doMock('@/editor/lint-config-client', () => ({
  emitLintConfigChanged: () => {},
  subscribeToLintConfigChanged: (onChange: () => void) => {
    lintConfigListeners.add(onChange);
    return () => lintConfigListeners.delete(onChange);
  },
  useDocLintConfig: () => ({ data: null }),
  useProjectLintConfig: () => ({ data: projectLintConfigData }),
  fetchEffectiveLintConfig: async () => null,
}));
vi.doMock('@/editor/validation-audit-client', () => ({
  AUDIT_SUPERSEDED,
  runValidationAudit: () => {
    auditCalls += 1;
    return runLintAuditImpl();
  },
  useDocLinkFindings: () => ({ status: 'loaded', findings: [] }),
}));
const addPageCalls: string[] = [];
vi.doMock('@/components/PageListContext', () => ({
  useOptionalPageList: () => ({ addPage: (docName: string) => addPageCalls.push(docName) }),
}));
let createPageCalls: { initialDir: string; suggestedName: string }[] = [];
let createPageImpl: (seed: { initialDir: string; suggestedName: string }) => Promise<{
  docName: string;
}> = async (seed) => ({ docName: seed.suggestedName });
vi.doMock('@/lib/create-page', () => ({
  createPageFromSeedAndUpdate: async (
    seed: { initialDir: string; suggestedName: string },
    options: { addPage: (docName: string) => void },
  ) => {
    createPageCalls.push(seed);
    const created = await createPageImpl(seed);
    options.addPage(created.docName);
    return created;
  },
}));

function lintConfigWith(plugins: { frontmatter: boolean }): unknown {
  return {
    effective: {
      enabled: true,
      plugins: {
        frontmatter: { enabled: plugins.frontmatter, schemas: [] },
        okf: { enabled: false },
      },
    },
    configProblems: [],
  };
}

const { ProblemsPanel, LINT_NAV_EVENT } = await import('./ProblemsPanel');
const { consumePendingSourceNavigation, clearPendingSourceNavigationsForTest } = await import(
  '@/editor/source-editor-navigation'
);
const { consumePendingDocPanelRequest, requestDocPanelTab } = await import('./doc-panel-events');

function diag(over: Partial<LintDiagnostic> & { line?: number; column?: number }): LintDiagnostic {
  const { line = 3, column = 1, ...rest } = over;
  return {
    range: {
      start: { line: line - 1, character: column - 1 },
      end: { line: line - 1, character: column },
    },
    severity: 'warning',
    source: 'frontmatter',
    code: 'type',
    message: 'Wrong type',
    ...rest,
  };
}

function auditResult(over: Partial<ValidationAuditResponse> = {}): ValidationAuditResponse {
  return { files: [], fileCount: 3, errorCount: 0, warningCount: 0, warnings: [], ...over };
}

function linkDiag(
  over: Partial<LintDiagnostic> & { line?: number } = {},
): LintDiagnostic & { linkTarget: string } {
  return {
    ...diag({
      severity: 'warning',
      code: 'dead-link',
      message: 'Link target "ghost" does not resolve to an existing document.',
      ...over,
      source: 'links' as LintDiagnostic['source'],
    }),
    linkTarget: 'ghost',
  };
}

type LocalTargetEvidence = {
  href: string;
  targetKind: 'document' | 'file' | 'unknown';
  role: 'link' | 'image';
  sourceForm: 'markdown-inline' | 'markdown-reference' | 'html-img';
  resolvedTarget: string | null;
  reason: string;
  resolutionMethod: string;
  definition?: { line: number; label: string };
};

function localTargetDiag(args: {
  line?: number;
  message: string;
  role: 'link' | 'image';
  targetKind: 'document' | 'file' | 'unknown';
  sourceForm?: LocalTargetEvidence['sourceForm'];
  resolvedTarget?: string | null;
  reason?: string;
  linkTarget?: string;
  definition?: { line: number; label: string };
}): LintDiagnostic & { localTarget: LocalTargetEvidence; linkTarget?: string } {
  return {
    ...diag({
      line: args.line ?? 3,
      severity: 'warning',
      code: 'dead-link',
      message: args.message,
      source: 'links' as LintDiagnostic['source'],
    }),
    ...(args.linkTarget !== undefined ? { linkTarget: args.linkTarget } : {}),
    localTarget: {
      href: args.resolvedTarget ?? 'assets/x',
      targetKind: args.targetKind,
      role: args.role,
      sourceForm: args.sourceForm ?? 'markdown-inline',
      resolvedTarget: args.resolvedTarget ?? null,
      reason: args.reason ?? 'no-such-file',
      resolutionMethod: 'source-relative',
      ...(args.definition ? { definition: args.definition } : {}),
    },
  };
}

beforeEach(() => {
  auditCalls = 0;
  runLintAuditImpl = async () => null;
  projectLintConfigData = null;
  createPageCalls = [];
  createPageImpl = async (seed) => ({ docName: seed.suggestedName });
  addPageCalls.length = 0;
  toastError.mockClear();
  toastSuccess.mockClear();
  toastInfo.mockClear();
  lintConfigListeners.clear();
});

afterEach(() => {
  cleanup();
  clearPendingSourceNavigationsForTest();
  window.location.hash = '';
  consumePendingDocPanelRequest('problems');
});

function render(ui: ReactElement) {
  return rtlRender(<TooltipProvider>{ui}</TooltipProvider>);
}

function expandGroup(filePath: string) {
  const header = screen.getByText(filePath);
  fireEvent.click(header.closest('button') ?? header);
}

describe('ProblemsPanel', () => {
  test('shows the empty state when there are no diagnostics', () => {
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    expect(screen.getByText('No problems found.')).toBeTruthy();
  });

  test('doc scope reports reserved-log suppression without claiming the document is clean', () => {
    render(
      <ProblemsPanel
        docName="log"
        diagnostics={[]}
        brokenLinkSuppression={{ reason: 'reserved-log-policy', count: 2 }}
      />,
    );

    const note = screen.getByTestId('problems-broken-link-suppression');
    expect(note.getAttribute('role')).toBe('note');
    expect(note.getAttribute('aria-live')).toBe('polite');
    expect(note.textContent).toContain('Project policy hides 2 broken-link findings');
    expect(screen.queryByText('No problems found.')).toBeNull();
  });

  test.each(['loading', 'failed'] as const)(
    'keeps the suppression note with the retained findings it qualifies mid-refresh (%s)',
    (linkFindingsStatus) => {
      render(
        <ProblemsPanel
          docName="log"
          diagnostics={[diag({})]}
          linkFindingsStatus={linkFindingsStatus}
          brokenLinkSuppression={{ reason: 'reserved-log-policy', count: 2 }}
        />,
      );

      expect(screen.getByText('Wrong type')).toBeTruthy();
      expect(screen.getByTestId('problems-broken-link-suppression').textContent).toContain(
        'Project policy hides 2 broken-link findings',
      );
    },
  );

  test('qualifies the failed link banner when suppression retains the only findings', () => {
    render(
      <ProblemsPanel
        docName="log"
        diagnostics={[]}
        linkFindingsStatus="failed"
        brokenLinkSuppression={{ reason: 'reserved-log-policy', count: 2 }}
      />,
    );

    expect(screen.getByTestId('problems-links-failed').textContent).toContain(
      'Showing last known problems',
    );
  });

  test('reserved-log suppression preserves the Enable plugins action without an all-clear', () => {
    projectLintConfigData = lintConfigWith({ frontmatter: false });
    render(
      <ProblemsPanel
        docName="log"
        diagnostics={[]}
        brokenLinkSuppression={{ reason: 'reserved-log-policy', count: 2 }}
      />,
    );

    expect(screen.getByTestId('problems-broken-link-suppression')).toBeTruthy();
    expect(screen.getByTestId('problems-no-plugins').textContent).toBe(
      'No lint plugins are enabled, so only links are checked.',
    );
    fireEvent.click(screen.getByTestId('problems-enable-plugins'));
    expect(window.location.hash).toBe('#settings/plugins-manage');
    expect(screen.getByTestId('problems-panel').textContent).not.toContain('No problems found');
  });

  test('qualifies the empty state when Markdown checks do not apply', () => {
    render(<ProblemsPanel docName="glossary.csv" diagnostics={[]} />);
    expect(screen.getByTestId('problems-markdown-not-applicable').textContent).toBe(
      'Markdown checks do not apply to this file.',
    );
    expect(screen.queryByText('No problems found.')).toBeNull();
  });

  test('hides the plugin pill for editable text in doc scope but keeps it in project scope', () => {
    projectLintConfigData = lintConfigWith({ frontmatter: true });
    render(<ProblemsPanel docName="glossary.csv" diagnostics={[]} />);
    expect(screen.queryByTestId('problems-active-plugins')).toBeNull();

    fireEvent.click(screen.getByTestId('panel-scope-project'));
    expect(screen.getByTestId('problems-active-plugins')).toBeTruthy();
  });

  test('does not claim the document is clean while link validation is loading', () => {
    render(<ProblemsPanel docName="notes" diagnostics={[]} linkFindingsStatus="loading" />);
    expect(screen.getByRole('status').textContent).toContain('Checking links');
    expect(screen.queryByText('No problems found.')).toBeNull();
  });

  test('reports an unavailable link plane instead of a clean document', () => {
    render(<ProblemsPanel docName="notes" diagnostics={[]} linkFindingsStatus="failed" />);
    expect(screen.getByTestId('problems-links-failed').textContent).toBe(
      'Link validation is unavailable.',
    );
    expect(screen.queryByText('No problems found.')).toBeNull();
  });

  test('labels retained problems as last known when a refresh fails', () => {
    render(
      <ProblemsPanel docName="notes" diagnostics={[linkDiag()]} linkFindingsStatus="failed" />,
    );
    expect(screen.getByTestId('problems-links-failed').textContent).toContain(
      'Showing last known problems',
    );
    expect(screen.getByText(/does not resolve/)).toBeTruthy();
  });

  test('a compact Checked-by line reveals the active plugins in a tooltip', async () => {
    projectLintConfigData = lintConfigWith({ frontmatter: true });
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    const trigger = screen.getByTestId('problems-active-plugins');
    expect(trigger.textContent).toContain('1 plugin');
    expect(trigger.textContent).not.toContain('Frontmatter schemas');
    fireEvent.focus(trigger);
    const tooltip = await screen.findByTestId('problems-active-plugins-tooltip');
    expect(tooltip.textContent).toContain('Checked by: Frontmatter schemas');
    expect(screen.getByText('No problems found.')).toBeTruthy();
    expect(screen.queryByTestId('problems-no-plugins')).toBeNull();
  });

  test('with zero plugins enabled, the empty state names the gap and links to Settings', () => {
    projectLintConfigData = lintConfigWith({ frontmatter: false });
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    expect(screen.queryByTestId('problems-active-plugins')).toBeNull();
    expect(screen.getByTestId('problems-no-plugins').textContent).toBe(
      'No problems found — but no lint plugins are enabled, so only links are checked.',
    );
    fireEvent.click(screen.getByTestId('problems-enable-plugins'));
    expect(window.location.hash).toBe('#settings/plugins-manage');
  });

  test('link findings still render with zero plugins enabled (links validate regardless)', () => {
    projectLintConfigData = lintConfigWith({ frontmatter: false });
    render(<ProblemsPanel docName="notes" diagnostics={[linkDiag()]} />);
    expect(screen.queryByTestId('problems-no-plugins')).toBeNull();
    expect(screen.getByText(/does not resolve/)).toBeTruthy();
  });

  test('renders local-target prose from structured evidence instead of server English', () => {
    render(
      <ProblemsPanel
        docName="notes"
        diagnostics={[
          diag({
            source: 'links',
            code: 'dead-link',
            message: 'opaque server fallback',
            localTarget: {
              href: './missing.png',
              targetKind: 'file',
              role: 'image',
              sourceForm: 'markdown-inline',
              resolvedTarget: 'missing.png',
              reason: 'no-such-file',
              resolutionMethod: 'source-relative',
            },
          }),
        ]}
      />,
    );
    expect(
      screen.getByText('Image target "missing.png" does not resolve to an existing file.'),
    ).toBeTruthy();
    expect(screen.queryByText('opaque server fallback')).toBeNull();
  });

  test('an excluded file target renders the ignore-rule message with the .okignore remedy (PRD-8896)', () => {
    render(
      <ProblemsPanel
        docName="notes"
        diagnostics={[
          diag({
            source: 'links',
            code: 'dead-link',
            message: 'opaque server fallback',
            localTarget: {
              href: 'ignored/ig.png',
              targetKind: 'file',
              role: 'link',
              sourceForm: 'markdown-inline',
              resolvedTarget: 'ignored/ig.png',
              reason: 'excluded',
              resolutionMethod: 'source-relative',
            },
          }),
        ]}
      />,
    );
    expect(
      screen.getByText(
        'Link target "ignored/ig.png" exists but is excluded by .gitignore or .okignore. Re-include it, or its folder, with a "!" rule in .okignore.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('opaque server fallback')).toBeNull();
  });

  test('while the lint config has not loaded, the panel makes no plugin claim', () => {
    projectLintConfigData = null;
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    expect(screen.queryByTestId('problems-active-plugins')).toBeNull();
    expect(screen.queryByTestId('problems-no-plugins')).toBeNull();
    expect(screen.getByText('No problems found.')).toBeTruthy();
  });

  test('renders a row per diagnostic, sorted by line', () => {
    const diagnostics = [
      diag({ code: 'enum', message: 'Not allowed', line: 9 }),
      diag({ code: 'type', message: 'Wrong type', line: 2 }),
    ];
    render(<ProblemsPanel docName="notes" diagnostics={diagnostics} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.textContent).toContain('Wrong type');
    expect(buttons[1]?.textContent).toContain('Not allowed');
  });

  test('clicking a row dispatches LINT_NAV_EVENT with the line', () => {
    let received: LintNavDetail | null = null;
    const listener = (e: Event) => {
      received = (e as CustomEvent<LintNavDetail>).detail;
    };
    window.addEventListener(LINT_NAV_EVENT, listener);
    try {
      render(<ProblemsPanel docName="notes" diagnostics={[diag({ line: 7, column: 2 })]} />);
      fireEvent.click(screen.getByRole('button'));
      expect(received).toEqual({
        docName: 'notes',
        line: 7,
        column: 2,
        source: 'frontmatter',
      });
    } finally {
      window.removeEventListener(LINT_NAV_EVENT, listener);
    }
  });

  test('every row names the validator that produced it, not a generic category', () => {
    render(
      <ProblemsPanel
        docName="notes"
        diagnostics={[
          diag({ line: 2 }),
          diag({ line: 3, source: 'frontmatter', code: 'required', message: 'Missing title' }),
          linkDiag({ line: 5 }),
        ]}
      />,
    );
    const tags = screen.getAllByTestId('problems-source-tag');
    expect(tags.map((tag) => tag.textContent)).toEqual(['frontmatter', 'frontmatter', 'links']);
    const row = screen.getByRole('button', { name: /Wrong type/ });
    expect(row.textContent).toContain('type · line 2');
    expect(row.textContent).not.toContain('frontmatter/type');
  });

  test('repeated findings collapse into one row with an instance count', () => {
    const repeated = [4, 9, 12].map((line) =>
      diag({
        line,
        source: 'frontmatter',
        code: 'required',
        message: 'Frontmatter property is missing',
      }),
    );
    render(<ProblemsPanel docName="notes" diagnostics={[...repeated, diag({ line: 2 })]} />);
    const groups = screen.getAllByTestId('problems-duplicate-group');
    expect(groups).toHaveLength(1);
    expect(groups[0]?.textContent).toContain('3 instances');
    expect(screen.queryByTestId('problems-duplicate-instances')).toBeNull();
    expect(screen.getAllByText('Frontmatter property is missing')).toHaveLength(1);
    expect(groups[0]?.textContent).toContain('required');
    expect(groups[0]?.textContent).not.toMatch(/line \d/);
  });

  test('expanding a group lists each occurrence, and one click jumps to its line', () => {
    let received: LintNavDetail | null = null;
    const listener = (e: Event) => {
      received = (e as CustomEvent<LintNavDetail>).detail;
    };
    window.addEventListener(LINT_NAV_EVENT, listener);
    try {
      render(
        <ProblemsPanel
          docName="notes"
          diagnostics={[4, 9].map((line) => diag({ line, message: 'Wrong type' }))}
        />,
      );
      fireEvent.click(
        screen.getByTestId('problems-duplicate-group').querySelector('button') as HTMLElement,
      );
      const occurrences = screen
        .getByTestId('problems-duplicate-instances')
        .querySelectorAll('button');
      expect(occurrences).toHaveLength(2);
      expect(occurrences[1]?.getAttribute('aria-label')).toBe('Wrong type at line 9');
      fireEvent.click(occurrences[1] as HTMLElement);
      expect(received).toEqual({
        docName: 'notes',
        line: 9,
        column: 1,
        source: 'frontmatter',
      });
    } finally {
      window.removeEventListener(LINT_NAV_EVENT, listener);
    }
  });

  test('same message from different rules stays ungrouped', () => {
    render(
      <ProblemsPanel
        docName="notes"
        diagnostics={[
          diag({ line: 2, code: 'type', message: 'Same text' }),
          diag({ line: 5, code: 'enum', message: 'Same text' }),
        ]}
      />,
    );
    expect(screen.queryByTestId('problems-duplicate-group')).toBeNull();
    expect(screen.getAllByText('Same text')).toHaveLength(2);
  });

  test('dead links to different targets stay ungrouped', () => {
    const deadLinkTo = (line: number, target: string) => ({
      ...linkDiag({ line }),
      linkTarget: target,
      message: `Link target "${target}" does not resolve to an existing document.`,
    });
    render(
      <ProblemsPanel
        docName="notes"
        diagnostics={[deadLinkTo(2, 'alpha'), deadLinkTo(5, 'beta')]}
      />,
    );
    expect(screen.queryByTestId('problems-duplicate-group')).toBeNull();
    expect(screen.getAllByTestId('problems-create-page')).toHaveLength(2);
  });

  test('dead links to one target group, and each occurrence keeps its Create action', () => {
    render(
      <ProblemsPanel
        docName="notes"
        diagnostics={[linkDiag({ line: 3 }), linkDiag({ line: 8 })]}
      />,
    );
    const group = screen.getByTestId('problems-duplicate-group');
    expect(screen.queryByTestId('problems-create-page')).toBeNull();
    fireEvent.click(group.querySelector('button') as HTMLElement);
    expect(screen.getAllByTestId('problems-create-page')).toHaveLength(2);
  });

  test('a dead-link row offers the one-shot Create page action; lint rows do not', async () => {
    render(<ProblemsPanel docName="notes" diagnostics={[linkDiag({ line: 5 }), diag({})]} />);
    const createButtons = screen.getAllByTestId('problems-create-page');
    expect(createButtons).toHaveLength(1);

    fireEvent.click(createButtons[0] as HTMLElement);
    await waitFor(() =>
      expect(createPageCalls).toEqual([{ initialDir: '', suggestedName: 'ghost' }]),
    );
    expect(addPageCalls).toEqual(['ghost']);
  });

  test('a dead-link row click-jumps to its line', () => {
    let received: { line: number; column: number } | null = null;
    const listener = (e: Event) => {
      received = (e as CustomEvent<{ line: number; column: number }>).detail;
    };
    window.addEventListener(LINT_NAV_EVENT, listener);
    try {
      render(<ProblemsPanel docName="notes" diagnostics={[linkDiag({ line: 5 })]} />);
      fireEvent.click(screen.getByRole('button', { name: /does not resolve/ }));
      expect(received).toEqual({ docName: 'notes', line: 5, column: 1, source: 'links' });
    } finally {
      window.removeEventListener(LINT_NAV_EVENT, listener);
    }
  });

  test('clicking a row banks a pending lint intent for later source-mode activation', () => {
    render(<ProblemsPanel docName="notes" diagnostics={[diag({ line: 7, column: 2 })]} />);
    fireEvent.click(screen.getByRole('button'));
    expect(consumePendingSourceNavigation('notes')).toEqual({
      kind: 'lint',
      detail: { docName: 'notes', line: 7, column: 2, source: 'frontmatter' },
    });
  });
});

describe('ProblemsPanel — project scope', () => {
  test('audit runs on demand at first Project activation and renders per-file groups', async () => {
    runLintAuditImpl = async () =>
      auditResult({
        files: [
          {
            file: 'guides/setup.md',
            diagnostics: [
              diag({ line: 4 }),
              diag({ code: 'pattern', message: 'Pattern mismatch', line: 8 }),
            ],
          },
          { file: 'notes.md', diagnostics: [diag({ line: 2 })] },
        ],
        fileCount: 5,
        warningCount: 3,
      });

    render(<ProblemsPanel docName="notes" diagnostics={[diag({ line: 1 })]} />);
    expect(auditCalls).toBe(0);

    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());
    expect(auditCalls).toBe(1);

    expect(screen.getByText('notes.md')).toBeTruthy();
    const groups = screen.getAllByTestId('problems-audit-group');
    expect(groups).toHaveLength(2);
    expect(groups[0]?.getAttribute('data-state')).toBe('closed');
    expect(groups[0]?.querySelector('[data-testid="problems-audit-file-count"]')?.textContent).toBe(
      '2',
    );
    expect(screen.queryByText('Pattern mismatch')).toBeNull();
    expandGroup('guides/setup.md');
    expect(screen.getByText('Pattern mismatch')).toBeTruthy();
    expect(screen.getByTestId('problems-audit-summary').textContent).toContain('0 errors');
    expect(screen.getByTestId('problems-audit-summary').textContent).toContain('3 warnings');
  });

  test('project groups mix lint and link findings for one file, source-tagged', async () => {
    runLintAuditImpl = async () =>
      auditResult({
        files: [
          {
            file: 'guides/setup.md',
            diagnostics: [diag({ line: 4 }), linkDiag({ line: 9 })],
          },
        ],
        fileCount: 4,
        errorCount: 1,
        warningCount: 1,
      });
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());
    expandGroup('guides/setup.md');

    const tags = screen.getAllByTestId('problems-source-tag');
    expect(tags.map((tag) => tag.textContent)).toEqual(['frontmatter', 'links']);
    expect(screen.getByTestId('problems-audit-summary').textContent).toContain('1 error');
    expect(screen.getByTestId('problems-audit-summary').textContent).toContain('1 warning');
  });

  test('repeats collapse inside a file group while the file count stays the total', async () => {
    runLintAuditImpl = async () =>
      auditResult({
        files: [
          {
            file: 'guides/setup.md',
            diagnostics: [2, 6, 11].map((line) =>
              diag({ line, source: 'frontmatter', code: 'required', message: 'Missing title' }),
            ),
          },
        ],
        warningCount: 3,
      });
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());

    expect(screen.getByTestId('problems-audit-file-count').textContent).toBe('3');
    expandGroup('guides/setup.md');
    expect(screen.getAllByTestId('problems-duplicate-group')).toHaveLength(1);
    expect(screen.getAllByText('Missing title')).toHaveLength(1);
  });

  test('the refresh icon explains itself in a tooltip', async () => {
    runLintAuditImpl = async () => auditResult({ fileCount: 2 });
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() =>
      expect((screen.getByTestId('problems-audit-refresh') as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    fireEvent.focus(screen.getByTestId('problems-audit-refresh'));
    const tooltip = await screen.findByTestId('problems-audit-refresh-tooltip');
    expect(tooltip.textContent).toContain('Re-run the project audit');
  });

  test('a project-scope dead-link row creates its target and re-audits the plane', async () => {
    runLintAuditImpl = async () =>
      auditResult({
        files: [{ file: 'guides/setup.md', diagnostics: [linkDiag({ line: 3 })] }],
        fileCount: 2,
        warningCount: 1,
      });
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());
    expect(auditCalls).toBe(1);

    expandGroup('guides/setup.md');
    fireEvent.click(screen.getByTestId('problems-create-page'));
    await waitFor(() =>
      expect(createPageCalls).toEqual([{ initialDir: '', suggestedName: 'ghost' }]),
    );
    await waitFor(() => expect(auditCalls).toBe(2));
  });

  test('the cached result is reused when toggling scopes; refresh re-fetches', async () => {
    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'first.md', diagnostics: [diag({})] }] });
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);

    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(screen.getByText('first.md')).toBeTruthy());

    fireEvent.click(screen.getByTestId('panel-scope-doc'));
    expect(screen.getByText('No problems found.')).toBeTruthy();
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    expect(screen.getByText('first.md')).toBeTruthy();
    expect(auditCalls).toBe(1);

    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'second.md', diagnostics: [diag({})] }] });
    fireEvent.click(screen.getByLabelText('Re-run the project audit'));
    await waitFor(() => expect(screen.getByText('second.md')).toBeTruthy());
    expect(auditCalls).toBe(2);
    expect(screen.queryByText('first.md')).toBeNull();
  });

  test('a pending audit shows the loading skeleton with the refresh disabled', async () => {
    let resolveAudit: (value: ValidationAuditResponse | null) => void = () => {};
    runLintAuditImpl = () => {
      const { promise, resolve } = Promise.withResolvers<ValidationAuditResponse | null>();
      resolveAudit = resolve;
      return promise;
    };
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);

    fireEvent.click(screen.getByTestId('panel-scope-project'));
    const status = await screen.findByRole('status');
    expect(status.getAttribute('aria-busy')).toBe('true');
    expect((screen.getByLabelText('Re-run the project audit') as HTMLButtonElement).disabled).toBe(
      true,
    );

    resolveAudit(auditResult({ fileCount: 2 }));
    await waitFor(() => expect(screen.getByText('No problems across 2 documents.')).toBeTruthy());
    expect((screen.getByLabelText('Re-run the project audit') as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  test('a failed audit surfaces the error and refresh retries it', async () => {
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);

    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() =>
      expect(screen.getByText('The audit could not be completed. Try again.')).toBeTruthy(),
    );

    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'retried.md', diagnostics: [diag({})] }] });
    fireEvent.click(screen.getByLabelText('Re-run the project audit'));
    await waitFor(() => expect(screen.getByText('retried.md')).toBeTruthy());
    expect(screen.queryByText('The audit could not be completed. Try again.')).toBeNull();
  });

  test('config warnings from the audit render above the file groups', async () => {
    runLintAuditImpl = async () =>
      auditResult({
        files: [{ file: 'notes.md', diagnostics: [diag({})] }],
        warnings: ['Failed to parse .gitquire/schemas/doc.schema.json: unexpected token'],
      });
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);

    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() =>
      expect(
        screen.getByText('Failed to parse .gitquire/schemas/doc.schema.json: unexpected token'),
      ).toBeTruthy(),
    );
  });

  test('an empty-scope notice is informational rather than a configuration warning', async () => {
    runLintAuditImpl = async () =>
      auditResult({
        fileCount: 0,
        warnings: ['No documents were checked: this scope contains no admitted documents.'],
      });
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);

    fireEvent.click(screen.getByTestId('panel-scope-project'));
    const notice = await screen.findByText(
      'No documents were checked: this scope contains no admitted documents.',
    );
    expect(notice.closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole('list', { name: 'Configuration warnings' })).toBeNull();
    expect(screen.queryByText(/No problems across/)).toBeNull();
  });

  test('project audit shows a content-free note when reserved-log links are suppressed', async () => {
    runLintAuditImpl = async () =>
      auditResult({
        brokenLinkSuppression: { reason: 'reserved-log-policy', count: 2 },
      });
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);

    fireEvent.click(screen.getByTestId('panel-scope-project'));
    const note = await screen.findByTestId('problems-broken-link-suppression');
    expect(note.getAttribute('role')).toBe('note');
    expect(note.textContent).toContain('Project policy hides 2 broken-link findings');
    expect(note.textContent).toContain('remain visible in Links');
    expect(note.textContent).toContain('not part of the repair queue');
    expect(note.querySelector('a')).toBeNull();
    expect(screen.queryByText(/No problems across/)).toBeNull();
  });

  test('clicking a project-scope diagnostic for another doc navigates by hash and banks the intent', async () => {
    runLintAuditImpl = async () =>
      auditResult({
        files: [{ file: 'guides/setup.md', diagnostics: [diag({ line: 4, column: 2 })] }],
      });
    let navEvents = 0;
    const listener = () => {
      navEvents += 1;
    };
    window.addEventListener(LINT_NAV_EVENT, listener);
    try {
      render(<ProblemsPanel docName="notes" diagnostics={[]} />);
      fireEvent.click(screen.getByTestId('panel-scope-project'));
      await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());
      expandGroup('guides/setup.md');

      fireEvent.click(screen.getByRole('button', { name: /Wrong type/ }));

      expect(window.location.hash).toBe('#/guides/setup');
      expect(consumePendingSourceNavigation('guides/setup')).toEqual({
        kind: 'lint',
        detail: {
          docName: 'guides/setup',
          line: 4,
          column: 2,
          source: 'frontmatter',
        },
      });
      expect(navEvents).toBe(0);
    } finally {
      window.removeEventListener(LINT_NAV_EVENT, listener);
    }
  });

  test('a grouped project-scope occurrence banks the clicked line, not the group first', async () => {
    runLintAuditImpl = async () =>
      auditResult({
        files: [
          {
            file: 'guides/setup.md',
            diagnostics: [4, 9].map((line) =>
              diag({
                line,
                source: 'frontmatter',
                code: 'required',
                message: 'Frontmatter property is missing',
              }),
            ),
          },
        ],
      });
    let navEvents = 0;
    const listener = () => {
      navEvents += 1;
    };
    window.addEventListener(LINT_NAV_EVENT, listener);
    try {
      render(<ProblemsPanel docName="notes" diagnostics={[]} />);
      fireEvent.click(screen.getByTestId('panel-scope-project'));
      await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());

      expandGroup('guides/setup.md');
      fireEvent.click(
        screen.getByTestId('problems-duplicate-group').querySelector('button') as HTMLElement,
      );
      const occurrences = screen
        .getByTestId('problems-duplicate-instances')
        .querySelectorAll('button');
      expect(occurrences).toHaveLength(2);
      fireEvent.click(occurrences[1] as HTMLElement);

      expect(window.location.hash).toBe('#/guides/setup');
      expect(consumePendingSourceNavigation('guides/setup')).toEqual({
        kind: 'lint',
        detail: {
          docName: 'guides/setup',
          line: 9,
          column: 1,
          source: 'frontmatter',
        },
      });
      expect(navEvents).toBe(0);
    } finally {
      window.removeEventListener(LINT_NAV_EVENT, listener);
    }
  });

  test('clicking a project-scope diagnostic for the open doc keeps the in-doc event fast path', async () => {
    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'notes.md', diagnostics: [diag({ line: 7, column: 2 })] }] });
    let received: LintNavDetail | null = null;
    const listener = (e: Event) => {
      received = (e as CustomEvent<LintNavDetail>).detail;
    };
    window.addEventListener(LINT_NAV_EVENT, listener);
    try {
      render(<ProblemsPanel docName="notes" diagnostics={[]} />);
      fireEvent.click(screen.getByTestId('panel-scope-project'));
      await waitFor(() => expect(screen.getByText('notes.md')).toBeTruthy());
      expandGroup('notes.md');
      const hashBefore = window.location.hash;

      fireEvent.click(screen.getByRole('button', { name: /Wrong type/ }));

      expect(received).toEqual({
        docName: 'notes',
        line: 7,
        column: 2,
        source: 'frontmatter',
      });
      expect(window.location.hash).toBe(hashBefore);
      expect(consumePendingSourceNavigation('notes')).toEqual({
        kind: 'lint',
        detail: { docName: 'notes', line: 7, column: 2, source: 'frontmatter' },
      });
    } finally {
      window.removeEventListener(LINT_NAV_EVENT, listener);
    }
  });

  test('doc-scope content and count stay doc-scoped while project scope is active', async () => {
    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'other.md', diagnostics: [diag({}), diag({ line: 9 })] }] });
    render(<ProblemsPanel docName="notes" diagnostics={[diag({ line: 1 })]} />);
    expect(screen.getByText('1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(screen.getByText('other.md')).toBeTruthy());
    expect(screen.queryByText('1', { selector: '[data-slot="panel-count"]' })).toBeNull();

    fireEvent.click(screen.getByTestId('panel-scope-doc'));
    expect(screen.getByText('Wrong type')).toBeTruthy();
  });

  test('a lint-config change refreshes a LOADED project snapshot in place', async () => {
    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'notes.md', diagnostics: [diag({})] }] });
    render(<ProblemsPanel docName="other" diagnostics={[]} />);
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(auditCalls).toBe(1));

    emitLintConfigChangedForTest();
    await waitFor(() => expect(auditCalls).toBe(2));
  });

  test('a lint-config change does NOT audit while the panel sits in doc scope', async () => {
    runLintAuditImpl = async () => auditResult();
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);

    emitLintConfigChangedForTest();
    emitLintConfigChangedForTest();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(auditCalls).toBe(0);
  });

  test('a lint-config change does not resurrect a snapshot the panel never loaded', async () => {
    runLintAuditImpl = async () => null;
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(auditCalls).toBe(1));
    await waitFor(() => expect(screen.getByText(/could not be completed/i)).toBeTruthy());

    emitLintConfigChangedForTest();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(auditCalls).toBe(1);
  });

  test('a superseded walk re-loads in place instead of surfacing an error', async () => {
    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'guides/setup.md', diagnostics: [diag({ line: 4 })] }] });
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());
    expect(auditCalls).toBe(1);

    runLintAuditImpl = async () => AUDIT_SUPERSEDED;
    emitLintConfigChangedForTest();
    await waitFor(() => expect(auditCalls).toBe(2));

    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'guides/setup.md', diagnostics: [diag({ line: 4 })] }] });
    emitLintConfigChangedForTest();
    await waitFor(() => expect(auditCalls).toBe(3));
    await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());
    expect(screen.queryByText(/could not be completed/i)).toBeNull();
  });

  test('a superseded refresh leaves the panel on its previous plane, not a spinner', async () => {
    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'guides/setup.md', diagnostics: [diag({ line: 4 })] }] });
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());

    runLintAuditImpl = async () => AUDIT_SUPERSEDED;
    fireEvent.click(screen.getByLabelText('Re-run the project audit'));
    await waitFor(() => expect(auditCalls).toBe(2));

    await waitFor(() =>
      expect(
        (screen.getByLabelText('Re-run the project audit') as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect(screen.getByText('guides/setup.md')).toBeTruthy();
    expect(screen.queryByText(/could not be completed/i)).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();

    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'after-retry.md', diagnostics: [diag({})] }] });
    fireEvent.click(screen.getByLabelText('Re-run the project audit'));
    await waitFor(() => expect(screen.getByText('after-retry.md')).toBeTruthy());
  });

  test('a first activation that is superseded offers the retry rather than spinning', async () => {
    runLintAuditImpl = async () => AUDIT_SUPERSEDED;
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    fireEvent.click(screen.getByTestId('panel-scope-project'));

    await waitFor(() =>
      expect(screen.getByText('The audit could not be completed. Try again.')).toBeTruthy(),
    );
    expect((screen.getByLabelText('Re-run the project audit') as HTMLButtonElement).disabled).toBe(
      false,
    );

    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'retried.md', diagnostics: [diag({})] }] });
    fireEvent.click(screen.getByLabelText('Re-run the project audit'));
    await waitFor(() => expect(screen.getByText('retried.md')).toBeTruthy());
  });

  test('a superseded walk never overwrites a replacement load that started after it', async () => {
    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'first.md', diagnostics: [diag({})] }] });
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(screen.getByText('first.md')).toBeTruthy());

    let releaseSuperseded: () => void = () => {};
    runLintAuditImpl = () =>
      new Promise((resolve) => {
        releaseSuperseded = () => resolve(AUDIT_SUPERSEDED);
      });
    fireEvent.click(screen.getByLabelText('Re-run the project audit'));
    await waitFor(() => expect(auditCalls).toBe(2));

    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'second.md', diagnostics: [diag({})] }] });
    emitLintConfigChangedForTest();
    await waitFor(() => expect(screen.getByText('second.md')).toBeTruthy());

    releaseSuperseded();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText('second.md')).toBeTruthy();
    expect(screen.queryByText('first.md')).toBeNull();
  });
});

describe('ProblemsPanel — scoped tab requests', () => {
  async function showProjectScope() {
    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'guides/setup.md', diagnostics: [diag({})] }] });
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());
  }

  test('a doc-scoped problems request pulls a project-scope panel back to this doc', async () => {
    render(
      <ProblemsPanel docName="notes" diagnostics={[diag({ line: 1, message: 'Wrong type' })]} />,
    );
    await showProjectScope();

    act(() => requestDocPanelTab('problems', { scope: 'doc' }));

    expect(screen.queryByTestId('problems-project-scope')).toBeNull();
    expect(screen.getByTestId('panel-scope-doc').getAttribute('data-state')).toBe('on');
    expect(screen.getByText('Wrong type')).toBeTruthy();
  });

  test('leaves the scope alone for another tab and for a request carrying no scope', async () => {
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    await showProjectScope();

    act(() => requestDocPanelTab('timeline', { scope: 'doc' }));
    expect(screen.getByTestId('problems-project-scope')).toBeTruthy();

    act(() => requestDocPanelTab('problems'));
    expect(screen.getByTestId('problems-project-scope')).toBeTruthy();
  });

  test('scope and keyboard focus named before the panel existed reach it on mount', async () => {
    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'guides/setup.md', diagnostics: [diag({})] }] });
    act(() => requestDocPanelTab('problems', { scope: 'project', focus: 'panel' }));

    render(<ProblemsPanel docName="notes" diagnostics={[]} />);

    await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());
    expect(screen.getByTestId('panel-scope-project').getAttribute('data-state')).toBe('on');
    expect(document.activeElement).toBe(screen.getByTestId('problems-panel'));
  });

  test('pointer-style requests preserve focus while keyboard requests move it to the panel', () => {
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    const prior = document.createElement('button');
    document.body.appendChild(prior);
    prior.focus();

    act(() => requestDocPanelTab('problems', { scope: 'doc' }));
    expect(document.activeElement).toBe(prior);

    act(() => requestDocPanelTab('problems', { scope: 'doc', focus: 'panel' }));
    expect(document.activeElement).toBe(screen.getByTestId('problems-panel'));
    prior.remove();
  });

  test('a latched scope is spent once, not re-applied to the next panel', async () => {
    runLintAuditImpl = async () =>
      auditResult({ files: [{ file: 'guides/setup.md', diagnostics: [diag({})] }] });
    act(() => requestDocPanelTab('problems', { scope: 'project' }));
    const first = render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());
    first.unmount();

    render(<ProblemsPanel docName="notes" diagnostics={[]} />);

    expect(screen.getByTestId('panel-scope-doc').getAttribute('data-state')).toBe('on');
  });

  test('a live panel consumes the scope, leaving nothing for the next mount', async () => {
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    await showProjectScope();

    act(() => requestDocPanelTab('problems', { scope: 'doc' }));
    cleanup();
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);

    expect(screen.getByTestId('panel-scope-doc').getAttribute('data-state')).toBe('on');
  });

  test('stops honoring scoped requests once the panel unmounts', () => {
    runLintAuditImpl = async () => auditResult();
    const { unmount } = render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    unmount();

    act(() => requestDocPanelTab('problems', { scope: 'project' }));

    expect(auditCalls).toBe(0);
  });
});

describe('ProblemsPanel — project scope: collapse and expand-all', () => {
  const twoFileAudit = () =>
    auditResult({
      files: [
        {
          file: 'guides/setup.md',
          diagnostics: [diag({ code: 'pattern', message: 'Pattern mismatch', line: 8 })],
        },
        { file: 'notes.md', diagnostics: [diag({ line: 2, message: 'Wrong type' })] },
      ],
      fileCount: 5,
      warningCount: 2,
    });

  test('file groups mount collapsed: headers with counts, contents unmounted', async () => {
    runLintAuditImpl = async () => twoFileAudit();
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());

    const groups = screen.getAllByTestId('problems-audit-group');
    expect(groups).toHaveLength(2);
    for (const group of groups) expect(group.getAttribute('data-state')).toBe('closed');
    expect(screen.queryByText('Pattern mismatch')).toBeNull();
    expect(screen.queryByTestId('problems-source-tag')).toBeNull();
    expect(screen.getByText('notes.md')).toBeTruthy();
    expect(groups[0]?.querySelector('[data-testid="problems-audit-file-count"]')?.textContent).toBe(
      '1',
    );
    expect(screen.getByTestId('problems-audit-expand-toggle').getAttribute('aria-label')).toBe(
      'Expand all file groups',
    );
  });

  test('expand-all opens every group and mounts its rows; collapse-all closes them', async () => {
    runLintAuditImpl = async () => twoFileAudit();
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());

    fireEvent.click(screen.getByTestId('problems-audit-expand-toggle'));
    for (const group of screen.getAllByTestId('problems-audit-group'))
      expect(group.getAttribute('data-state')).toBe('open');
    expect(screen.getByText('Pattern mismatch')).toBeTruthy();
    expect(screen.getByText('Wrong type')).toBeTruthy();
    expect(screen.getByTestId('problems-audit-expand-toggle').getAttribute('aria-label')).toBe(
      'Collapse all file groups',
    );

    fireEvent.click(screen.getByTestId('problems-audit-expand-toggle'));
    for (const group of screen.getAllByTestId('problems-audit-group'))
      expect(group.getAttribute('data-state')).toBe('closed');
    expect(screen.queryByText('Pattern mismatch')).toBeNull();
    expect(screen.getByTestId('problems-audit-expand-toggle').getAttribute('aria-label')).toBe(
      'Expand all file groups',
    );
  });

  test('a single group expands on its own without opening the others', async () => {
    runLintAuditImpl = async () => twoFileAudit();
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());

    expandGroup('guides/setup.md');
    const groups = screen.getAllByTestId('problems-audit-group');
    const setup = groups.find((g) => g.textContent?.includes('guides/setup.md'));
    const notes = groups.find((g) => g.textContent?.includes('notes.md'));
    expect(setup?.getAttribute('data-state')).toBe('open');
    expect(notes?.getAttribute('data-state')).toBe('closed');
    expect(screen.getByText('Pattern mismatch')).toBeTruthy();
    expect(screen.queryByText('Wrong type')).toBeNull();
    expect(screen.getByTestId('problems-audit-expand-toggle').getAttribute('aria-label')).toBe(
      'Expand all file groups',
    );
  });

  test('the expand/collapse-all control is absent when the audit is clean', async () => {
    runLintAuditImpl = async () => auditResult({ files: [], fileCount: 3 });
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(screen.getByText('No problems across 3 documents.')).toBeTruthy());
    expect(screen.queryByTestId('problems-audit-expand-toggle')).toBeNull();
  });
});

describe('ProblemsPanel — local-target findings', () => {
  const fileLink = (line: number) =>
    localTargetDiag({
      line,
      role: 'link',
      targetKind: 'file',
      resolvedTarget: 'docs/spec.pdf',
      message: 'Link target "docs/spec.pdf" does not resolve to an existing file.',
    });
  const imageEmbed = (line: number) =>
    localTargetDiag({
      line,
      role: 'image',
      targetKind: 'file',
      resolvedTarget: 'assets/logo.png',
      message: 'Image target "assets/logo.png" does not resolve to an existing file.',
    });
  const unresolvableLink = (line: number) =>
    localTargetDiag({
      line,
      role: 'link',
      targetKind: 'unknown',
      reason: 'unresolvable',
      message: 'Link target "../../etc/passwd" could not be resolved to a project-local target.',
    });

  test('reads file, image, unresolvable, and document kinds apart from the evidence', () => {
    render(
      <ProblemsPanel
        docName="notes"
        diagnostics={[
          diag({ line: 1 }),
          linkDiag({ line: 2 }),
          fileLink(3),
          imageEmbed(4),
          unresolvableLink(5),
        ]}
      />,
    );
    const tags = screen.getAllByTestId('problems-source-tag');
    expect(tags.map((tag) => tag.textContent)).toEqual([
      'frontmatter',
      'links',
      'links',
      'links',
      'links',
    ]);
    expect(tags.map((tag) => tag.getAttribute('data-target-kind'))).toEqual([
      null,
      'document',
      'file',
      'image',
      'unresolvable',
    ]);
  });

  test('never offers Create page for file, image, or unresolvable findings', () => {
    render(
      <ProblemsPanel
        docName="notes"
        diagnostics={[fileLink(3), imageEmbed(4), unresolvableLink(5), linkDiag({ line: 6 })]}
      />,
    );
    const created = screen.getAllByTestId('problems-create-page');
    expect(created).toHaveLength(1);
  });

  test('offers Create page for a reference-style missing document and creates that doc', async () => {
    render(
      <ProblemsPanel
        docName="notes"
        diagnostics={[
          localTargetDiag({
            line: 3,
            role: 'link',
            targetKind: 'document',
            sourceForm: 'markdown-reference',
            resolvedTarget: 'guides/setup',
            reason: 'no-such-doc',
            linkTarget: 'guides/setup',
            message: 'Link target "guides/setup" does not resolve to an existing document.',
            definition: { line: 20, label: 'setup' },
          }),
        ]}
      />,
    );
    expect(screen.getByTestId('problems-source-tag').getAttribute('data-target-kind')).toBe(
      'document',
    );
    fireEvent.click(screen.getByTestId('problems-create-page'));
    await waitFor(() =>
      expect(createPageCalls).toEqual([{ initialDir: '', suggestedName: 'guides/setup' }]),
    );
    expect(addPageCalls).toEqual(['guides/setup']);
  });

  test('a stray create target on an image finding still surfaces no Create page', () => {
    render(
      <ProblemsPanel
        docName="notes"
        diagnostics={[
          localTargetDiag({
            line: 3,
            role: 'image',
            targetKind: 'file',
            resolvedTarget: 'assets/logo.png',
            linkTarget: 'assets/logo.png',
            message: 'Image target "assets/logo.png" does not resolve to an existing file.',
          }),
        ]}
      />,
    );
    expect(screen.queryByTestId('problems-create-page')).toBeNull();
  });

  test('a file finding click-jumps to its authored occurrence', () => {
    let received: { docName: string; line: number; column: number } | null = null;
    const listener = (e: Event) => {
      received = (e as CustomEvent<LintNavDetail>).detail;
    };
    window.addEventListener(LINT_NAV_EVENT, listener);
    try {
      render(<ProblemsPanel docName="notes" diagnostics={[fileLink(7)]} />);
      fireEvent.click(screen.getByRole('button', { name: /does not resolve to an existing file/ }));
      expect(received).toEqual({ docName: 'notes', line: 7, column: 1, source: 'links' });
    } finally {
      window.removeEventListener(LINT_NAV_EVENT, listener);
    }
  });

  test('keeps the finding message in the row accessible name and hides the kind glyph', () => {
    render(<ProblemsPanel docName="notes" diagnostics={[imageEmbed(3)]} />);
    expect(
      screen.getByRole('button', {
        name: /Image target "assets\/logo.png" does not resolve to an existing file/,
      }),
    ).toBeTruthy();
    const glyph = screen.getByTestId('problems-source-tag').querySelector('svg');
    expect(glyph?.getAttribute('aria-hidden')).toBe('true');
  });

  test('project file groups surface file and image findings with gated actions', async () => {
    runLintAuditImpl = async () =>
      auditResult({
        files: [
          {
            file: 'guides/setup.md',
            diagnostics: [linkDiag({ line: 2 }), fileLink(4), imageEmbed(6)],
          },
        ],
        fileCount: 1,
        warningCount: 3,
      });
    render(<ProblemsPanel docName="notes" diagnostics={[]} />);
    fireEvent.click(screen.getByTestId('panel-scope-project'));
    await waitFor(() => expect(screen.getByText('guides/setup.md')).toBeTruthy());
    expandGroup('guides/setup.md');

    const kinds = screen
      .getAllByTestId('problems-source-tag')
      .map((tag) => tag.getAttribute('data-target-kind'));
    expect(kinds).toEqual(['document', 'file', 'image']);
    expect(screen.getAllByTestId('problems-create-page')).toHaveLength(1);
  });

  test('repeated image findings to one target group and never offer Create', () => {
    render(<ProblemsPanel docName="notes" diagnostics={[imageEmbed(3), imageEmbed(8)]} />);
    const group = screen.getByTestId('problems-duplicate-group');
    expect(group.textContent).toContain('2 instances');
    expect(screen.getByTestId('problems-source-tag').getAttribute('data-target-kind')).toBe(
      'image',
    );
    expect(screen.queryByTestId('problems-create-page')).toBeNull();
    fireEvent.click(group.querySelector('button') as HTMLElement);
    expect(
      screen.getByTestId('problems-duplicate-instances').querySelectorAll('button'),
    ).toHaveLength(2);
    expect(screen.queryByTestId('problems-create-page')).toBeNull();
  });
});
