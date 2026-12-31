import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { DownloadedImage, WebImageResult } from '../gitquire/web-image-download.ts';
import { rewriteWebImages } from '../gitquire/web-images.ts';
import { getLogger } from '../logger.ts';
import { createAssetService } from '../services/assets.ts';
import { createWebImageRoutes, type WebImageRouteDeps } from './web-image-routes.ts';

const PAGE = 'notes/Trip';
let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gq-web-images-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function picture(content: string): WebImageResult {
  const bytes = Buffer.from(`<svg>${content}</svg>`);
  const image: DownloadedImage = { bytes, sha: content, extension: 'svg' };
  return { ok: true, image };
}

function writePage(markdown: string): string {
  const path = join(dir, `${PAGE}.md`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, markdown);
  return path;
}

async function downloadImages(
  docName: string,
  results: Record<string, WebImageResult>,
  overrides: Partial<WebImageRouteDeps> = {},
  urls?: string[],
) {
  const pagePath = join(dir, `${PAGE}.md`);
  const download = vi.fn(
    async (url: string): Promise<WebImageResult> =>
      results[url] ?? { ok: false, reason: 'not-found' },
  );
  const attribute = vi.fn();
  const group = createWebImageRoutes({
    contentDir: dir,
    projectDir: dir,
    log: getLogger('test'),
    conflicts: { findByDocName: () => undefined, findByFile: () => undefined },
    getPrincipal: undefined,
    getFileIndex: () => new Map([[PAGE, {}]]),
    assetService: createAssetService({
      contentDir: dir,
      getAttachmentFolderPath: () => './assets',
    }),
    takeInPaths: async () => {},
    commitOkArtifactWrite: async () => {},
    invalidateReferencedAssetsCache: () => {},
    toManagedRenamePublicError: () => ({
      status: 500,
      type: 'urn:ok:error:internal-server-error',
      error: 'x',
    }),
    attributeRenameWriteToActor: attribute,
    readCurrentDocumentContent: () => readFileSync(pagePath, 'utf8'),
    _replaceImageUrls: async (name: string, paths: ReadonlyMap<string, string>) => {
      const { markdown, rewrites } = rewriteWebImages(readFileSync(pagePath, 'utf8'), paths);
      writeFileSync(pagePath, markdown);
      return [{ docName: name, rewrites }];
    },
    download,
    ...overrides,
  } as unknown as WebImageRouteDeps);
  const req = Readable.from(
    Buffer.from(JSON.stringify({ docName, urls })),
  ) as unknown as IncomingMessage;
  req.method = 'POST';
  req.url = '/api/download-images';
  req.headers = { host: 'localhost', 'content-type': 'application/json' };
  const captured = { status: 0, body: '' };
  const res = {
    writeHead(status: number) {
      captured.status = status;
    },
    end(body?: string) {
      captured.body = body ?? '';
    },
  } as unknown as ServerResponse;
  await group.table.resolve('/api/download-images')?.dispatch?.(req, res);
  return { status: captured.status, body: JSON.parse(captured.body), download, attribute };
}

describe('/api/download-images', () => {
  test('stores each image once beside the page and keeps the ones that failed', async () => {
    const a = 'https://example.org/a.svg';
    const b = 'https://example.org/b.svg';
    const page = writePage(`![a](${a})\n\n![b](${b})\n\n![a](${a})\n`);
    const { status, body, download, attribute } = await downloadImages(PAGE, { [a]: picture('a') });
    expect(status).toBe(200);
    expect(body).toEqual({
      found: 2,
      downloaded: 1,
      failed: [{ url: b, reason: 'not-found' }],
    });
    expect(download).toHaveBeenCalledTimes(2);
    const [, reference = ''] = /!\[a\]\(\/([^)]+)\)/.exec(readFileSync(page, 'utf8')) ?? [];
    expect(readFileSync(page, 'utf8')).toBe(
      `![a](/${reference})\n\n![b](${b})\n\n![a](/${reference})\n`,
    );
    expect(readFileSync(join(dir, reference), 'utf8')).toBe('<svg>a</svg>');
    expect(attribute.mock.calls[0]?.[1]).toBe(`Downloaded 1 image in ${PAGE}`);
  });

  test('downloads only the requested images that are on the page', async () => {
    const a = 'https://example.org/a.svg?x=1&y=2';
    const b = 'https://example.org/b.svg';
    writePage(`![a](https://example.org/a.svg?x=1\\&y=2)\n\n![b](${b})\n`);
    const { body, download } = await downloadImages(PAGE, { [a]: picture('a') }, {}, [
      a,
      'https://example.org/elsewhere.svg',
    ]);
    expect(body).toEqual({ found: 1, downloaded: 1, failed: [] });
    expect(download.mock.calls.map(([url]) => url)).toEqual([a]);
  });

  test('changes nothing on a page without web images', async () => {
    const page = writePage('![a](/assets/a.png)\n');
    const { body, attribute } = await downloadImages(PAGE, {});
    expect(body).toEqual({ found: 0, downloaded: 0, failed: [] });
    expect(readFileSync(page, 'utf8')).toBe('![a](/assets/a.png)\n');
    expect(attribute).not.toHaveBeenCalled();
  });

  test('answers 404 for an unknown page', async () => {
    expect((await downloadImages('nope', {})).status).toBe(404);
  });

  test('downloads nothing while the page is in conflict', async () => {
    writePage('![a](https://example.org/a.svg)\n');
    const { status, download } = await downloadImages(
      PAGE,
      {},
      {
        conflicts: {
          findByDocName: () => ({ file: `${PAGE}.md` }),
        } as unknown as WebImageRouteDeps['conflicts'],
      },
    );
    expect(status).toBe(409);
    expect(download).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'notes/assets'))).toBe(false);
  });
});
