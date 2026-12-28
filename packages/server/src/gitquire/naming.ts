import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyNamingRule,
  NAMING_RULES,
  type NamingRule,
  namesClash,
  parseNamingRule,
  titleSeed,
} from '@gitquire/core/gitquire/naming';
import { resolveConfigPath } from '@gitquire/core/server';
import { parseDocument } from 'yaml';
import { isSupportedDocFile, stripDocExtension } from '../doc-extensions.ts';

type Env = Readonly<Record<string, string | undefined>>;

export function namingRuleFromEnv(env: Env = process.env): NamingRule {
  return parseNamingRule(env.GITQUIRE_NAMING);
}

export function unknownNamingValue(env: Env = process.env): string | undefined {
  const value = env.GITQUIRE_NAMING?.trim();
  if (value === undefined || value === '') return undefined;
  return NAMING_RULES.some((rule) => rule === value.toLowerCase()) ? undefined : value;
}

export function namingStyleIn(source: string): NamingRule | undefined {
  const doc = parseDocument(source);
  if (doc.errors.length > 0) return undefined;
  const value = doc.getIn(['naming', 'style']);
  return NAMING_RULES.find((rule) => rule === value);
}

export function projectNamingRule(
  projectDir: string | undefined,
  env: Env = process.env,
): NamingRule {
  if (projectDir === undefined) return namingRuleFromEnv(env);
  const path = resolveConfigPath('project', projectDir);
  let source: string;
  try {
    source = readFileSync(path, 'utf8');
  } catch {
    return namingRuleFromEnv(env);
  }
  return namingStyleIn(source) ?? namingRuleFromEnv(env);
}

function isExistingFolder(contentDir: string, folder: string): boolean {
  const full = join(contentDir, folder);
  return existsSync(full) && statSync(full).isDirectory();
}

function entriesOf(contentDir: string, folder: string) {
  try {
    return readdirSync(join(contentDir, folder), { withFileTypes: true });
  } catch {
    return [];
  }
}

function useExistingFolders(
  contentDir: string,
  path: string,
  isIgnored: (folder: string) => boolean,
): string {
  const segments = path.split('/');
  const leaf = segments.pop() ?? '';
  let parent = '';
  for (const segment of segments) {
    const wanted = parent === '' ? segment : `${parent}/${segment}`;
    if (isExistingFolder(contentDir, wanted)) {
      parent = wanted;
      continue;
    }
    const twin = entriesOf(contentDir, parent).find(
      (entry) =>
        entry.isDirectory() &&
        namesClash(segment, entry.name, false) &&
        !isIgnored(parent === '' ? entry.name : `${parent}/${entry.name}`),
    );
    const name = twin?.name ?? segment;
    parent = parent === '' ? name : `${parent}/${name}`;
  }
  return parent === '' ? leaf : `${parent}/${leaf}`;
}

export function nameRequestedPath(
  contentDir: string,
  path: string,
  lastIsFile: boolean,
  rule: NamingRule,
  options: { keepLeaf?: boolean; isIgnored?: (folder: string) => boolean } = {},
): string {
  const { isIgnored = () => false, ...ruleOptions } = options;
  const named = applyNamingRule(path, {
    rule,
    lastIsFile,
    keepFolder: (folder) => isExistingFolder(contentDir, folder),
    ...ruleOptions,
  });
  if (rule === 'off' || named.startsWith('/') || named.split('/').includes('..')) return named;
  return useExistingFolders(contentDir, named, isIgnored);
}

function clashesInFolder(leaf: string, existing: string, isFolder: boolean): boolean {
  if (isFolder || !isSupportedDocFile(leaf) || !isSupportedDocFile(existing)) {
    return namesClash(leaf, existing, !isFolder);
  }
  const page = stripDocExtension(leaf);
  const existingPage = stripDocExtension(existing);
  return page !== existingPage && namesClash(page, existingPage, false);
}

export function findNameClash(
  contentDir: string,
  path: string,
  rule: NamingRule,
  renamedFrom?: string,
): string | undefined {
  if (rule === 'off') return undefined;
  const slash = path.lastIndexOf('/');
  const parent = slash === -1 ? '' : path.slice(0, slash);
  const leaf = path.slice(slash + 1);
  const inParent = (name: string) => (parent === '' ? name : `${parent}/${name}`);
  const clash = entriesOf(contentDir, parent).find(
    (entry) =>
      entry.name !== leaf &&
      inParent(entry.name) !== renamedFrom &&
      clashesInFolder(leaf, entry.name, entry.isDirectory()),
  );
  return clash === undefined ? undefined : inParent(clash.name);
}

export function titleSeedFor(requestedPath: string, namedPath: string): string {
  return titleSeed(requestedPath, namedPath);
}
