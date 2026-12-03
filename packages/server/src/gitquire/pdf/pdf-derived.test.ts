import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { blobHashOf, createPdfDerived, RETRY_AFTER_MS } from './pdf-derived.ts';
import { hasPoppler, samplePdf } from './pdf-sample.test-helper.ts';
import type { RunTool, ToolOutcome } from './pdf-tools.ts';

const popplerPresent = hasPoppler('pdftoppm');

function project(): { dir: string; file: (name: string, bytes: Buffer) => string } {
  const dir = mkdtempSync(join(tmpdir(), 'gq-pdf-derived-'));
  return {
    dir,
    file: (name, bytes) => {
      const path = join(dir, name);
      writeFileSync(path, bytes);
      return path;
    },
  };
}

function fakeTools(answers: Record<string, () => ToolOutcome | undefined>): {
  run: RunTool;
  calls: string[];
} {
  const calls: string[] = [];
  const run: RunTool = async (command, args) => {
    calls.push(command);
    if (command === 'pdftoppm') {
      const prefix = args[args.length - 1] as string;
      const outcome = answers.pdftoppm?.() ?? { ok: true, stdout: Buffer.alloc(0) };
      if (outcome.ok) writeFileSync(`${prefix}.png`, 'png');
      return outcome;
    }
    return answers[command]?.() ?? { ok: true, stdout: Buffer.from('Pages: 2\n') };
  };
  return { run, calls };
}

describe('blob hash', () => {
  test('equals git hash-object', async () => {
    const { dir, file } = project();
    const path = file('a.pdf', samplePdf(['one']));
    const git = execFileSync('git', ['hash-object', path], { cwd: dir, encoding: 'utf8' }).trim();
    expect((await blobHashOf(path)).hash).toBe(git);
  });
});

describe('derived files under .gitquire/local/pdf (F2, F3)', () => {
  test('are kept by hash, so a renamed copy reuses them', async () => {
    const { dir, file } = project();
    const tools = fakeTools({});
    const derived = createPdfDerived({ projectDir: dir, run: tools.run });
    const a = file('a.pdf', samplePdf(['one', 'two']));
    const facts = await derived.facts(a);
    expect(facts).toMatchObject({ pages: 2, thumbnail: true, failed: null });
    expect(existsSync(join(dir, '.gitquire', 'local', 'pdf', `${facts.hash}.png`))).toBe(true);
    const b = file('b.pdf', samplePdf(['one', 'two']));
    await derived.facts(b);
    expect(tools.calls.filter((c) => c === 'pdftoppm')).toHaveLength(1);
    derived.stop();
  });

  test('a timeout is kept in memory and retried after a while, never saved', async () => {
    const { dir, file } = project();
    let slow = true;
    const tools = fakeTools({
      pdftoppm: () => (slow ? { ok: false, reason: 'timeout', detail: 'slow' } : undefined),
    });
    let clock = 1_000_000;
    const derived = createPdfDerived({ projectDir: dir, run: tools.run, now: () => clock });
    const path = file('slow.pdf', samplePdf(['x']));
    const first = await derived.facts(path);
    expect(first.failed).toBe('timeout');
    expect(await derived.thumbnail(path, 'small')).toBeNull();
    expect(await derived.thumbnail(path, 'large')).toBeNull();
    expect(tools.calls.filter((c) => c === 'pdftoppm')).toHaveLength(1);
    expect(existsSync(join(dir, '.gitquire', 'local', 'pdf', `${first.hash}.json`))).toBe(false);
    slow = false;
    clock += RETRY_AFTER_MS + 1;
    expect((await derived.facts(path)).failed).toBeNull();
    expect(tools.calls.filter((c) => c === 'pdftoppm')).toHaveLength(2);
    derived.stop();
  });

  test('a missing tool is not saved, so installing poppler later works', async () => {
    const { dir, file } = project();
    let missing = true;
    const tools = fakeTools({
      pdfinfo: () => (missing ? { ok: false, reason: 'missing', detail: 'not found' } : undefined),
      pdftotext: () =>
        missing ? { ok: false, reason: 'missing', detail: 'not found' } : undefined,
    });
    const derived = createPdfDerived({ projectDir: dir, run: tools.run });
    const path = file('later.pdf', samplePdf(['x']));
    expect((await derived.facts(path)).failed).toBe('missing');
    expect(await derived.text(path)).toEqual({ ok: false, reason: 'missing' });
    derived.stop();
    missing = false;
    const again = createPdfDerived({ projectDir: dir, run: tools.run });
    expect((await again.facts(path)).failed).toBeNull();
    const text = await again.text(path);
    expect(text.ok).toBe(true);
    again.stop();
  });

  test('a damaged file is saved and not retried', async () => {
    const { dir, file } = project();
    const tools = fakeTools({
      pdfinfo: () => ({ ok: false, reason: 'failed', detail: 'bad' }),
    });
    const derived = createPdfDerived({ projectDir: dir, run: tools.run });
    const path = file('bad.pdf', samplePdf(['x']));
    expect((await derived.facts(path)).failed).toBe('damaged or encrypted');
    const again = createPdfDerived({ projectDir: dir, run: tools.run });
    expect((await again.facts(path)).failed).toBe('damaged or encrypted');
    expect(tools.calls.filter((c) => c === 'pdfinfo')).toHaveLength(1);
    derived.stop();
    again.stop();
  });

  test('the hash is kept while size, time and inode are unchanged', async () => {
    const { dir, file } = project();
    const derived = createPdfDerived({ projectDir: dir, run: fakeTools({}).run });
    const path = file('same.pdf', Buffer.from('%PDF-aaaa'));
    const seen = new Date('2026-01-01T00:00:00Z');
    utimesSync(path, seen, seen);
    const first = await derived.blobHash(path);
    writeFileSync(path, Buffer.from('%PDF-bbbb'));
    utimesSync(path, seen, seen);
    expect((await derived.blobHash(path)).hash).toBe(first.hash);
    utimesSync(path, new Date('2026-01-02T00:00:00Z'), new Date('2026-01-02T00:00:00Z'));
    const after = await derived.blobHash(path);
    expect(after.hash).not.toBe(first.hash);
    expect(after).toEqual(await blobHashOf(path));
    derived.stop();
  });

  test('concurrent requests for one file run the tools once', async () => {
    const { dir, file } = project();
    const tools = fakeTools({});
    const derived = createPdfDerived({ projectDir: dir, run: tools.run });
    const path = file('a.pdf', samplePdf(['one']));
    await Promise.all([derived.facts(path), derived.facts(path), derived.thumbnail(path, 'small')]);
    expect(tools.calls.filter((c) => c === 'pdfinfo')).toHaveLength(1);
    derived.stop();
  });

  test('entries unused for 30 days are removed', async () => {
    const { dir, file } = project();
    const derived = createPdfDerived({ projectDir: dir, run: fakeTools({}).run });
    const facts = await derived.facts(file('a.pdf', samplePdf(['one'])));
    const record = join(derived.dir, `${facts.hash}.json`);
    const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    utimesSync(record, old, old);
    expect(derived.sweep()).toBe(1);
    await vi.waitFor(() => expect(readdirSync(derived.dir)).toEqual([]));
    derived.stop();
  });
});

describe.skipIf(!popplerPresent)('with poppler-utils', () => {
  test('makes a thumbnail, the page count and the text page by page', async () => {
    const { dir, file } = project();
    const derived = createPdfDerived({ projectDir: dir });
    const path = file('r.pdf', samplePdf(['Hello page one', 'Second page zebra']));
    const facts = await derived.facts(path);
    expect(facts).toMatchObject({ pages: 2, thumbnail: true, failed: null });
    const large = await derived.thumbnail(path, 'large');
    expect(large).not.toBeNull();
    const text = await derived.text(path);
    expect(text).toMatchObject({ ok: true, truncated: false, empty: false });
    if (text.ok) {
      expect(text.pages).toHaveLength(2);
      expect(text.pages[1]).toContain('zebra');
    }
    derived.stop();
  });

  test('a damaged PDF fails without throwing', async () => {
    const { dir, file } = project();
    const derived = createPdfDerived({ projectDir: dir });
    const path = file('bad.pdf', Buffer.from('%PDF-1.4\nthis is not a pdf at all\n'));
    const facts = await derived.facts(path);
    expect(facts.thumbnail).toBe(false);
    expect(facts.failed).not.toBeNull();
    const text = await derived.text(path);
    expect(text.ok).toBe(false);
    derived.stop();
  });

  test('an encrypted PDF fails without throwing', async () => {
    const { dir } = project();
    const path = join(dir, 'locked.pdf');
    copyFileSync(join(import.meta.dirname, 'fixtures', 'encrypted.pdf'), path);
    const derived = createPdfDerived({ projectDir: dir });
    const facts = await derived.facts(path);
    expect(facts.failed).toBe('damaged or encrypted');
    expect(await derived.thumbnail(path, 'small')).toBeNull();
    derived.stop();
  });
});
