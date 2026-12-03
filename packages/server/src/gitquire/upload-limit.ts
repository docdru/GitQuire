import { closeSync, openSync, readSync } from 'node:fs';
import { extname } from 'node:path';

export const UPLOAD_MAX_ENV = 'GITQUIRE_UPLOAD_MAX_MB';
export const DEFAULT_UPLOAD_MAX_MB = 25;
export const MAX_UPLOAD_MAX_MB = 2048;

const PDF_MAGIC = Buffer.from('%PDF-', 'latin1');

type Env = Readonly<Record<string, string | undefined>>;

export class UploadLimitSettingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UploadLimitSettingError';
  }
}

export function uploadMaxMb(env: Env): number {
  const raw = env[UPLOAD_MAX_ENV]?.trim();
  if (raw === undefined || raw === '') return DEFAULT_UPLOAD_MAX_MB;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isInteger(value) || value < 1 || value > MAX_UPLOAD_MAX_MB) {
    throw new UploadLimitSettingError(
      `${UPLOAD_MAX_ENV} must be a whole number of megabytes between 1 and ${MAX_UPLOAD_MAX_MB}, got "${raw}".`,
    );
  }
  return value;
}

export function uploadLimit(env: Env = process.env): { mb: number; bytes: number } {
  let mb: number;
  try {
    mb = uploadMaxMb(env);
  } catch {
    mb = DEFAULT_UPLOAD_MAX_MB;
  }
  return { mb, bytes: mb * 1024 * 1024 };
}

export function tooLargeTitle(mb: number): string {
  return `This file is larger than the upload limit of ${mb} MB.`;
}

export const NOT_A_PDF_TITLE = 'This file is not a PDF: it does not start with %PDF-.';

export function isPdfFileName(name: string): boolean {
  return extname(name).toLowerCase() === '.pdf';
}

export function startsWithPdfMagic(path: string): boolean {
  const head = Buffer.alloc(PDF_MAGIC.length);
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const read = readSync(fd, head, 0, head.length, 0);
    return read === head.length && head.equals(PDF_MAGIC);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
