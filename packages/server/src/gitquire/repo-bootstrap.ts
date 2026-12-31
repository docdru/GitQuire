import { execFile, execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { GQ_DIR, SERVER_FILE_EXCLUDE_RULES } from '@gitquire/core';
import type { DoorSyncConfig } from './door-token.ts';
import type { GitHubAppClient, GitHubAppConfig } from './github-app.ts';
import { assertNoCommittedLocalLink, refuseServerFileLinks } from './server-file-links.ts';

export type RunGit = (
  args: readonly string[],
  cwd: string,
  extraEnv?: Readonly<Record<string, string>>,
) => string;

export const runGitSync: RunGit = (args, cwd, extraEnv = {}) =>
  execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...extraEnv },
  });

export function basicAuthHeader(token: string): string {
  const credentials = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64');
  return `AUTHORIZATION: basic ${credentials}`;
}

export function authHeaderEnv(gitHost: string, token: string): Record<string, string> {
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.https://${gitHost}/.extraheader`,
    GIT_CONFIG_VALUE_0: basicAuthHeader(token),
  };
}

export type BootstrapOutcome =
  | { action: 'cloned'; branch: string }
  | { action: 'initialized-empty'; branch: string }
  | { action: 'existing'; branch: string | undefined };

export interface BootstrapDeps {
  runGit?: RunGit;
  exists?: (path: string) => boolean;
  checkLinks?: (dir: string, ref: string) => Promise<void>;
}

export async function bootstrapRepository(
  dir: string,
  config: Pick<GitHubAppConfig, 'gitHost' | 'branch'>,
  client: GitHubAppClient,
  deps: BootstrapDeps = {},
): Promise<BootstrapOutcome> {
  const runGit = deps.runGit ?? runGitSync;
  const exists = deps.exists ?? existsSync;
  const { token } = await client.mintInstallationToken();
  const info = await client.repoInfo(token);
  const authEnv = authHeaderEnv(config.gitHost, token);

  if (exists(join(dir, '.git'))) {
    const remotes = runGit(['remote'], dir)
      .split('\n')
      .map((line) => line.trim());
    if (remotes.includes('origin')) {
      runGit(['remote', 'set-url', 'origin', info.cloneUrl], dir);
    } else {
      runGit(['remote', 'add', 'origin', info.cloneUrl], dir);
    }
    let head = '';
    try {
      head = runGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], dir).trim();
    } catch {
      head = '';
    }
    return { action: 'existing', branch: head === '' ? undefined : head };
  }

  const branch = config.branch ?? info.defaultBranch;
  runGit(['init', '--initial-branch', branch], dir);
  runGit(['remote', 'add', 'origin', info.cloneUrl], dir);
  const remoteHead = runGit(['ls-remote', '--heads', 'origin', branch], dir, authEnv).trim();
  if (remoteHead === '') {
    return { action: 'initialized-empty', branch };
  }
  const refspec = `+refs/heads/${branch}:refs/remotes/origin/${branch}`;
  runGit(['fetch', '--no-tags', 'origin', refspec], dir, authEnv);
  try {
    await (deps.checkLinks ?? refuseServerFileLinks)(dir, `refs/remotes/origin/${branch}`);
  } catch (err) {
    rmSync(join(dir, '.git'), { recursive: true, force: true });
    throw err;
  }
  runGit(['checkout', '-B', branch, '--track', `origin/${branch}`], dir);
  return { action: 'cloned', branch };
}

const HIDDEN_FOLDER_RULES = new Set([GQ_DIR, `${GQ_DIR}/`].flatMap((rule) => [rule, `/${rule}`]));

export function shareFolderFiles(dir: string, options: { newCopy?: boolean } = {}): void {
  const file = join(dir, '.git', 'info', 'exclude');
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const lines = current.split('\n');
  const present = new Set(lines.map((line) => line.trim()));
  const hidesFolders = [...HIDDEN_FOLDER_RULES].some((rule) => present.has(rule));
  const hidesChildren = present.has(SERVER_FILE_EXCLUDE_RULES[0]);
  if (!hidesFolders && !hidesChildren && options.newCopy !== true) return;
  if (!hidesFolders && SERVER_FILE_EXCLUDE_RULES.every((rule) => present.has(rule))) return;
  const own = new Set<string>([...HIDDEN_FOLDER_RULES, ...SERVER_FILE_EXCLUDE_RULES]);
  const kept = lines.filter((line) => !own.has(line.trim()));
  if (kept.at(-1) === '') kept.pop();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${[...kept, ...SERVER_FILE_EXCLUDE_RULES].join('\n')}\n`);
}

export function isWikiSetUp(dir: string): boolean {
  return existsSync(join(dir, '.gitquire', 'config.yml'));
}

export function ensureAutoSyncMode(dir: string): 'written' | 'kept' {
  assertNoCommittedLocalLink(dir);
  const file = join(dir, '.gitquire', 'local', 'config.yml');
  if (existsSync(file)) {
    const current = readFileSync(file, 'utf8');
    if (/^autoSync\s*:/m.test(current)) return 'kept';
    const separator = current === '' || current.endsWith('\n') ? '' : '\n';
    appendFileSync(file, `${separator}autoSync:\n  mode: full\n`);
    return 'written';
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, 'autoSync:\n  mode: full\n');
  return 'written';
}

function cloneUrlOf(door: Pick<DoorSyncConfig, 'host' | 'repo' | 'webUrl' | 'gitHost'>): string {
  const base = door.host === 'forgejo' ? door.webUrl : `https://${door.gitHost}`;
  return `${base}/${door.repo.owner}/${door.repo.name}.git`;
}

const execFileAsync = promisify(execFile);

export async function resumeCheckout(
  dir: string,
  door: Pick<DoorSyncConfig, 'host' | 'repo' | 'webUrl' | 'gitHost'>,
): Promise<boolean> {
  if (!existsSync(join(dir, '.git')) || !isWikiSetUp(dir)) return false;
  const git = (...args: string[]) =>
    execFileAsync('git', args, { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  try {
    await git('rev-parse', '--verify', '--quiet', 'HEAD');
    await git('remote', 'set-url', 'origin', cloneUrlOf(door));
    await git('config', 'fetch.prune', 'true');
    shareFolderFiles(dir);
    ensureAutoSyncMode(dir);
    return true;
  } catch {
    return false;
  }
}
