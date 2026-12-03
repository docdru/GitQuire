import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BootedServer } from '../../boot.ts';
import { bootCompositionRig } from '../../composition-rig.test-helper.ts';
import { pdfDerivedFor } from './pdf-derived.ts';
import { hasPoppler, samplePdf } from './pdf-sample.test-helper.ts';

const popplerPresent = hasPoppler('pdftotext');

let tmpRoot: string;
let contentDir: string;
let server: BootedServer;

async function upload(fields: Record<string, string>, name: string, bytes: Buffer) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  form.append('file', new Blob([new Uint8Array(bytes)]), name);
  return fetch(`http://127.0.0.1:${server.port}/api/upload`, { method: 'POST', body: form });
}

beforeAll(async () => {
  tmpRoot = await mkdtemp(resolve(tmpdir(), 'gq-pdf-replace-'));
  contentDir = mkdtempSync(resolve(tmpRoot, 'content-'));
  writeFileSync(join(contentDir, 'notes.md'), '# Notes\n\n[r.pdf](notes.assets/r.pdf "pdf")\n');
  mkdirSync(join(contentDir, 'notes.assets'));
  writeFileSync(join(contentDir, 'notes.assets', 'r.pdf'), samplePdf(['old words']));
  writeFileSync(join(contentDir, 'notes.assets', 'a.png'), 'png');
  writeFileSync(join(contentDir, '.gitignore'), 'hidden/\n');
  mkdirSync(join(contentDir, 'hidden'));
  writeFileSync(join(contentDir, 'hidden', 'secret.pdf'), samplePdf(['secret words']));
  server = await bootCompositionRig(contentDir);
  await server.ready;
}, 60_000);

afterAll(async () => {
  await server?.destroy();
  await rm(tmpRoot, { recursive: true, force: true });
});

describe('Replace file (F9)', () => {
  test('overwrites the PDF under the same name, with no second copy', async () => {
    const res = await upload(
      { parentDocName: 'notes.md', replace: 'notes.assets/r.pdf' },
      'anything.pdf',
      samplePdf(['new words']),
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { path?: string }).path).toBe('notes.assets/r.pdf');
    expect(readdirSync(join(contentDir, 'notes.assets')).sort()).toEqual(['a.png', 'r.pdf']);
    expect(readFileSync(join(contentDir, 'notes.assets', 'r.pdf'), 'latin1')).toContain(
      'new words',
    );
    expect(readFileSync(join(contentDir, 'notes.md'), 'utf8')).toContain(
      'notes.assets/r.pdf "pdf"',
    );
  });

  test.skipIf(!popplerPresent)('the new text appears without a restart', async () => {
    const text = await pdfDerivedFor(contentDir).text(join(contentDir, 'notes.assets', 'r.pdf'));
    expect(text.ok && text.pages.join(' ')).toContain('new words');
  });

  test('refuses a file that is not a PDF, and a target that is not a PDF in the wiki', async () => {
    const fake = await upload(
      { parentDocName: 'notes.md', replace: 'notes.assets/r.pdf' },
      'x.pdf',
      Buffer.from('<html>'),
    );
    expect(fake.status).toBe(415);
    const png = await upload(
      { parentDocName: 'notes.md', replace: 'notes.assets/a.png' },
      'x.pdf',
      samplePdf(['x']),
    );
    expect(png.status).toBe(400);
    const missing = await upload(
      { parentDocName: 'notes.md', replace: 'notes.assets/missing.pdf' },
      'x.pdf',
      samplePdf(['x']),
    );
    expect(missing.status).toBe(404);
    const outside = await upload(
      { parentDocName: 'notes.md', replace: '../outside.pdf' },
      'x.pdf',
      samplePdf(['x']),
    );
    expect(outside.status).toBe(400);
    expect(readdirSync(join(contentDir, 'notes.assets')).sort()).toEqual(['a.png', 'r.pdf']);
  });

  test('refuses a file that is not a PDF behind a trailing dot in its name', async () => {
    const res = await upload({ parentDocName: 'notes.md' }, 'x.pdf.', Buffer.from('<html>'));
    expect(res.status).toBe(415);
    expect(readdirSync(join(contentDir, 'notes.assets')).sort()).toEqual(['a.png', 'r.pdf']);
  });

  test('does not replace a PDF the wiki excludes', async () => {
    const res = await upload(
      { parentDocName: 'notes.md', replace: 'hidden/secret.pdf' },
      'x.pdf',
      samplePdf(['overwritten']),
    );
    expect(res.status).toBe(404);
    expect(readFileSync(join(contentDir, 'hidden', 'secret.pdf'), 'latin1')).toContain(
      'secret words',
    );
  });
});
