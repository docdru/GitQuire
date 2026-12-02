import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import { createAppShellPolicies } from '@gitquire/core/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acceptedEncodings, createAppFiles } from './app-files.ts';

const INDEX = `<!doctype html><html><head><script>window.__x = 1;</script><script type="module" src="./assets/index-AbCdEf12.js"></script></head><body></body></html>`;
const SCRIPT = `console.log(${JSON.stringify('x'.repeat(4000))});`;

let dir: string;

function sha(text: string): string {
  return createHash('sha256').update(text).digest('base64url');
}
let server: Server;
let base: string;

interface Got {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function get(path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Got> {
  return new Promise((resolve, reject) => {
    const sent = request(`${base}${path}`, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
      );
    });
    sent.on('error', reject);
    sent.end();
  });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'gq-app-files-'));
  mkdirSync(join(dir, 'assets'), { recursive: true });
  mkdirSync(join(dir, 'icons'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), INDEX);
  writeFileSync(join(dir, 'index.html.gz'), gzipSync(INDEX));
  writeFileSync(join(dir, 'assets', 'index-AbCdEf12.js'), SCRIPT);
  writeFileSync(join(dir, 'assets', 'index-AbCdEf12.js.br'), brotliCompressSync(SCRIPT));
  writeFileSync(join(dir, 'assets', 'index-AbCdEf12.js.gz'), gzipSync(SCRIPT));
  writeFileSync(join(dir, 'assets', 'preview-frame.html'), '<!doctype html><p>frame</p>');
  writeFileSync(join(dir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(join(dir, 'icons', 'gitquire-192.png'), Buffer.from([137, 80, 78, 71]));
  writeFileSync(
    join(dir, 'precompressed.json'),
    JSON.stringify({ 'index.html': sha(INDEX), 'assets/index-AbCdEf12.js': sha(SCRIPT) }),
  );
  const files = createAppFiles(dir);
  server = createServer((req, res) => {
    if (!files.serve(req, res, (req.url ?? '/').split('?')[0] ?? '/')) {
      res.writeHead(599);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

describe('the app files the front door serves', () => {
  it('serves hashed files immutable for a year, in brotli or gzip as the browser accepts', async () => {
    const br = await get('/assets/index-AbCdEf12.js', { 'accept-encoding': 'gzip, deflate, br' });
    expect(br.status).toBe(200);
    expect(br.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(br.headers['content-encoding']).toBe('br');
    expect(br.headers.vary).toBe('Accept-Encoding');
    expect(br.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(brotliDecompressSync(br.body).toString()).toBe(SCRIPT);

    const gz = await get('/assets/index-AbCdEf12.js', { 'accept-encoding': 'gzip' });
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(gz.body).toString()).toBe(SCRIPT);
    expect(gz.headers.etag).toMatch(/-gzip"$/);
    expect(br.headers.etag).toMatch(/-br"$/);
    const revalidated = await get('/assets/index-AbCdEf12.js', {
      'accept-encoding': 'br',
      'if-none-match': String(br.headers.etag),
    });
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.etag).toBe(br.headers.etag);

    const plain = await get('/assets/index-AbCdEf12.js', { 'accept-encoding': 'br;q=0, identity' });
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.body.toString()).toBe(SCRIPT);
    expect(plain.headers['content-length']).toBe(String(SCRIPT.length));
  });

  it('revalidates index.html and every file without a hash in its name', async () => {
    for (const path of ['/', '/index.html', '/assets/preview-frame.html', '/favicon.svg']) {
      const answer = await get(path);
      expect(answer.status, path).toBe(200);
      expect(answer.headers['cache-control'], path).toBe('no-cache');
      expect(answer.headers.etag, path).toMatch(/^"[A-Za-z0-9_-]+"$/);
    }
  });

  it('answers 304 to a matching ETag, without a body', async () => {
    const first = await get('/');
    const again = await get('/', { 'if-none-match': String(first.headers.etag) });
    expect(again.status).toBe(304);
    expect(again.body.length).toBe(0);
    expect(again.headers['cache-control']).toBe('no-cache');
    const changed = await get('/', { 'if-none-match': '"other"' });
    expect(changed.status).toBe(200);
  });

  it('sends index.html with the same Content-Security-Policy the wiki process sends', async () => {
    const policyFor = createAppShellPolicies(dir, () => {});
    const file = join(dir, 'index.html');
    const stats = statSync(file);
    const expected = policyFor({ file, stats: { size: stats.size, mtimeMs: stats.mtimeMs } });
    expect(expected).toContain("script-src 'self'");
    expect(expected).toContain('sha256-');
    expect((await get('/')).headers['content-security-policy']).toBe(expected);
    const frame = join(dir, 'assets', 'preview-frame.html');
    const frameStats = statSync(frame);
    expect((await get('/assets/preview-frame.html')).headers['content-security-policy']).toBe(
      policyFor({ file: frame, stats: { size: frameStats.size, mtimeMs: frameStats.mtimeMs } }),
    );
    expect(
      (await get('/assets/index-AbCdEf12.js')).headers['content-security-policy'],
    ).toBeUndefined();
  });

  it('uses a compressed copy only for the file it was made from', async () => {
    writeFileSync(join(dir, 'assets', 'index-AbCdEf12.js'), `${SCRIPT};`);
    const files = createAppFiles(dir);
    const local = createServer((req, res) => {
      files.serve(req, res, '/assets/index-AbCdEf12.js');
    });
    await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', () => resolve()));
    const address = local.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const answer = await new Promise<Got>((resolve, reject) => {
      request(
        `http://127.0.0.1:${port}/`,
        { headers: { 'accept-encoding': 'br, gzip' } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
            }),
          );
        },
      )
        .on('error', reject)
        .end();
    });
    await new Promise<void>((resolve) => local.close(() => resolve()));
    expect(answer.headers['content-encoding']).toBeUndefined();
    expect(answer.body.toString()).toBe(`${SCRIPT};`);
  });

  it('serves no compressed copy without the build manifest, and never the manifest itself', () => {
    rmSync(join(dir, 'precompressed.json'));
    const files = createAppFiles(dir);
    expect(files.has('/precompressed.json')).toBe(false);
    expect(files.has('/assets/index-AbCdEf12.js')).toBe(true);
  });

  it('answers HEAD without a body and refuses other methods', async () => {
    const head = await get('/assets/index-AbCdEf12.js', {}, 'HEAD');
    expect(head.status).toBe(200);
    expect(head.body.length).toBe(0);
    expect((await get('/assets/index-AbCdEf12.js', {}, 'POST')).status).toBe(405);
  });

  it('serves nothing it was not built with: no compressed copies by name, no paths outside', async () => {
    for (const path of [
      '/assets/index-AbCdEf12.js.br',
      '/assets/missing-AbCdEf12.js',
      '/assets%2Findex-AbCdEf12.js',
    ]) {
      expect((await get(path)).status, path).toBe(599);
    }
    const files = createAppFiles(dir);
    for (const path of ['/../index.html', '/assets/../index.html', 'index.html', '/assets\\x']) {
      expect(files.has(path), path).toBe(false);
    }
    expect(files.isShellFirst('/assets/index-AbCdEf12.js')).toBe(true);
    expect(files.isShellFirst('/icons/gitquire-192.png')).toBe(true);
    expect(files.isShellFirst('/favicon.svg')).toBe(true);
    expect(files.isShellFirst('/')).toBe(false);
    expect(files.isShellFirst('/index.html')).toBe(false);
    expect(files.isShellFirst('/assets/not-built-AbCdEf12.png')).toBe(false);
  });

  it('reads Accept-Encoding with weights', () => {
    expect(acceptedEncodings('gzip;q=0.5, br')).toEqual(['br', 'gzip']);
    expect(acceptedEncodings('br;q=0.1, gzip;q=1')).toEqual(['gzip', 'br']);
    expect(acceptedEncodings('gzip, br')).toEqual(['br', 'gzip']);
    expect(acceptedEncodings('br;q=0')).toEqual([]);
    expect(acceptedEncodings(undefined)).toEqual([]);
    expect(acceptedEncodings(['gzip', 'deflate'])).toEqual(['gzip']);
  });
});
