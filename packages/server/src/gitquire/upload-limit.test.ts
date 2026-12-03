import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  DEFAULT_UPLOAD_MAX_MB,
  isPdfFileName,
  startsWithPdfMagic,
  UploadLimitSettingError,
  uploadLimit,
  uploadMaxMb,
} from './upload-limit.ts';

describe('GITQUIRE_UPLOAD_MAX_MB', () => {
  test('defaults to 25 MB', () => {
    expect(uploadMaxMb({})).toBe(DEFAULT_UPLOAD_MAX_MB);
    expect(uploadMaxMb({ GITQUIRE_UPLOAD_MAX_MB: '  ' })).toBe(25);
    expect(uploadLimit({}).bytes).toBe(25 * 1024 * 1024);
  });

  test('takes a whole number of megabytes', () => {
    expect(uploadMaxMb({ GITQUIRE_UPLOAD_MAX_MB: '100' })).toBe(100);
    expect(uploadLimit({ GITQUIRE_UPLOAD_MAX_MB: '1' })).toEqual({ mb: 1, bytes: 1048576 });
  });

  test.each(['abc', '0', '-5', '2.5', '1e3', '3000'])('refuses %s', (raw) => {
    expect(() => uploadMaxMb({ GITQUIRE_UPLOAD_MAX_MB: raw })).toThrow(UploadLimitSettingError);
  });

  test('a wiki process falls back to the default for a value the front door would refuse', () => {
    expect(uploadLimit({ GITQUIRE_UPLOAD_MAX_MB: 'abc' }).mb).toBe(25);
  });
});

describe('PDF check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gq-pdf-magic-'));

  test('names ending in .pdf, case ignored', () => {
    expect(isPdfFileName('a.pdf')).toBe(true);
    expect(isPdfFileName('A.PDF')).toBe(true);
    expect(isPdfFileName('a.pdf.png')).toBe(false);
    expect(isPdfFileName('pdf')).toBe(false);
  });

  test('accepts only content that starts with %PDF-', () => {
    const real = join(dir, 'real.pdf');
    writeFileSync(real, '%PDF-1.7\n');
    const html = join(dir, 'html.pdf');
    writeFileSync(html, '<html>');
    const late = join(dir, 'late.pdf');
    writeFileSync(late, ' %PDF-1.7');
    const short = join(dir, 'short.pdf');
    writeFileSync(short, '%PD');
    expect(startsWithPdfMagic(real)).toBe(true);
    expect(startsWithPdfMagic(html)).toBe(false);
    expect(startsWithPdfMagic(late)).toBe(false);
    expect(startsWithPdfMagic(short)).toBe(false);
    expect(startsWithPdfMagic(join(dir, 'missing.pdf'))).toBe(false);
  });
});
