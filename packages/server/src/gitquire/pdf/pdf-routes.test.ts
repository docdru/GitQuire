import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createPdfDerived, type PdfDerived } from './pdf-derived.ts';
import { createPdfRoutes, resolveWikiPdf } from './pdf-routes.ts';
import { samplePdf } from './pdf-sample.test-helper.ts';
import type { RunTool } from './pdf-tools.ts';

const fakeRun: RunTool = async (command, args) => {
  if (command === 'pdftoppm') writeFileSync(`${args[args.length - 1]}.png`, 'PNGDATA');
  return { ok: true, stdout: Buffer.from('Pages: 3\n') };
};

describe('resolveWikiPdf', () => {
  const root = mkdtempSync(join(tmpdir(), 'gq-pdf-resolve-'));
  const outside = mkdtempSync(join(tmpdir(), 'gq-pdf-outside-'));
  writeFileSync(join(outside, 'secret.pdf'), samplePdf(['s']));
  mkdirSync(join(root, 'notes.assets'));
  writeFileSync(join(root, 'notes.assets', 'r.pdf'), samplePdf(['r']));
  mkdirSync(join(root, '.gitquire', 'local', 'pdf'), { recursive: true });
  writeFileSync(join(root, '.gitquire', 'local', 'pdf', 'x.pdf'), samplePdf(['x']));
  symlinkSync(join(outside, 'secret.pdf'), join(root, 'escape.pdf'));
  writeFileSync(join(root, 'hidden.pdf'), samplePdf(['h']));
  writeFileSync(join(root, 'page.md'), '# p');

  test('finds a PDF in the wiki', () => {
    expect(resolveWikiPdf(root, 'notes.assets/r.pdf')).toMatchObject({
      ok: true,
      path: 'notes.assets/r.pdf',
    });
    expect(resolveWikiPdf(root, '/notes.assets/r.pdf')).toMatchObject({ ok: true });
  });

  test.each([
    [null, 400],
    ['../outside/secret.pdf', 400],
    ['page.md', 400],
    ['missing.pdf', 404],
    ['.gitquire/local/pdf/x.pdf', 404],
    ['escape.pdf', 404],
  ] as const)('refuses %s with %i', (path, status) => {
    expect(resolveWikiPdf(root, path)).toEqual({ ok: false, status });
  });

  test('refuses a file the wiki hides', () => {
    const filter = {
      isExcluded: (path: string) => path === 'hidden.pdf',
      isDirExcluded: () => false,
    };
    expect(resolveWikiPdf(root, 'hidden.pdf', filter)).toEqual({ ok: false, status: 404 });
  });
});

describe('PDF routes', () => {
  let server: Server;
  let base: string;
  let derived: PdfDerived;

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gq-pdf-routes-'));
    writeFileSync(join(dir, 'r.pdf'), samplePdf(['one', 'two', 'three']));
    derived = createPdfDerived({ projectDir: dir, run: fakeRun });
    const routes = createPdfRoutes({ contentDir: dir, derived: () => derived });
    server = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      routes.route(req, res, path).then((handled) => {
        if (!handled) {
          res.writeHead(404);
          res.end();
        }
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    derived.stop();
    await new Promise<void>((done) => server.close(() => done()));
  });

  test('facts give the page count, size and hash', async () => {
    const res = await fetch(`${base}/api/gitquire/pdf/facts?path=r.pdf`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ path: 'r.pdf', pages: 3, thumbnail: true, failed: null });
    expect(body.hash).toMatch(/^[0-9a-f]{40}$/);
  });

  test('the thumbnail is a PNG with an ETag, and answers 304 when unchanged', async () => {
    const res = await fetch(`${base}/api/gitquire/pdf/thumbnail?path=r.pdf`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await res.text()).toBe('PNGDATA');
    const etag = res.headers.get('etag') ?? '';
    expect(etag).toMatch(/^"[0-9a-f]{40}-small"$/);
    const again = await fetch(`${base}/api/gitquire/pdf/thumbnail?path=r.pdf`, {
      headers: { 'If-None-Match': etag },
    });
    expect(again.status).toBe(304);
  });

  test('unknown files and bad paths are refused', async () => {
    expect((await fetch(`${base}/api/gitquire/pdf/thumbnail?path=nope.pdf`)).status).toBe(404);
    expect((await fetch(`${base}/api/gitquire/pdf/facts?path=../x.pdf`)).status).toBe(400);
    expect((await fetch(`${base}/api/gitquire/pdf/facts`, { method: 'POST' })).status).toBe(404);
  });
});
