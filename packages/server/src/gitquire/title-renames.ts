import { type NamingRule, namesClash } from '@gitquire/core/gitquire/naming';
import { renameForTitle } from '@gitquire/core/gitquire/page-title';
import { stripDocExtension } from '../doc-extensions.ts';
import { nameForms } from './name-problems.ts';

export interface TitledPage {
  path: string;
  title: string;
  differs?: boolean;
}

export interface TitleRenameProposal {
  from: string;
  to: string;
  taken?: string;
  differs?: true;
}

interface NamedPage {
  owner: string;
  name: string;
}

function splitPath(path: string): { folder: string; name: string } {
  const slash = path.lastIndexOf('/');
  return { folder: path.slice(0, slash + 1), name: stripDocExtension(path.slice(slash + 1)) };
}

function createNameRegister() {
  const pages = new Map<string, NamedPage[]>();
  const keysOf = (path: string) => {
    const { folder, name } = splitPath(path);
    return nameForms(name).map((form) => `${folder}\n${form}`);
  };
  return {
    add(path: string, owner: string): void {
      const { name } = splitPath(path);
      for (const key of keysOf(path)) {
        const known = pages.get(key);
        if (known === undefined) pages.set(key, [{ owner, name }]);
        else known.push({ owner, name });
      }
    },
    holderOf(path: string, except: string): string | undefined {
      const { name } = splitPath(path);
      for (const key of keysOf(path)) {
        const holder = pages
          .get(key)
          ?.find(
            (page) =>
              page.owner !== except && (page.name === name || namesClash(name, page.name, false)),
          );
        if (holder !== undefined) return holder.owner;
      }
      return undefined;
    },
  };
}

export function titleRenamesIn(
  pages: readonly TitledPage[],
  allPaths: readonly string[],
  rule: NamingRule,
): TitleRenameProposal[] {
  if (rule === 'off') return [];
  const register = createNameRegister();
  for (const path of allPaths) register.add(path, path);
  const proposals: TitleRenameProposal[] = [];
  const inOrder = [...pages].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const { path, title, differs } of inOrder) {
    const rename = renameForTitle(path, title, rule);
    if (rename === undefined) continue;
    const { toPath } = rename;
    const taken = register.holderOf(toPath, path);
    if (taken === undefined) register.add(toPath, path);
    proposals.push({
      from: path,
      to: toPath,
      ...(taken === undefined ? {} : { taken }),
      ...(differs === true ? { differs } : {}),
    });
  }
  return proposals;
}
