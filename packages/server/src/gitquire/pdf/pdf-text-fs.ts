import { posix } from 'node:path';
import type { FsStat, IFileSystem } from 'just-bash';
import { HiddenPathsFs } from '../../bash/hidden-paths-fs.ts';
import { isTransientFailure, type PdfText } from './pdf-derived.ts';

type ReadFileOptions = Parameters<IFileSystem['readFile']>[1];

export type PdfTextReader = (absolutePath: string) => Promise<PdfText>;

export function pdfTextForAgents(text: PdfText): string {
  if (!text.ok && isTransientFailure(text.reason)) {
    return `[GitQuire: the text of this PDF could not be read right now (${text.reason}). Try again in a few minutes.]\n`;
  }
  if (!text.ok) {
    return `[GitQuire: the text of this PDF could not be read (${text.reason}). It may be damaged or encrypted.]\n`;
  }
  if (text.empty) {
    return '[GitQuire: this PDF has no text that could be extracted. It is probably scanned; GitQuire does not read scanned pages (no OCR).]\n';
  }
  const pages = text.pages.map((page, i) => `[Page ${i + 1}]\n${page.trim()}\n`).join('\n');
  return text.truncated
    ? `${pages}\n[GitQuire: only the first ${text.pages.length} pages are read.]\n`
    : pages;
}

export class PdfTextFs extends HiddenPathsFs {
  private readonly mount: string;
  private readonly root: string;
  private readonly read: PdfTextReader;
  private readonly cache = new Map<string, Promise<string>>();
  private readonly sizes = new Map<string, number>();

  constructor(
    inner: IFileSystem,
    hidden: readonly string[],
    options: { mount: string; root: string; read: PdfTextReader },
  ) {
    super(inner, hidden);
    this.mount = options.mount;
    this.root = options.root;
    this.read = options.read;
  }

  private realPath(path: string): string | null {
    const normal = posix.normalize(path.replace(/\\/g, '/'));
    if (!normal.toLowerCase().endsWith('.pdf')) return null;
    if (normal !== this.mount && !normal.startsWith(`${this.mount}/`)) return null;
    return posix.join(this.root, normal.slice(this.mount.length));
  }

  private textOf(path: string): Promise<string> | null {
    const real = this.realPath(path);
    if (real === null) return null;
    let text = this.cache.get(real);
    if (text === undefined) {
      text = this.read(real)
        .then(pdfTextForAgents, () => pdfTextForAgents({ ok: false, reason: 'failed' }))
        .then((value) => {
          this.sizes.set(real, new TextEncoder().encode(value).length);
          return value;
        });
      this.cache.set(real, text);
    }
    return text;
  }

  override async readFile(path: string, options?: ReadFileOptions): Promise<string> {
    const original = await super.readFile(path, options);
    return (await this.textOf(path)) ?? original;
  }

  override async readFileBuffer(path: string): Promise<Uint8Array> {
    const original = await super.readFileBuffer(path);
    const text = await this.textOf(path);
    return text === null ? original : new TextEncoder().encode(text);
  }

  override async stat(path: string): Promise<FsStat> {
    const stat = await super.stat(path);
    if (!stat.isFile) return stat;
    const real = this.realPath(path);
    const size = real === null ? undefined : this.sizes.get(real);
    return size === undefined ? stat : { ...stat, size };
  }
}
