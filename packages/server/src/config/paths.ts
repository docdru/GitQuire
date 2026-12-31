import { resolve } from 'node:path';
import { GQ_DIR, LOCAL_DIR } from '@gitquire/core';
import { SymlinkEscapeError } from '../apply-managed-rename.ts';
import { assertRealpathWithinDir } from '../symlink-guard.ts';
import type { Config } from './schema.ts';

export class ContentDirOutsideWikiError extends Error {
  constructor() {
    super(`content.dir in ${GQ_DIR}/config.yml must name a folder inside the wiki.`);
    this.name = 'ContentDirOutsideWikiError';
  }
}

export function resolveContentDir(config: Config, cwd: string): string {
  const root = resolve(cwd);
  const contentDir = resolve(root, config.content.dir);
  if (contentDir === root) return contentDir;
  try {
    assertRealpathWithinDir(contentDir, root);
  } catch (err) {
    if (err instanceof SymlinkEscapeError) throw new ContentDirOutsideWikiError();
    throw err;
  }
  return contentDir;
}

export function getLocalDir(projectDir: string): string {
  return resolve(projectDir, GQ_DIR, LOCAL_DIR);
}

export function resolveLockDir(projectDir: string): string {
  return getLocalDir(projectDir);
}
