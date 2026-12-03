import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BootedServer } from '../../boot.ts';
import { bootCompositionRig } from '../../composition-rig.test-helper.ts';
import { classifyAssetDisposition, PDF_CSP } from '../../services/asset-classification.ts';
import { servedByLive } from '../drafts/model.ts';
import { proxyRequest } from '../process-pool/forward.ts';
import { samplePdf } from './pdf-sample.test-helper.ts';

const pdf = samplePdf(['Hello page one', 'Second page']);

function raw(
  port: number,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }> {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () =>
        done({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
      );
    });
    req.on('error', fail);
    req.end();
  });
}

describe('PDF responses', () => {
  let tmpRoot: string;
  let server: BootedServer;

  beforeAll(async () => {
    tmpRoot = await mkdtemp(resolve(tmpdir(), 'gq-pdf-serving-'));
    const contentDir = mkdtempSync(resolve(tmpRoot, 'content-'));
    writeFileSync(join(contentDir, 'notes.md'), '# Notes\n');
    mkdirSync(join(contentDir, 'notes.assets'));
    writeFileSync(join(contentDir, 'notes.assets', 'r.pdf'), pdf);
    server = await bootCompositionRig(contentDir);
    await server.ready;
  }, 60_000);

  afterAll(async () => {
    await server?.destroy();
    await rm(tmpRoot, { recursive: true, force: true });
  });

  test('are a PDF shown inline, never sniffed, framed only by GitQuire', async () => {
    const res = await raw(server.port, '/notes.assets/r.pdf');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe('inline');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBe("frame-ancestors 'self'");
    expect(res.body.equals(pdf)).toBe(true);
  });

  test('answer range requests, so a large PDF opens before it is loaded', async () => {
    const res = await raw(server.port, '/notes.assets/r.pdf', { Range: 'bytes=0-7' });
    expect(res.status).toBe(206);
    expect(res.headers['content-range']).toBe(`bytes 0-7/${pdf.length}`);
    expect(res.body.toString('latin1')).toBe('%PDF-1.4');
  });

  test('the policy holds for PDFs and leaves other files alone', () => {
    expect(classifyAssetDisposition('pdf', new Set(['pdf']))).toEqual({
      disposition: 'inline',
      csp: PDF_CSP,
      sandboxedHtml: false,
    });
    expect(classifyAssetDisposition('png', new Set(['png'])).csp).toBeNull();
  });
});

describe('PDFs through the front door', () => {
  let dir: string;
  let front: Server;
  let upstream: Server;
  let port: number;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'gq-pdf-forward-'));
    const socket = join(dir, 'up.sock');
    upstream = createServer((req, res) => {
      const range = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range ?? ''));
      if (range) {
        const start = Number(range[1]);
        const end = Number(range[2]);
        res.writeHead(206, {
          'content-type': 'application/pdf',
          'content-range': `bytes ${start}-${end}/${pdf.length}`,
          'content-length': String(end - start + 1),
        });
        res.end(pdf.subarray(start, end + 1));
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-length': String(pdf.length),
      });
      res.end(pdf);
    });
    await new Promise<void>((done) => upstream.listen(socket, done));
    front = createServer((req, res) => proxyRequest(req, res, socket, { compress: true }));
    await new Promise<void>((done) => front.listen(0, '127.0.0.1', done));
    const address = front.address();
    port = typeof address === 'object' && address !== null ? address.port : 0;
  });

  afterAll(async () => {
    for (const s of [front, upstream]) {
      s.closeAllConnections();
      await new Promise<void>((done) => s.close(() => done()));
    }
    rmSync(dir, { recursive: true, force: true });
  });

  test('a range request reaches the wiki and comes back unchanged, not compressed', async () => {
    const res = await raw(port, '/w/github/team/wiki/notes.assets/r.pdf', {
      Range: 'bytes=0-7',
      'Accept-Encoding': 'gzip',
    });
    expect(res.status).toBe(206);
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString('latin1')).toBe('%PDF-1.4');
  });

  test('a whole PDF is not compressed either', async () => {
    const res = await raw(port, '/r.pdf', { 'Accept-Encoding': 'gzip' });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.equals(pdf)).toBe(true);
  });
});

describe('PDFs in a draft', () => {
  test('the file, its facts and its thumbnail come from the draft, not the live wiki', () => {
    for (const path of [
      '/notes.assets/r.pdf',
      '/api/gitquire/pdf/facts',
      '/api/gitquire/pdf/thumbnail',
      '/api/upload',
    ]) {
      expect(servedByLive(path), path).toBe(false);
    }
  });
});
