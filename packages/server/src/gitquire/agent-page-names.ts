import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { keepsFixedName, renameForTitle } from '@gitquire/core/gitquire/page-title';
import { createContentFilter } from '../content-filter.ts';
import { SUPPORTED_DOC_EXTENSIONS, stripDocExtension } from '../doc-extensions.ts';
import { findNameClash, nameRequestedPath, projectNamingRule } from './naming.ts';

export interface AgentPageRequest {
  projectDir: string;
  contentDir: string;
  docName: string;
  extension: string;
}

export type AgentPageName = { ok: true; docName: string } | { ok: false; error: string };

export function nameNewAgentPage(request: AgentPageRequest): AgentPageName {
  const { projectDir, contentDir, docName, extension } = request;
  const rule = projectNamingRule(projectDir);
  let filter: ReturnType<typeof createContentFilter> | undefined;
  const isIgnored = (folder: string) => {
    filter ??= createContentFilter({ projectDir, contentDir });
    return filter.isDirExcluded(folder);
  };
  const keepLeaf = keepsFixedName(docName.slice(docName.lastIndexOf('/') + 1));
  const path = nameRequestedPath(contentDir, `${docName}${extension}`, true, rule, {
    keepLeaf,
    isIgnored,
  });
  const named = stripDocExtension(path);
  const exists = SUPPORTED_DOC_EXTENSIONS.some((ext) =>
    existsSync(join(contentDir, `${named}${ext}`)),
  );
  if (named !== docName && exists) {
    return {
      ok: false,
      error: `Nothing was written: this wiki saves "${docName}" as "${named}", and that page already exists. Read it, then repeat the call with path "${named}" and a \`position\`, or choose another name.`,
    };
  }
  const clash = findNameClash(contentDir, path, rule);
  if (clash !== undefined) {
    return {
      ok: false,
      error: `Nothing was written: "${named}" is too close to the existing "${stripDocExtension(clash)}" to keep both. Use that path to change it, or choose another name.`,
    };
  }
  return { ok: true, docName: named };
}

export function titleRenameFor(projectDir: string, docName: string, titleChange: unknown) {
  if (titleChange === null || typeof titleChange !== 'object' || !('to' in titleChange)) {
    return undefined;
  }
  if (typeof titleChange.to !== 'string') return undefined;
  return renameForTitle(docName, titleChange.to, projectNamingRule(projectDir));
}
