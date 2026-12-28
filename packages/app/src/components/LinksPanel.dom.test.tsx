import type { ForwardLinksSuccess } from '@gitquire/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render as rtlRender, screen } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { renderLinguiTemplate } from '@/test-utils/lingui-mock';

const linguiMacroMock = {
  t: renderLinguiTemplate,
  msg: renderLinguiTemplate,
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: renderLinguiTemplate }),
};
vi.doMock('@lingui/core/macro', () => linguiMacroMock);
vi.doMock('@lingui/react/macro', () => linguiMacroMock);

vi.doMock('@/components/PageListContext', () => ({
  usePageList: () => ({
    error: null,
    pages: new Set(['notes']),
    folderPaths: new Set<string>(),
    pagesBySlug: new Map<string, string>(),
    pagesByBasename: new Map<string, string>(),
    loading: false,
    addPage: () => {},
  }),
}));

const { LinksPanel } = await import('./LinksPanel');

type FetchResult = { ok: boolean; status: number; body: unknown };

let forwardLinksResult: FetchResult;
let backlinksResult: FetchResult;

function fakeResponse({ ok, status, body }: FetchResult): Response {
  return { ok, status, json: async () => body } as unknown as Response;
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
  forwardLinksResult = { ok: true, status: 200, body: forwardLinksBody() };
  backlinksResult = { ok: true, status: 200, body: { docName: 'notes', backlinks: [] } };
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/forward-links')) return fakeResponse(forwardLinksResult);
    if (url.startsWith('/api/backlinks')) return fakeResponse(backlinksResult);
    return fakeResponse({ ok: false, status: 404, body: null });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('LinksPanel section counts', () => {
  test('a failed section drops its count while a healthy sibling keeps one', async () => {
    backlinksResult = {
      ok: false,
      status: 503,
      body: {
        type: 'urn:ok:error:backlink-index-not-configured',
        title: 'Backlink index is not ready',
        status: 503,
      },
    };
    render(<LinksPanel docName="notes" />);
    await screen.findByText('Backlink index is not ready');

    const countFor = (title: string) =>
      screen.getByText(title).closest('button')?.querySelector('[data-slot="panel-count"]') ?? null;
    expect(countFor('Backlinks')).toBeNull();
    expect(countFor('Outgoing')?.textContent).toBe('0');
  });

  test('a section whose fetch failed shows no count beside its error', async () => {
    forwardLinksResult = {
      ok: false,
      status: 503,
      body: {
        type: 'urn:ok:error:derived-index-unavailable',
        title: 'Local file index is not ready',
        status: 503,
      },
    };
    render(<LinksPanel docName="notes" />);
    await screen.findByText('Local file index is not ready');
    await screen.findByText('No pages link here yet.');

    const countFor = (title: string) =>
      screen.getByText(title).closest('button')?.querySelector('[data-slot="panel-count"]') ?? null;
    expect(countFor('Backlinks')?.textContent).toBe('0');
    expect(countFor('Outgoing')).toBeNull();
  });
});
