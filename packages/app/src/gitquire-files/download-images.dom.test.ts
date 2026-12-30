import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { renderLinguiTemplate } from '@/test-utils/lingui-mock';

vi.doMock('@lingui/core/macro', () => ({
  t: renderLinguiTemplate,
  plural: (count: number, forms: { one: string; other: string }) =>
    (count === 1 ? forms.one : forms.other).replace('#', String(count)),
}));
const toast = {
  loading: vi.fn(() => 'toast-id'),
  success: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
};
vi.doMock('sonner', () => ({ toast }));

const { downloadPageImages } = await import('./download-images');

let answer: () => Response | Promise<Response>;
const fetchMock = vi.fn(async () => answer());

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

const failure = { url: 'https://example.org/b.png', reason: 'not-found' };

describe('downloadPageImages', () => {
  test('sends the page and says how many images were saved', async () => {
    answer = () => Response.json({ found: 2, downloaded: 2, failed: [] });
    await downloadPageImages('notes/Trip');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/download-images',
      expect.objectContaining({ body: JSON.stringify({ docName: 'notes/Trip' }) }),
    );
    expect(toast.success).toHaveBeenCalledWith('2 images saved as attachments', {
      id: 'toast-id',
    });
  });

  test('names the sites of images that could not be downloaded', async () => {
    answer = () => Response.json({ found: 2, downloaded: 1, failed: [failure] });
    await downloadPageImages('a');
    expect(toast.warning).toHaveBeenCalledWith('1 image saved as an attachment', {
      id: 'toast-id',
      description: '1 image could not be downloaded and keeps its web address (example.org)',
    });
  });

  test('says when there was nothing to download', async () => {
    answer = () => Response.json({ found: 0, downloaded: 0, failed: [] });
    await downloadPageImages('a');
    expect(toast.info).toHaveBeenCalledWith('This page has no web images.', { id: 'toast-id' });
  });

  test('reports an error answer', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    answer = () => new Response('', { status: 500 });
    await downloadPageImages('a');
    expect(toast.error).toHaveBeenCalledWith('Could not download the images.', {
      id: 'toast-id',
    });
  });

  test('ignores a second click while the page is being worked on', async () => {
    const release = Promise.withResolvers<Response>();
    answer = () => release.promise;
    const first = downloadPageImages('a');
    await downloadPageImages('a');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    release.resolve(Response.json({ found: 0, downloaded: 0, failed: [] }));
    await first;
  });
});
