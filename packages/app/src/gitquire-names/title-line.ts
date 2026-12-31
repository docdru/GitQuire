import type { NamingRule } from '@gitquire/core/gitquire/naming';
import { stripFrontmatter } from '@gitquire/core/extensions/frontmatter';
import {
  keepsFixedName,
  leadingHeading,
  pageTitle,
  titlePropertyKey,
} from '@gitquire/core/gitquire/page-title';

export type TitleLineEdit =
  | { kind: 'name'; folder: string; extension: string; hasHeading: boolean }
  | { kind: 'property'; key: string }
  | { kind: 'none' };

export interface TitleLine {
  title: string;
  edit: TitleLineEdit;
}

const PAGE_EXTENSION_RE = /\.mdx?$/i;

export function titleLineOf(
  source: string,
  docName: string,
  rule: NamingRule,
): TitleLine | undefined {
  if (docName === '') return undefined;
  const shown = pageTitle(source, docName, rule);
  if (shown.source === 'heading') return undefined;
  if (shown.source === 'property') {
    const key = titlePropertyKey(source);
    return {
      title: shown.title,
      edit: key === undefined ? { kind: 'none' } : { kind: 'property', key },
    };
  }
  const slash = docName.lastIndexOf('/');
  const leaf = docName.slice(slash + 1);
  const extension = PAGE_EXTENSION_RE.exec(leaf)?.[0] ?? '';
  const name = extension === '' ? leaf : leaf.slice(0, -extension.length);
  if (keepsFixedName(name)) return { title: shown.title, edit: { kind: 'none' } };
  return {
    title: shown.title,
    edit: {
      kind: 'name',
      folder: docName.slice(0, slash + 1),
      extension,
      hasHeading: leadingHeading(stripFrontmatter(source).body) !== undefined,
    },
  };
}

export function renameForTypedTitle(
  docName: string,
  edit: { folder: string; extension: string },
  typed: string,
): { fromPath: string; toPath: string } | undefined {
  const name = typed.replace(/[/\\]/g, '-').replace(/\s+/g, ' ').trim();
  if (name === '') return undefined;
  const toPath = `${edit.folder}${name}${edit.extension}`;
  return toPath === docName ? undefined : { fromPath: docName, toPath };
}
