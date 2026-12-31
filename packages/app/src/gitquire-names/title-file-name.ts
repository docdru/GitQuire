import type { NamingRule } from '@gitquire/core/gitquire/naming';
import { sameName } from '@gitquire/core/gitquire/page-title';
import type { SettledTitle } from './title-settled';

const PAGE_EXTENSION_RE = /\.mdx?$/i;

export function editedTitleNamesFile(settled: SettledTitle, rule: NamingRule): boolean {
  if (rule !== 'natural') return !settled.hasTitleProperty;
  const name = settled.docName
    .slice(settled.docName.lastIndexOf('/') + 1)
    .replace(PAGE_EXTENSION_RE, '');
  return settled.previousTitle !== undefined && sameName(settled.previousTitle, name);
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
