import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resumeCheckout, runGitSync } from './repo-bootstrap.ts';

const door = {
  host: 'github',
  repo: { owner: 'team', name: 'new-name' },
  webUrl: 'https://github.com',
  gitHost: 'github.com',
} as const;

const IDENTITY = {
  GIT_AUTHOR_NAME: 'alice',
  GIT_AUTHOR_EMAIL: 'alice@example.org',
  GIT_COMMITTER_NAME: 'alice',
  GIT_COMMITTER_EMAIL: 'alice@example.org',
};

describe('resumeCheckout', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'gq-resume-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function checkout(options: { commit: boolean }): void {
    runGitSync(['init', '--initial-branch', 'main'], dir);
    runGitSync(['remote', 'add', 'origin', 'https://github.com/team/old-name.git'], dir);
    if (options.commit) {
      runGitSync(['commit', '--allow-empty', '--no-gpg-sign', '-m', 'first'], dir, IDENTITY);
    }
    mkdirSync(join(dir, '.gitquire'));
    writeFileSync(join(dir, '.gitquire', 'config.yml'), '');
  }

  const originUrl = () => runGitSync(['config', '--get', 'remote.origin.url'], dir).trim();

  it('points a finished checkout at the repository’s current address and turns sync on', async () => {
    checkout({ commit: true });
    expect(await resumeCheckout(dir, door)).toBe(true);
    expect(originUrl()).toBe('https://github.com/team/new-name.git');
    expect(runGitSync(['config', '--get', 'fetch.prune'], dir).trim()).toBe('true');
    expect(readFileSync(join(dir, '.gitquire', 'local', 'config.yml'), 'utf8')).toContain(
      'mode: full',
    );
  });

  it('uses the Forgejo web address, a subpath included', async () => {
    checkout({ commit: true });
    const forgejo = {
      ...door,
      host: 'forgejo',
      webUrl: 'https://git.example.org/forge',
      gitHost: 'git.example.org',
    } as const;
    expect(await resumeCheckout(dir, forgejo)).toBe(true);
    expect(originUrl()).toBe('https://git.example.org/forge/team/new-name.git');
  });

  it('leaves a new folder and a clone without a commit to the full setup', async () => {
    expect(await resumeCheckout(dir, door)).toBe(false);
    expect(existsSync(join(dir, '.gitquire'))).toBe(false);
    checkout({ commit: false });
    expect(await resumeCheckout(dir, door)).toBe(false);
    expect(originUrl()).toBe('https://github.com/team/old-name.git');
  });
});
