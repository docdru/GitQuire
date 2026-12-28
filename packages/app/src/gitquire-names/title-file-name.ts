import type { NamingRule } from '@gitquire/core/gitquire/naming';
import { fileNameForTitle, keepsFixedName } from '@gitquire/core/gitquire/page-title';
import type { SettledTitle } from './title-settled';

export interface TitleRename {
  fromPath: string;
  toPath: string;
}

const PAGE_EXTENSION_RE = /\.mdx?$/i;

export function renameForTitle(
  docName: string,
  title: string,
  rule: NamingRule,
): TitleRename | undefined {
  const slash = docName.lastIndexOf('/');
  const folder = docName.slice(0, slash + 1);
  const leaf = docName.slice(slash + 1);
  const extension = PAGE_EXTENSION_RE.exec(leaf)?.[0] ?? '';
  const name = extension === '' ? leaf : leaf.slice(0, -extension.length);
  if (keepsFixedName(name)) return undefined;
  const wanted = fileNameForTitle(title, rule);
  if (wanted === undefined || wanted === name) return undefined;
  return { fromPath: docName, toPath: `${folder}${wanted}${extension}` };
}

export class SettledTitles {
  private readonly waiting = new Map<string, SettledTitle>();

  add(settled: SettledTitle): void {
    const earlier = this.waiting.get(settled.docName);
    this.waiting.set(
      settled.docName,
      earlier === undefined ? settled : { ...settled, previousTitle: earlier.previousTitle },
    );
  }

  take(): SettledTitle | undefined {
    const next = this.waiting.values().next().value;
    if (next !== undefined) this.waiting.delete(next.docName);
    return next;
  }

  followRename(from: string, to: string): void {
    const settled = this.waiting.get(from);
    if (settled === undefined) return;
    this.waiting.delete(from);
    this.add({ ...settled, docName: to });
  }
}
