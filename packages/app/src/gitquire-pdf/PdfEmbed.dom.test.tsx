import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, describe, expect, test, vi } from 'vitest';

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMock }));

import { JsxComponentHostProvider } from '@/editor/components/jsx-host-context';
import { setEditorDocName } from '@/editor/extensions/doc-context';
import { PdfEmbed, setPdfEmbedMode } from './PdfEmbed';
import {
  hasBuiltInPdfViewer,
  pdfDownloadUrl,
  pdfFileUrl,
  pdfTargetFromSrc,
  pdfThumbnailUrl,
} from './pdf-urls';

afterEach(() => {
  cleanup();
});

function facts(body: unknown, status = 200): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}

const ready = { pages: 12, bytes: 1_468_006, thumbnail: true, failed: null };

function fakeEditor(editable = true) {
  const node = {
    type: { name: 'jsxComponent' },
    attrs: {
      kind: 'element',
      componentName: 'PdfEmbed',
      props: { src: 'a.pdf', mode: 'thumbnail' },
    },
  };
  const setNodeMarkup = vi.fn(() => 'tr');
  const dispatch = vi.fn();
  const editor = {
    isEditable: editable,
    state: { doc: { nodeAt: () => node }, tr: { setNodeMarkup } },
    view: { dispatch },
  } as unknown as Editor;
  return { editor, setNodeMarkup, dispatch };
}

describe('PdfEmbed', () => {
  test('a thumbnail shows the first page, page count and size, and loads no PDF (F7)', async () => {
    const fetchImpl = facts(ready);
    const { container } = render(
      <PdfEmbed src="/notes.assets/report.pdf" fetchImpl={fetchImpl} builtInViewer />,
    );
    const img = await screen.findByAltText('First page of report.pdf');
    expect(img.getAttribute('src')).toBe(
      '/api/gitquire/pdf/thumbnail?path=notes.assets%2Freport.pdf',
    );
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(screen.getByText('12 pages · 1.4 MB')).toBeTruthy();
    expect(container.querySelector('iframe')).toBeNull();
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/gitquire/pdf/facts?path=notes.assets%2Freport.pdf',
      expect.anything(),
    );
  });

  test('a reader opens a thumbnail for themselves without changing the page', async () => {
    const { editor, dispatch } = fakeEditor();
    render(
      <JsxComponentHostProvider value={{ editor, getPos: () => 3, addChild: null }}>
        <PdfEmbed src="/r.pdf#page=4" fetchImpl={facts(ready)} builtInViewer />
      </JsxComponentHostProvider>,
    );
    const thumb = await screen.findByTestId('pdf-embed-thumbnail');
    fireEvent.click(thumb);
    const frame = screen.getByTestId('pdf-viewer-frame');
    expect(frame.getAttribute('src')).toBe('/r.pdf#page=4');
    expect(frame.hasAttribute('sandbox')).toBe(false);
    expect(thumb.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(thumb);
    expect(screen.queryByTestId('pdf-viewer-frame')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
  });

  test('the switch saves the mode into the page', async () => {
    const { editor, setNodeMarkup, dispatch } = fakeEditor();
    render(
      <JsxComponentHostProvider value={{ editor, getPos: () => 7, addChild: null }}>
        <PdfEmbed src="/r.pdf" fetchImpl={facts(ready)} builtInViewer />
      </JsxComponentHostProvider>,
    );
    const toggle = await screen.findByRole('switch');
    expect(screen.getByLabelText('Show PDF')).toBe(toggle);
    fireEvent.click(toggle);
    expect(setNodeMarkup).toHaveBeenCalledWith(
      7,
      null,
      expect.objectContaining({
        props: expect.objectContaining({ mode: 'show', src: 'a.pdf' }),
        sourceDirty: true,
      }),
    );
    expect(dispatch).toHaveBeenCalledWith('tr');
  });

  test('the switch is off for a reader who cannot edit', async () => {
    const { editor } = fakeEditor(false);
    render(
      <JsxComponentHostProvider value={{ editor, getPos: () => 7, addChild: null }}>
        <PdfEmbed src="/r.pdf" fetchImpl={facts(ready)} builtInViewer />
      </JsxComponentHostProvider>,
    );
    expect(((await screen.findByRole('switch')) as HTMLButtonElement).disabled).toBe(true);
  });

  test('Show PDF uses the browser viewer, or the large first page with Open on phones', async () => {
    const { unmount } = render(
      <PdfEmbed src="/r.pdf" mode="show" fetchImpl={facts(ready)} builtInViewer />,
    );
    await waitFor(() => expect(screen.getByTestId('pdf-viewer-frame')).toBeTruthy());
    unmount();
    render(<PdfEmbed src="/r.pdf" mode="show" fetchImpl={facts(ready)} builtInViewer={false} />);
    await waitFor(() => expect(screen.getByTestId('pdf-viewer-fallback')).toBeTruthy());
    expect(screen.getByAltText('First page of r.pdf').getAttribute('src')).toContain('size=large');
    expect(screen.getByTestId('pdf-viewer-open').getAttribute('href')).toBe('/r.pdf');
  });

  test('a PDF without a preview still works as a link', async () => {
    render(
      <PdfEmbed
        src="/broken.pdf"
        fetchImpl={facts({
          pages: null,
          bytes: 10,
          thumbnail: false,
          failed: 'damaged or encrypted',
        })}
        builtInViewer
      />,
    );
    const link = await screen.findByTestId('pdf-embed-link');
    expect(link.getAttribute('href')).toBe('/broken.pdf');
    expect(screen.getByText('No preview for this PDF.')).toBeTruthy();
  });

  test('the bar has open and download links and is reachable by keyboard', async () => {
    render(<PdfEmbed src="/a b.pdf" label="Report" fetchImpl={facts(ready)} builtInViewer />);
    const bar = await screen.findByRole('toolbar');
    expect(bar.getAttribute('aria-label')).toBe('PDF Report');
    expect(screen.getByTestId('pdf-embed-open').getAttribute('href')).toBe('/a%20b.pdf');
    expect(screen.getByTestId('pdf-embed-download').getAttribute('download')).toBe('a b.pdf');
  });
});

describe('Replace file', () => {
  test('uploads the new PDF under the same name and shows its new thumbnail', async () => {
    const { editor } = fakeEditor();
    setEditorDocName(editor, 'notes');
    const calls: Array<{ url: string; body?: FormData }> = [];
    let hash = 'a'.repeat(40);
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body as FormData | undefined });
      if (url === '/api/upload') {
        hash = 'b'.repeat(40);
        return new Response(JSON.stringify({ src: 'r.pdf', path: 'notes.assets/r.pdf' }));
      }
      return new Response(JSON.stringify({ ...ready, hash }));
    }) as unknown as typeof fetch;
    render(
      <JsxComponentHostProvider value={{ editor, getPos: () => 1, addChild: null }}>
        <PdfEmbed src="/notes.assets/r.pdf" fetchImpl={fetchImpl} builtInViewer />
      </JsxComponentHostProvider>,
    );
    const img = await screen.findByAltText('First page of r.pdf');
    expect(img.getAttribute('src')).toContain(`&v=${'a'.repeat(40)}`);
    const input = screen.getByTestId('pdf-embed-replace-input') as HTMLInputElement;
    const file = new File(['%PDF-1.4'], 'new.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalled());
    const upload = calls.find((call) => call.url === '/api/upload');
    expect(upload?.body?.get('replace')).toBe('notes.assets/r.pdf');
    expect(upload?.body?.get('parentDocName')).toBe('notes.md');
    await waitFor(() =>
      expect(screen.getByAltText('First page of r.pdf').getAttribute('src')).toContain(
        `&v=${'b'.repeat(40)}`,
      ),
    );
  });

  test("shows the server's reason when the replacement is refused", async () => {
    const { editor } = fakeEditor();
    setEditorDocName(editor, 'notes');
    const fetchImpl = vi.fn(async (url: string) =>
      url === '/api/upload'
        ? new Response(
            JSON.stringify({ title: 'This file is larger than the upload limit of 25 MB.' }),
            {
              status: 413,
            },
          )
        : new Response(JSON.stringify(ready)),
    ) as unknown as typeof fetch;
    render(
      <JsxComponentHostProvider value={{ editor, getPos: () => 1, addChild: null }}>
        <PdfEmbed src="/r.pdf" fetchImpl={fetchImpl} builtInViewer />
      </JsxComponentHostProvider>,
    );
    const input = (await screen.findByTestId('pdf-embed-replace-input')) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'big.pdf')] } });
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        'This file is larger than the upload limit of 25 MB.',
      ),
    );
  });

  test('a reader who cannot edit has no Replace button', async () => {
    const { editor } = fakeEditor(false);
    render(
      <JsxComponentHostProvider value={{ editor, getPos: () => 1, addChild: null }}>
        <PdfEmbed src="/r.pdf" fetchImpl={facts(ready)} builtInViewer />
      </JsxComponentHostProvider>,
    );
    await screen.findByRole('switch');
    expect(screen.queryByTestId('pdf-embed-replace')).toBeNull();
  });
});

describe('helpers', () => {
  test('setPdfEmbedMode does nothing when the mode is already set', () => {
    const { editor, dispatch } = fakeEditor();
    expect(setPdfEmbedMode(editor, 1, 'thumbnail')).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });

  test('setPdfEmbedMode leaves other components alone', () => {
    const { editor, dispatch } = fakeEditor();
    const node = editor.state.doc.nodeAt(1) as unknown as { attrs: Record<string, unknown> };
    node.attrs.componentName = 'File';
    expect(setPdfEmbedMode(editor, 1, 'show')).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });

  test('targets', () => {
    expect(pdfTargetFromSrc('/a/b.pdf#page=2')).toEqual({ path: 'a/b.pdf', page: 2 });
    expect(pdfTargetFromSrc('./a/my%20b.pdf')).toEqual({ path: 'a/my b.pdf', page: null });
    expect(pdfTargetFromSrc('../x.pdf')).toBeNull();
    expect(pdfTargetFromSrc('a.png')).toBeNull();
  });

  test('under the front door every PDF address carries the wiki prefix', () => {
    const prefix = '/w/github/team/wiki';
    const target = { path: 'notes.assets/my report.pdf', page: 3 };
    expect(pdfFileUrl(target, prefix)).toBe(
      '/w/github/team/wiki/notes.assets/my%20report.pdf#page=3',
    );
    expect(pdfDownloadUrl(target, prefix)).toBe('/w/github/team/wiki/notes.assets/my%20report.pdf');
    expect(pdfThumbnailUrl(target, 'large', prefix)).toBe(
      '/w/github/team/wiki/api/gitquire/pdf/thumbnail?path=notes.assets%2Fmy%20report.pdf&size=large',
    );
  });

  test('a phone has no built-in viewer', () => {
    expect(hasBuiltInPdfViewer({ pdfViewerEnabled: true }, () => false)).toBe(true);
    expect(hasBuiltInPdfViewer({ pdfViewerEnabled: true }, () => true)).toBe(false);
    expect(hasBuiltInPdfViewer({ pdfViewerEnabled: false }, () => false)).toBe(false);
  });
});
