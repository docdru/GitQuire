import {
  type NamingRule,
  namesClash,
  naturalSegment,
  slugifySegment,
} from '@gitquire/core/gitquire/naming';
import { docNameForPath } from './page-scan.ts';

export interface NameProblem {
  path: string;
  folder: boolean;
  savedAs?: string;
  alike?: string;
}

interface Named {
  path: string;
  name: string;
  folder: boolean;
}

function namedEntriesByFolder(pages: readonly string[]): Map<string, Named[]> {
  const byFolder = new Map<string, Named[]>();
  const seen = new Set<string>();
  const add = (path: string, folder: boolean) => {
    const key = `${folder}:${path}`;
    if (seen.has(key)) return;
    seen.add(key);
    const slash = path.lastIndexOf('/');
    const parent = slash === -1 ? '' : path.slice(0, slash);
    const name = path.slice(slash + 1);
    const siblings = byFolder.get(parent);
    const entry = { path, name, folder };
    if (siblings === undefined) byFolder.set(parent, [entry]);
    else siblings.push(entry);
  };
  for (const page of pages) {
    const segments = page.split('/');
    for (let depth = 1; depth < segments.length; depth++) {
      add(segments.slice(0, depth).join('/'), true);
    }
    add(page, false);
  }
  return byFolder;
}

function comparedName(entry: Named): string {
  return entry.folder ? entry.name : (docNameForPath(entry.name) ?? entry.name);
}

export function nameForms(name: string): string[] {
  return [
    ...new Set([
      name.normalize('NFC').toLowerCase(),
      slugifySegment(name, false).normalize('NFC').toLowerCase(),
    ]),
  ];
}

function alikeEntries(siblings: readonly Named[]): Map<Named, Named> {
  const found = new Map<Named, Named>();
  const byForm = new Map<string, Named[]>();
  for (const entry of siblings) {
    const name = comparedName(entry);
    for (const form of nameForms(name)) {
      const others = byForm.get(form) ?? [];
      const twin = others.find(
        (other) =>
          other.folder === entry.folder &&
          comparedName(other) !== name &&
          namesClash(name, comparedName(other), false),
      );
      if (twin !== undefined && !found.has(entry)) found.set(entry, twin);
      others.push(entry);
      byForm.set(form, others);
    }
  }
  return found;
}

export function nameProblemsIn(pages: readonly string[], rule: NamingRule): NameProblem[] {
  if (rule === 'off') return [];
  const problems: NameProblem[] = [];
  for (const siblings of namedEntriesByFolder(pages).values()) {
    const alike = alikeEntries(siblings);
    for (const entry of siblings) {
      const { path, name, folder } = entry;
      const safe = naturalSegment(name, !folder);
      if (safe !== name) problems.push({ path, folder, savedAs: safe });
      const twin = alike.get(entry);
      if (twin !== undefined) problems.push({ path, folder, alike: twin.name });
    }
  }
  return problems.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
