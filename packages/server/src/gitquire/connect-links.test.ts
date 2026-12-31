import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GitHubAppClient } from './github-app.ts';
import {
  bootstrapRepository,
  ensureAutoSyncMode,
  resumeCheckout,
  runGitSync,
} from './repo-bootstrap.ts';

const OUTSIDE = 'language: english\n';
const IDENTITY = ['-c', 'user.name=alice', '-c', 'user.email=alice@example.org'];
const LOCAL_LINKS = ['.gitquire', '.gitquire/local', '.gitquire/local/config.yml'];
const DOOR = {
  host: 'github',
  repo: { owner: 'alice', name: 'notes' },
  webUrl: 'https://example.org',
  gitHost: 'example.org',
} as const;

let root: string;
let origin: string;
let author: string;
let wiki: string;
let outside: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'gq-connect-'));
  origin = join(root, 'origin.git');
  author = join(root, 'author');
  wiki = join(root, 'wiki');
  outside = join(root, 'outside');
  for (const dir of [author, wiki, outside]) mkdirSync(dir);
  writeFileSync(join(outside, 'config.yml'), OUTSIDE);
  runGitSync(['init', '--quiet', '--bare', '--initial-branch=main', origin], root);
  runGitSync(['init', '--quiet', '--initial-branch=main'], author);
  runGitSync(['remote', 'add', 'origin', origin], author);
  writeFileSync(join(author, 'hello.md'), 'hello\n');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function push(): void {
  runGitSync(['add', '-A', '-f'], author);
  runGitSync([...IDENTITY, 'commit', '--quiet', '-m', 'change'], author);
  runGitSync(['push', '--quiet', 'origin', 'HEAD:refs/heads/main'], author);
}

function link(dir: string, path: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  symlinkSync(path.endsWith('.yml') ? join(outside, 'config.yml') : outside, join(dir, path));
}

function connect() {
  const client = {
    mintInstallationToken: async () => ({ token: 'x', expiresAt: 0 }),
    repoInfo: async () => ({ cloneUrl: origin, defaultBranch: 'main' }),
  } as unknown as GitHubAppClient;
  return bootstrapRepository(wiki, { gitHost: 'example.org', branch: undefined }, client);
}

function outsideText(): string {
  return readFileSync(join(outside, 'config.yml'), 'utf8');
}

describe('connecting a repository with links at the files of the server', () => {
  it.each(LOCAL_LINKS)('is refused for %s, and works once the link is gone', async (path) => {
    link(author, path);
    push();

    await expect(connect()).rejects.toThrow(`"${path}" (`);
    expect(existsSync(join(wiki, 'hello.md'))).toBe(false);

    rmSync(join(author, path));
    push();
    expect(await connect()).toEqual({ action: 'cloned', branch: 'main' });
    ensureAutoSyncMode(wiki);
    expect(readFileSync(join(wiki, 'hello.md'), 'utf8')).toBe('hello\n');
    expect(outsideText()).toBe(OUTSIDE);
  });

  it('still accepts links elsewhere in the repository', async () => {
    symlinkSync('hello.md', join(author, 'alias.md'));
    symlinkSync(join(outside, 'config.yml'), join(author, 'far.md'));
    push();
    expect(await connect()).toEqual({ action: 'cloned', branch: 'main' });
  });
});

describe('a wiki that already has such a link', () => {
  function checkout(tracked: boolean, path: string): void {
    runGitSync(['clone', '--quiet', author, wiki], root);
    link(wiki, path);
    if (path !== '.gitquire') writeFileSync(join(wiki, '.gitquire', 'config.yml'), '');
    if (!tracked) return;
    runGitSync(['add', '-f', path], wiki);
    runGitSync([...IDENTITY, 'commit', '--quiet', '-m', 'link'], wiki);
  }

  beforeEach(() => push());

  it.each(LOCAL_LINKS)('does not write through a committed %s', async (path) => {
    checkout(true, path);
    expect(() => ensureAutoSyncMode(wiki)).toThrow(path);
    expect(await resumeCheckout(wiki, DOOR)).toBe(false);
    expect(outsideText()).toBe(OUTSIDE);
    expect(existsSync(join(outside, 'local'))).toBe(false);
  });

  it('keeps a link that was made on the server and is not in the repository', async () => {
    checkout(false, '.gitquire/local');
    expect(await resumeCheckout(wiki, DOOR)).toBe(true);
    expect(lstatSync(join(wiki, '.gitquire/local')).isSymbolicLink()).toBe(true);
    expect(outsideText()).toContain('mode: full');
  });
});
