import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { pathspecArgs } from '@gitquire/core';
import {
  assertRepoCheckoutSymlinksSafe,
  UnsafeIncomingSymlinkError,
} from '../incoming-symlink-guard.ts';

export async function refuseServerFileLinks(dir: string, ref: string): Promise<void> {
  try {
    await assertRepoCheckoutSymlinksSafe(dir, ref);
  } catch (err) {
    if (!(err instanceof UnsafeIncomingSymlinkError)) throw err;
    const atServerFiles = err.unsafe.filter(({ path }) => /^\.gitquire(?:\/|$)/i.test(path));
    if (atServerFiles.length === 0) return;
    const links = new UnsafeIncomingSymlinkError(atServerFiles).describeLinks();
    throw new Error(
      `The repository has symbolic links where GitQuire keeps its own files: ${links}. Delete them in the repository, then open the wiki again.`,
    );
  }
}

const LOCAL_PATHS = ['.gitquire', '.gitquire/local', '.gitquire/local/config.yml'];

function committedLocalLink(dir: string): string | undefined {
  const link = LOCAL_PATHS.find((path) =>
    lstatSync(join(dir, path), { throwIfNoEntry: false })?.isSymbolicLink(),
  );
  if (link === undefined || !existsSync(join(dir, '.git'))) return undefined;
  return execFileSync('git', ['ls-files', ...pathspecArgs([link])], {
    cwd: dir,
    encoding: 'utf8',
  }) === ''
    ? undefined
    : link;
}

export function assertNoCommittedLocalLink(dir: string): void {
  const link = committedLocalLink(dir);
  if (link !== undefined) {
    throw new Error(
      `${link} is a symbolic link in the repository, but GitQuire keeps its own files there. Delete the link in the wiki's folder on the server and commit that, then open the wiki again.`,
    );
  }
}
