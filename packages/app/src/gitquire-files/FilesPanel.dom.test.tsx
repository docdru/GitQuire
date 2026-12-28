import type { ForwardLinkLocalTarget, ForwardLinksSuccess } from '@gitquire/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render as rtlRender, screen } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { LintNavDetail } from '@/components/ProblemsPanel';
import { TooltipProvider } from '@/components/ui/tooltip';
import { hashFromAssetPath } from '@/lib/doc-hash';
import { renderLinguiTemplate } from '@/test-utils/lingui-mock';

const linguiMacroMock = {
  t: renderLinguiTemplate,
  msg: renderLinguiTemplate,
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: renderLinguiTemplate }),
};
vi.doMock('@lingui/core/macro', () => linguiMacroMock);
vi.doMock('@lingui/react/macro', () => linguiMacroMock);

let assetPaths = new Set<string>();
const LINT_NAV_EVENT = 'open-knowledge:lint-nav';
vi.doMock('@/components/ProblemsPanel', () => ({ LINT_NAV_EVENT }));

const rememberedIntents: { docName: string; detail: LintNavDetail }[] = [];
vi.doMock('@/editor/source-editor-navigation', () => ({
  rememberPendingSourceNavigation: (
    docName: string,
    intent: { kind: string; detail: LintNavDetail },
  ) => {
    rememberedIntents.push({ docName, detail: intent.detail });
  },
}));

vi.doMock('@/components/PageListContext', () => ({
  usePageList: () => ({
    error: null,
    pages: new Set(['notes']),
    assetPaths,
    filePaths: new Set<string>(),
    folderPaths: new Set<string>(),
    pagesBySlug: new Map<string, string>(),
    pagesByBasename: new Map<string, string>(),
    loading: false,
    addPage: () => {},
  }),
}));

vi.doMock('@/lib/config-provider', () => ({ useConfigContext: () => ({ merged: null }) }));

const { FilesPanel } = await import('./FilesPanel');

type FetchResult = { ok: boolean; status: number; body: unknown };

let forwardLinksResult: FetchResult;
const navEvents: LintNavDetail[] = [];

function onNav(e: Event) {
  navEvents.push((e as CustomEvent<LintNavDetail>).detail);
}

function fakeResponse({ ok, status, body }: FetchResult): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

function localTarget(overrides: Partial<ForwardLinkLocalTarget> = {}): ForwardLinkLocalTarget {
  return {
    role: 'link',
    sourceForm: 'markdown-inline',
    targetKind: 'file',
    href: 'assets/data.csv',
    resolvedTarget: 'assets/data.csv',
    status: 'exact',
    reason: null,
    resolutionMethod: 'source-relative',
    fallbackTarget: null,
    range: { start: 10, end: 40 },
    line: 3,
    column: 5,
    definition: null,
    ...overrides,
  };
}

function forwardLinksBody(over: Partial<ForwardLinksSuccess> = {}): ForwardLinksSuccess {
  return { docName: 'notes', forwardLinks: [], localTargets: [], ...over };
}

function render(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(
    <QueryClientProvider client={client}>
      <TooltipProvider>{ui}</TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  rememberedIntents.length = 0;
  navEvents.length = 0;
  window.addEventListener(LINT_NAV_EVENT, onNav);
  forwardLinksResult = { ok: true, status: 200, body: forwardLinksBody() };
  assetPaths = new Set();
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/forward-links')) return fakeResponse(forwardLinksResult);
    return fakeResponse({ ok: false, status: 404, body: null });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  window.removeEventListener(LINT_NAV_EVENT, onNav);
  cleanup();
  vi.restoreAllMocks();
});

describe('FilesPanel', () => {
  test('lists each file once with its folder, and opens it', async () => {
    const photo = { role: 'image', href: 'photo.png', resolvedTarget: 'notes.assets/photo.png' };
    forwardLinksResult.body = forwardLinksBody({
      localTargets: [
        localTarget(photo),
        localTarget({ ...photo, range: { start: 80, end: 90 }, line: 9 }),
        localTarget({ href: 'shared/plan.pdf', resolvedTarget: 'shared/plan.pdf' }),
      ],
    });
    render(<FilesPanel docName="notes" />);

    const links = await screen.findAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['photo.png', 'plan.pdf']);
    expect(links[0]?.getAttribute('href')).toBe(hashFromAssetPath('notes.assets/photo.png'));
    expect(screen.getByText('notes.assets')).toBeTruthy();
    expect(screen.getByText('shared')).toBeTruthy();
    expect(screen.queryByText('Stored but not used')).toBeNull();
  });

  test('leads to the place on the page', async () => {
    forwardLinksResult.body = forwardLinksBody({ localTargets: [localTarget()] });
    render(<FilesPanel docName="notes" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Go to data.csv on the page' }));
    const detail = { docName: 'notes', line: 4, column: 6, source: 'links' };
    expect(navEvents).toEqual([detail]);
    expect(rememberedIntents).toEqual([{ docName: 'notes', detail }]);
  });

  test('a missing file is marked and leads to its reference', async () => {
    forwardLinksResult.body = forwardLinksBody({
      localTargets: [localTarget({ status: 'missing', reason: 'no-such-file' })],
    });
    render(<FilesPanel docName="notes" />);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Missing: data.csv. Go to its place on the page' }),
    );
    expect(navEvents).toHaveLength(1);
    expect(screen.queryByRole('link')).toBeNull();
  });

  test('lists files in the page folder that the page does not use', async () => {
    assetPaths = new Set(['notes.assets/old.png', 'notes.assets/data.csv', 'other.assets/x.png']);
    forwardLinksResult.body = forwardLinksBody({
      localTargets: [localTarget({ resolvedTarget: 'notes.assets/data.csv' })],
    });
    render(<FilesPanel docName="notes" />);

    expect(await screen.findByText('Stored but not used')).toBeTruthy();
    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
      'data.csv',
      'old.png',
    ]);
  });

  test('says when the page has no files, and when the list could not be loaded', async () => {
    const first = render(<FilesPanel docName="notes" />);
    expect(await screen.findByText('This page has no images or attached files.')).toBeTruthy();
    first.unmount();

    forwardLinksResult = {
      ok: false,
      status: 503,
      body: {
        type: 'urn:ok:error:derived-index-unavailable',
        title: 'Local file index is not ready',
        status: 503,
      },
    };
    render(<FilesPanel docName="notes" />);
    expect(await screen.findByText('Local file index is not ready')).toBeTruthy();
  });

  test('a response without file details is called out', async () => {
    forwardLinksResult.body = { docName: 'notes', forwardLinks: [] };
    render(<FilesPanel docName="notes" />);
    expect(await screen.findByText("Attachment details aren't available yet.")).toBeTruthy();
  });
});
