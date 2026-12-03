import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DEFAULT_LIMITS,
  isEncrypted,
  parsePageCount,
  type RunTool,
  runTool,
  splitPages,
} from './pdf-tools.ts';

export const TEXT_PAGE_LIMIT = 500;
export const UNUSED_DAYS = 30;
const SWEEP_MS = 24 * 60 * 60 * 1000;

export type ThumbnailSize = 'small' | 'large';

const WIDTH: Record<ThumbnailSize, number> = { small: 320, large: 1200 };

interface DerivedRecord {
  pages: number | null;
  encrypted: boolean;
  failed: string | null;
  textFailed: string | null;
  largeFailed: string | null;
}

export interface PdfFacts {
  hash: string;
  bytes: number;
  pages: number | null;
  thumbnail: boolean;
  failed: string | null;
}

export type PdfText =
  | { ok: true; pages: string[]; truncated: boolean; empty: boolean }
  | { ok: false; reason: string };

export interface PdfDerived {
  readonly dir: string;
  blobHash(absolutePath: string): Promise<{ hash: string; bytes: number }>;
  facts(absolutePath: string): Promise<PdfFacts>;
  thumbnail(absolutePath: string, size: ThumbnailSize): Promise<string | null>;
  text(absolutePath: string): Promise<PdfText>;
  prepare(absolutePath: string): void;
  searchText(absolutePath: string): Promise<string | null>;
  onTextReady(listener: () => void): () => void;
  sweep(now?: number): number;
  stop(): void;
}

export function blobHashOf(absolutePath: string): Promise<{ hash: string; bytes: number }> {
  return new Promise((resolve, reject) => {
    let bytes: number;
    try {
      bytes = statSync(absolutePath).size;
    } catch (err) {
      reject(err);
      return;
    }
    const hash = createHash('sha1');
    hash.update(`blob ${bytes}\0`);
    const stream = createReadStream(absolutePath);
    let read = 0;
    stream.on('data', (chunk) => {
      read += chunk.length;
      hash.update(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => {
      if (read !== bytes) {
        reject(new Error('file changed while it was read'));
        return;
      }
      resolve({ hash: hash.digest('hex'), bytes });
    });
  });
}

async function writeAtomic(path: string, data: string | Buffer): Promise<void> {
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, data);
  await rename(temp, path);
}

export function createPdfDerived(options: {
  projectDir: string;
  run?: RunTool;
  log?: { warn: (obj: object, msg: string) => void };
  sweepEveryMs?: number;
}): PdfDerived {
  const dir = join(options.projectDir, '.gitquire', 'local', 'pdf');
  const run = options.run ?? runTool;
  const inFlight = new Map<string, Promise<unknown>>();
  const textListeners = new Set<() => void>();
  const waitingForText = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();

  const ensureDir = () => mkdirSync(dir, { recursive: true });
  const recordPath = (hash: string) => join(dir, `${hash}.json`);
  const pngPath = (hash: string, size: ThumbnailSize) =>
    join(dir, size === 'small' ? `${hash}.png` : `${hash}-large.png`);
  const textPath = (hash: string) => join(dir, `${hash}.txt`);

  function serial<T>(key: string, job: () => Promise<T>): Promise<T> {
    const running = inFlight.get(key);
    if (running !== undefined) return running as Promise<T>;
    const next = queue.then(job, job);
    queue = next.catch(() => undefined);
    const tracked = next.finally(() => inFlight.delete(key));
    inFlight.set(key, tracked);
    return tracked;
  }

  async function readRecord(hash: string): Promise<DerivedRecord | undefined> {
    try {
      const parsed = JSON.parse(await readFile(recordPath(hash), 'utf8')) as DerivedRecord;
      const now = new Date();
      await utimes(recordPath(hash), now, now).catch(() => undefined);
      return parsed;
    } catch {
      return undefined;
    }
  }

  async function saveRecord(hash: string, record: DerivedRecord): Promise<void> {
    ensureDir();
    await writeAtomic(recordPath(hash), JSON.stringify(record));
  }

  async function render(
    absolutePath: string,
    hash: string,
    size: ThumbnailSize,
  ): Promise<string | null> {
    ensureDir();
    const prefix = join(dir, `render-${hash}-${size}-${process.pid}`);
    const outcome = await run(
      'pdftoppm',
      [
        '-png',
        '-f',
        '1',
        '-l',
        '1',
        '-singlefile',
        '-scale-to-x',
        String(WIDTH[size]),
        '-scale-to-y',
        '-1',
        absolutePath,
        prefix,
      ],
      DEFAULT_LIMITS,
    );
    if (!outcome.ok) {
      await rm(`${prefix}.png`, { force: true });
      options.log?.warn(
        { hash, size, reason: outcome.reason, detail: outcome.detail },
        '[gitquire-pdf] thumbnail failed',
      );
      return outcome.reason;
    }
    await rename(`${prefix}.png`, pngPath(hash, size));
    return null;
  }

  async function makeRecord(absolutePath: string, hash: string): Promise<DerivedRecord> {
    const existing = await readRecord(hash);
    if (existing !== undefined) return existing;
    const info = await run('pdfinfo', [absolutePath], DEFAULT_LIMITS);
    const record: DerivedRecord = {
      pages: null,
      encrypted: false,
      failed: null,
      textFailed: null,
      largeFailed: null,
    };
    if (!info.ok) {
      record.failed = info.reason === 'failed' ? 'damaged or encrypted' : info.reason;
      options.log?.warn(
        { hash, reason: info.reason, detail: info.detail },
        '[gitquire-pdf] pdfinfo failed',
      );
    } else {
      const text = info.stdout.toString('utf8');
      record.pages = parsePageCount(text) ?? null;
      record.encrypted = isEncrypted(text);
      const failed = await render(absolutePath, hash, 'small');
      if (failed !== null) record.failed = failed;
    }
    await saveRecord(hash, record);
    return record;
  }

  function recordFor(absolutePath: string, hash: string): Promise<DerivedRecord> {
    return serial(`record:${hash}`, () => makeRecord(absolutePath, hash));
  }

  async function facts(absolutePath: string): Promise<PdfFacts> {
    const { hash, bytes } = await blobHashOf(absolutePath);
    const record = await recordFor(absolutePath, hash);
    return {
      hash,
      bytes,
      pages: record.pages,
      thumbnail: record.failed === null && existsSync(pngPath(hash, 'small')),
      failed: record.failed,
    };
  }

  async function thumbnail(absolutePath: string, size: ThumbnailSize): Promise<string | null> {
    const { hash } = await blobHashOf(absolutePath);
    const record = await recordFor(absolutePath, hash);
    if (record.failed !== null) return null;
    if (existsSync(pngPath(hash, size))) return pngPath(hash, size);
    if (size === 'small') return null;
    if (record.largeFailed !== null) return null;
    return serial(`large:${hash}`, async () => {
      if (existsSync(pngPath(hash, 'large'))) return pngPath(hash, 'large');
      const failed = await render(absolutePath, hash, 'large');
      if (failed !== null) {
        await saveRecord(hash, { ...record, largeFailed: failed });
        return null;
      }
      return pngPath(hash, 'large');
    });
  }

  async function text(absolutePath: string): Promise<PdfText> {
    const { hash } = await blobHashOf(absolutePath);
    const record = await recordFor(absolutePath, hash);
    if (record.failed !== null && record.pages === null)
      return { ok: false, reason: record.failed };
    if (record.textFailed !== null) return { ok: false, reason: record.textFailed };
    const cached = await readFile(textPath(hash), 'utf8').catch(() => undefined);
    const raw =
      cached ??
      (await serial(`text:${hash}`, async () => {
        const again = await readFile(textPath(hash), 'utf8').catch(() => undefined);
        if (again !== undefined) return again;
        const outcome = await run(
          'pdftotext',
          ['-enc', 'UTF-8', '-l', String(TEXT_PAGE_LIMIT), absolutePath, '-'],
          DEFAULT_LIMITS,
        );
        if (!outcome.ok) {
          await saveRecord(hash, { ...record, textFailed: outcome.reason });
          options.log?.warn(
            { hash, reason: outcome.reason, detail: outcome.detail },
            '[gitquire-pdf] text failed',
          );
          return undefined;
        }
        const value = outcome.stdout.toString('utf8');
        ensureDir();
        await writeAtomic(textPath(hash), value);
        for (const listener of textListeners) listener();
        return value;
      }));
    if (raw === undefined) {
      const latest = await readRecord(hash);
      return { ok: false, reason: latest?.textFailed ?? 'failed' };
    }
    const pages = splitPages(raw);
    return {
      ok: true,
      pages,
      truncated: (record.pages ?? 0) > TEXT_PAGE_LIMIT,
      empty: pages.every((page) => page.trim() === ''),
    };
  }

  function prepare(absolutePath: string): void {
    void (async () => {
      await facts(absolutePath);
      await text(absolutePath);
    })().catch((err: unknown) =>
      options.log?.warn({ err }, '[gitquire-pdf] preparing a PDF failed'),
    );
  }

  async function searchText(absolutePath: string): Promise<string | null> {
    const { hash } = await blobHashOf(absolutePath);
    const cached = await readFile(textPath(hash), 'utf8').catch(() => undefined);
    if (cached !== undefined) {
      const now = new Date();
      await utimes(recordPath(hash), now, now).catch(() => undefined);
      return splitPages(cached).join('\f');
    }
    const record = await readRecord(hash);
    if (
      record !== undefined &&
      (record.textFailed !== null || (record.failed !== null && record.pages === null))
    ) {
      return '';
    }
    if (!waitingForText.has(hash)) {
      waitingForText.add(hash);
      void text(absolutePath)
        .catch(() => undefined)
        .finally(() => {
          waitingForText.delete(hash);
          for (const listener of textListeners) listener();
        });
    }
    return null;
  }

  function onTextReady(listener: () => void): () => void {
    textListeners.add(listener);
    return () => textListeners.delete(listener);
  }

  function sweep(now: number = Date.now()): number {
    if (!existsSync(dir)) return 0;
    const cutoff = now - UNUSED_DAYS * 24 * 60 * 60 * 1000;
    let removed = 0;
    for (const name of readdirSync(dir)) {
      const match = /^([0-9a-f]{40})\.json$/.exec(name);
      if (match?.[1] === undefined) continue;
      let used: number;
      try {
        used = statSync(join(dir, name)).mtimeMs;
      } catch {
        continue;
      }
      if (used >= cutoff) continue;
      const hash = match[1];
      for (const file of [`${hash}.json`, `${hash}.png`, `${hash}-large.png`, `${hash}.txt`]) {
        void rm(join(dir, file), { force: true });
      }
      removed += 1;
    }
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.tmp') && !name.startsWith('render-')) continue;
      void stat(join(dir, name))
        .then((info) =>
          info.mtimeMs < now - 60 * 60 * 1000 ? rm(join(dir, name), { force: true }) : undefined,
        )
        .catch(() => undefined);
    }
    return removed;
  }

  const timer = setInterval(() => sweep(), options.sweepEveryMs ?? SWEEP_MS);
  timer.unref();
  try {
    sweep();
  } catch {}

  return {
    dir,
    blobHash: blobHashOf,
    facts,
    thumbnail,
    text,
    prepare,
    searchText,
    onTextReady,
    sweep,
    stop: () => clearInterval(timer),
  };
}

const stores = new Map<string, PdfDerived>();

export function pdfDerivedFor(projectDir: string): PdfDerived {
  let store = stores.get(projectDir);
  if (store === undefined) {
    store = createPdfDerived({ projectDir });
    stores.set(projectDir, store);
  }
  return store;
}
