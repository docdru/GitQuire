import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { relative, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BootedServer } from '../boot.ts';
import { bootCompositionRig } from '../composition-rig.test-helper.ts';
import { UPLOAD_MAX_ENV } from './upload-limit.ts';

let tmpRoot: string;
let contentDir: string;
let server: BootedServer;
let previousLimit: string | undefined;

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, resolve(entry.parentPath, entry.name)))
    .filter((path) => !path.startsWith('.git/'))
    .sort();
}

async function upload(name: string, bytes: Uint8Array): Promise<Response> {
  const form = new FormData();
  form.append('parentDocName', 'alpha.md');
  form.append('file', new Blob([bytes]), name);
  return fetch(`http://127.0.0.1:${server.port}/api/upload`, { method: 'POST', body: form });
}

beforeAll(async () => {
  previousLimit = process.env[UPLOAD_MAX_ENV];
  process.env[UPLOAD_MAX_ENV] = '1';
  tmpRoot = await mkdtemp(resolve(tmpdir(), 'gq-upload-limit-'));
  contentDir = mkdtempSync(resolve(tmpRoot, 'content-'));
  writeFileSync(resolve(contentDir, 'alpha.md'), '# Alpha\n', 'utf-8');
  server = await bootCompositionRig(contentDir);
  await server.ready;
}, 60_000);

afterAll(async () => {
  if (previousLimit === undefined) delete process.env[UPLOAD_MAX_ENV];
  else process.env[UPLOAD_MAX_ENV] = previousLimit;
  await server?.destroy();
  await rm(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('upload limit and PDF check (F8)', () => {
  test('a file above the limit is refused with the limit named, and nothing stays on disk', async () => {
    const before = filesUnder(contentDir);
    const res = await upload('big.png', new Uint8Array(1024 * 1024 + 1));
    expect(res.status).toBe(413);
    const body = (await res.json()) as { type?: string; title?: string };
    expect(body.type).toBe('urn:ok:error:payload-too-large');
    expect(body.title).toBe('This file is larger than the upload limit of 1 MB.');
    expect(filesUnder(contentDir)).toEqual(before);
  });

  test('a file exactly at the limit is accepted', async () => {
    const res = await upload('edge.png', new Uint8Array(1024 * 1024));
    expect(res.status).toBe(200);
  });

  test('a .pdf that does not start with %PDF- is refused, and nothing stays on disk', async () => {
    const before = filesUnder(contentDir);
    const res = await upload('fake.pdf', new TextEncoder().encode('<html>not a pdf</html>'));
    expect(res.status).toBe(415);
    const body = (await res.json()) as { type?: string; title?: string };
    expect(body.type).toBe('urn:ok:error:unsupported-asset-type');
    expect(body.title).toContain('not a PDF');
    expect(filesUnder(contentDir)).toEqual(before);
  });

  test('a .PDF above the limit is refused as too large before the content check', async () => {
    const big = new Uint8Array(1024 * 1024 + 10);
    big.set(new TextEncoder().encode('%PDF-1.4'));
    const res = await upload('BIG.PDF', big);
    expect(res.status).toBe(413);
  });

  test('a real PDF is accepted and stored beside the page', async () => {
    const res = await upload('report.pdf', new TextEncoder().encode('%PDF-1.4\n%%EOF\n'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { path?: string };
    expect(body.path).toMatch(/report\.pdf$/);
    expect(filesUnder(contentDir)).toContain(body.path);
  });
});
