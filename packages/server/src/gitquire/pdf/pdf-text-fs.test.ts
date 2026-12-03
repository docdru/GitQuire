import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { createBashInstance, execBash } from '../../bash/index.ts';
import { createPdfDerived, type PdfText } from './pdf-derived.ts';
import { samplePdf } from './pdf-sample.test-helper.ts';
import { pdfTextForAgents } from './pdf-text-fs.ts';

const hasPoppler = spawnSync('pdftotext', ['-v']).status === 0;

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'gq-pdf-exec-'));
  mkdirSync(join(dir, 'notes.assets'));
  writeFileSync(join(dir, 'notes.md'), '# Notes\n');
  writeFileSync(
    join(dir, 'notes.assets', 'r.pdf'),
    samplePdf(['Hello page one', 'Second page zebra']),
  );
  return dir;
}

describe('a PDF read by an agent', () => {
  test('reads page by page, and says so when there is no text', () => {
    expect(
      pdfTextForAgents({ ok: true, pages: ['one', 'two'], truncated: false, empty: false }),
    ).toBe('[Page 1]\none\n\n[Page 2]\ntwo\n');
    expect(
      pdfTextForAgents({ ok: true, pages: ['', ' '], truncated: false, empty: true }),
    ).toContain('no OCR');
    expect(pdfTextForAgents({ ok: false, reason: 'timeout' })).toContain(
      'could not be read (timeout)',
    );
    expect(pdfTextForAgents({ ok: true, pages: ['a'], truncated: true, empty: false })).toContain(
      'only the first 1 pages',
    );
  });

  test('cat, head and grep see the text instead of the bytes', async () => {
    const dir = project();
    const fake = async (): Promise<PdfText> => ({
      ok: true,
      pages: ['Hello page one', 'Second page zebra'],
      truncated: false,
      empty: false,
    });
    const bash = createBashInstance(dir, ['.gitquire/local'], fake);
    expect((await execBash(bash, 'cat notes.assets/r.pdf')).stdout).toBe(
      '[Page 1]\nHello page one\n\n[Page 2]\nSecond page zebra\n',
    );
    expect((await execBash(bash, 'grep -n zebra notes.assets/r.pdf')).stdout).toBe(
      '5:Second page zebra\n',
    );
    expect((await execBash(bash, 'head -1 notes.assets/r.pdf')).stdout).toBe('[Page 1]\n');
    expect((await execBash(bash, 'cat notes.md')).stdout).toBe('# Notes\n');
    expect((await execBash(bash, 'ls notes.assets')).stdout).toContain('r.pdf');
  });

  test.skipIf(!hasPoppler)('with poppler, a subfolder as the working folder', async () => {
    const dir = project();
    const derived = createPdfDerived({ projectDir: dir });
    const bash = createBashInstance(join(dir, 'notes.assets'), [], (path) => derived.text(path));
    const out = await execBash(bash, 'grep -c zebra r.pdf');
    expect(out.stdout).toBe('1\n');
    derived.stop();
  });
});
