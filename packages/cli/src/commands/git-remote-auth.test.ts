import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simpleGit } from '@gitquire/server';
import type { SimpleGitOptions } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest';
import type { ExecFileSyncFn, GhDetectResult } from '../auth/gh-detect.ts';
import { detectGh } from '../auth/gh-detect.ts';
import { FileBackend } from '../auth/token-store.ts';
import {
  buildCloneAuthEnv,
  buildCloneEnv,
  buildCloneGitOptions,
  formatDeclaredAccountMiss,
  resolveCloneAuth,
  resolveSelfCliArgs,
} from './git-remote-auth.ts';

beforeEach(() => {
  vi.stubEnv('GITQUIRE_CHANNEL', 'stable');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function formatDeclaredMissWarning(
  miss: Parameters<typeof formatDeclaredAccountMiss>[0],
): string | null {
  return formatDeclaredAccountMiss(miss, { url: 'The remote URL', operation: 'the push' });
}

describe('resolveSelfCliArgs', () => {
  it('returns [execPath, cliEntry] from argv', () => {
    expect(resolveSelfCliArgs(['/usr/bin/node', '/app/cli.mjs', 'sync'], '/usr/bin/node')).toEqual([
      '/usr/bin/node',
      '/app/cli.mjs',
    ]);
  });

  it('falls back to [execPath] when argv has no entry script', () => {
    expect(resolveSelfCliArgs(['/usr/bin/node'], '/usr/bin/node')).toEqual(['/usr/bin/node']);
  });

  it('treats an empty-string argv[1] as absent and falls back to [execPath]', () => {
    expect(resolveSelfCliArgs(['/usr/bin/node', ''], '/usr/bin/node')).toEqual(['/usr/bin/node']);
  });
});

describe('resolveCloneAuth', () => {
  let tmpDir: string;
  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'ok-clone-auth-'));
  });
  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  const SELF: readonly string[] = ['/node', '/cli.mjs'];
  const makeStore = () => new FileBackend(join(tmpDir, 'auth.yml'));

  function scriptedGh(script: Record<string, string>): {
    detect: (host?: string, options?: { login?: string }) => GhDetectResult;
    calls: string[];
  } {
    const calls: string[] = [];
    const exec = ((cmd: string, args: readonly string[]) => {
      const argv = `${cmd} ${args.join(' ')}`;
      calls.push(argv);
      const out = script[argv];
      if (out === undefined) throw new Error(`gh exited 1: ${argv}`);
      return out;
    }) as unknown as ExecFileSyncFn;
    return {
      detect: (host?: string, options?: { login?: string }) =>
        detectGh(host, { login: options?.login, _exec: exec, _fileExists: () => false }),
      calls,
    };
  }

  test('a userinfo clone URL authenticates as that account', async () => {
    const gh = scriptedGh({
      'gh auth token --hostname github.com --user alice': 'ghs_alice',
      'gh auth token --hostname github.com': 'ghs_bob_active',
    });
    const { auth: resolved, declaredMiss } = await resolveCloneAuth(
      'https://alice@github.com/o/r',
      makeStore(),
      {
        selfCliArgs: SELF,
        _detectGhFn: gh.detect,
      },
    );
    expect(resolved.tier).toBe('A');
    expect(resolved.relayToken).toEqual({ token: 'ghs_alice', host: 'github.com', login: 'alice' });
    expect(gh.calls).toEqual(['gh auth token --hostname github.com --user alice']);
    expect(declaredMiss).toBeUndefined();
  });

  test('a credential.<url>.username declaration rides into gh the same way', async () => {
    const gh = scriptedGh({
      'gh auth token --hostname github.com --user workbot': 'ghs_workbot',
    });
    const { auth: resolved, declaredMiss } = await resolveCloneAuth(
      'https://github.com/bigcorp/secret',
      makeStore(),
      {
        selfCliArgs: SELF,
        _detectGhFn: gh.detect,
        _readCredentialUrlMatch: () =>
          'credential.helper osxkeychain\ncredential.username workbot\n',
      },
    );
    expect(declaredMiss).toBeUndefined();
    expect(resolved.relayToken).toEqual({
      token: 'ghs_workbot',
      host: 'github.com',
      login: 'workbot',
    });
    expect(gh.calls).toEqual(['gh auth token --hostname github.com --user workbot']);
  });

  test('no declared account: gh is asked without --user — the repo owner never becomes an account selector', async () => {
    const gh = scriptedGh({ 'gh auth token --hostname github.com': 'ghs_active' });
    const { auth: resolved, declaredMiss } = await resolveCloneAuth(
      'https://github.com/inkeep/some-repo',
      makeStore(),
      {
        selfCliArgs: SELF,
        _detectGhFn: gh.detect,
        _readCredentialUrlMatch: () => null,
      },
    );
    expect(resolved.tier).toBe('A');
    expect(resolved.relayToken).toEqual({ token: 'ghs_active', host: 'github.com' });
    expect(gh.calls).toEqual(['gh auth token --hostname github.com']);
    expect(declaredMiss).toBeUndefined();
  });

  test.each([
    ['https://git.corp.example:8443/team/kb.git', 'git.corp.example:8443'],
    ['https://Git.Corp.example/team/kb.git', 'git.corp.example'],
    ['https://git.corp.example:443/team/kb.git', 'git.corp.example'],
  ])('a token stored for the host git asks for authenticates a clone of %s', async (url, key) => {
    const store = makeStore();
    await store.set(key, 'alice', 'tok_A', { gitProtocol: 'https' });

    const { auth: resolved } = await resolveCloneAuth(url, store, {
      selfCliArgs: SELF,
      _detectGhFn: () => ({ available: false }),
      _readCredentialUrlMatch: () => null,
    });

    expect(resolved.tier).toBe('B');
    expect(resolved.gitConfig[0]).toBe('credential.helper=');
  });

  test.each(['http://git.corp.example/team/kb.git', 'http://git.corp.example:8080/team/kb.git'])(
    'a plain-http clone of %s keeps ambient git credentials, since the helper answers only https',
    async (url) => {
      const store = makeStore();
      await store.set('git.corp.example', 'alice', 'tok_A', { gitProtocol: 'https' });

      const { auth: resolved } = await resolveCloneAuth(url, store, {
        selfCliArgs: SELF,
        _detectGhFn: () => ({ available: true, token: 'ghs_x', fallback: false }),
        _readCredentialUrlMatch: () => null,
      });

      expect(resolved).toEqual({ tier: 'none', gitConfig: [] });
    },
  );

  test('a clone URL with a port still finds an entry stored under the bare host', async () => {
    const store = makeStore();
    await store.set('ghes.corp.example', 'alice', 'tok_A', { gitProtocol: 'https' });

    const { auth: resolved } = await resolveCloneAuth('https://ghes.corp.example:8443/o/r', store, {
      selfCliArgs: SELF,
      _detectGhFn: () => ({ available: false }),
      _readCredentialUrlMatch: () => null,
    });

    expect(resolved.tier).toBe('B');
  });

  test('an unparseable clone URL is rejected the way runClone rejects it', async () => {
    await expect(resolveCloneAuth('not-a-url', makeStore(), { selfCliArgs: SELF })).rejects.toThrow(
      'Invalid git URL: not-a-url',
    );
  });

  test('a declared account gh cannot serve falls back to the active token, never to tier none', async () => {
    const gh = scriptedGh({ 'gh auth token --hostname github.com': 'ghs_bob_active' });
    const { auth: resolved, declaredMiss } = await resolveCloneAuth(
      'https://alice@github.com/o/r',
      makeStore(),
      {
        selfCliArgs: SELF,
        _detectGhFn: gh.detect,
      },
    );
    expect(resolved.tier).toBe('A');
    expect(resolved.relayToken).toEqual({ token: 'ghs_bob_active', host: 'github.com' });
    expect(resolved.relayToken).not.toHaveProperty('login');
    expect(gh.calls).toEqual([
      'gh auth token --hostname github.com --user alice',
      'gh auth token --hostname github.com',
    ]);
    expect(declaredMiss).toEqual({ declaredLogin: 'alice', declaredSource: 'remote-url' });
  });

  test('a resolved login differing only in case is not a declared miss', async () => {
    const { auth: resolved, declaredMiss } = await resolveCloneAuth(
      'https://Alice@github.com/o/r',
      makeStore(),
      {
        selfCliArgs: SELF,
        _detectGhFn: () => ({
          available: true,
          token: 'ghs_alice',
          resolvedLogin: 'alice',
          fallback: false,
        }),
      },
    );
    expect(resolved.tier).toBe('A');
    expect(resolved.relayToken?.login).toBe('alice');
    expect(declaredMiss).toBeUndefined();
  });

  test('a credential-config declaration gh cannot serve reports the miss with its mechanism', async () => {
    const gh = scriptedGh({ 'gh auth token --hostname github.com': 'ghs_bob_active' });
    const { declaredMiss } = await resolveCloneAuth(
      'https://github.com/bigcorp/secret',
      makeStore(),
      {
        selfCliArgs: SELF,
        _detectGhFn: gh.detect,
        _readCredentialUrlMatch: () =>
          'credential.helper osxkeychain\ncredential.username workbot\n',
      },
    );
    expect(declaredMiss).toEqual({ declaredLogin: 'workbot', declaredSource: 'credential-config' });
  });

  test('a non-canonical host spelling resolves gh and the relay against the normalized host', async () => {
    const gh = scriptedGh({
      'gh auth token --hostname github.com --user alice': 'ghs_alice',
    });
    const { auth: resolved } = await resolveCloneAuth(
      'https://alice@WWW.GitHub.com/o/r',
      makeStore(),
      {
        selfCliArgs: SELF,
        _detectGhFn: gh.detect,
      },
    );
    expect(resolved.relayToken).toEqual({ token: 'ghs_alice', host: 'github.com', login: 'alice' });
    expect(gh.calls).toEqual(['gh auth token --hostname github.com --user alice']);
  });

  test('an unparseable URL with an embedded credential is not echoed into the error', async () => {
    await expect(
      resolveCloneAuth('https://user:s3cretpw@%%%bogus', makeStore(), { selfCliArgs: SELF }),
    ).rejects.toThrow(/^(?!.*s3cretpw).*Invalid git URL/);
  });
});

describe('formatDeclaredMissWarning', () => {
  test('names the remote-URL mechanism', () => {
    expect(
      formatDeclaredMissWarning({
        declaredLogin: 'alice',
        declaredSource: 'remote-url',
      }),
    ).toContain(
      "\u26a0 The remote URL names alice, but the GitHub CLI couldn't confirm that account — the push used its active account.\n",
    );
  });

  test('names the credential-config mechanism', () => {
    const line = formatDeclaredMissWarning({
      declaredLogin: 'workbot',
      declaredSource: 'credential-config',
    });
    expect(line).toContain('Your Git credential configuration names workbot');
    expect(line?.endsWith('\n')).toBe(true);
  });

  test('an unrecognized mechanism degrades to the generic wording', () => {
    const line = formatDeclaredMissWarning({
      declaredLogin: 'alice',
      declaredSource: 'far-future-mechanism' as 'remote-url',
    });
    expect(line).toContain('Your Git configuration names alice');
    expect(line).not.toContain('remote URL');
    expect(line).not.toContain('credential configuration');
  });

  test('an honored declaration produces no warning', () => {
    expect(formatDeclaredMissWarning(undefined)).toBeNull();
  });

  test("the copy asserts only that the account wasn't confirmed", () => {
    const line = formatDeclaredMissWarning({
      declaredLogin: 'alice',
      declaredSource: 'remote-url',
    });
    expect(line).toContain("couldn't confirm that account");
    expect(line).not.toContain('credentials couldn');
  });

  test('the warning names a command that settles the false-alarm cases', () => {
    const line = formatDeclaredMissWarning({
      declaredLogin: 'alice',
      declaredSource: 'remote-url',
    });
    expect(line).toContain('gh auth status');
    expect(line).toContain('2.40');
    expect(line).toContain('If alice is listed as active');
  });
});

describe('buildCloneEnv', () => {
  test('inherits PATH and HOME from the source env', () => {
    const env = buildCloneEnv({ PATH: '/opt/homebrew/bin:/usr/bin', HOME: '/Users/me' });
    expect(env.PATH).toBe('/opt/homebrew/bin:/usr/bin');
    expect(env.HOME).toBe('/Users/me');
  });

  test('pins GIT_TERMINAL_PROMPT=0 and LANG/LC_ALL=C, overriding inherited locale', () => {
    const env = buildCloneEnv({ PATH: '/usr/bin', LANG: 'fr_FR.UTF-8', LC_ALL: 'fr_FR.UTF-8' });
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(env.LANG).toBe('C');
    expect(env.LC_ALL).toBe('C');
  });

  test('drops undefined entries (no `undefined` strings reach the child env)', () => {
    const env = buildCloneEnv({ PATH: '/usr/bin', SOME_UNSET: undefined });
    expect('SOME_UNSET' in env).toBe(false);
  });

  test('drops repository-location and command GIT_ variables and keeps the rest', () => {
    const env = buildCloneEnv({
      PATH: '/usr/bin',
      GIT_SSL_CAINFO: '/etc/ca.pem',
      GIT_SSH_COMMAND: 'ssh -i key',
      GIT_LFS_SKIP_SMUDGE: '1',
      GIT_CONFIG_COUNT: '1',
      GIT_DIR: '/elsewhere/.git',
      GIT_WORK_TREE: '/elsewhere',
      GIT_INDEX_FILE: '/elsewhere/index',
      GIT_EXEC_PATH: '/tmp/evil',
      GIT_EXTERNAL_DIFF: '/tmp/evil',
    });
    expect(env.GIT_SSL_CAINFO).toBe('/etc/ca.pem');
    expect(env.GIT_SSH_COMMAND).toBe('ssh -i key');
    expect(env.GIT_LFS_SKIP_SMUDGE).toBe('1');
    expect(env.GIT_CONFIG_COUNT).toBe('1');
    for (const key of [
      'GIT_DIR',
      'GIT_WORK_TREE',
      'GIT_INDEX_FILE',
      'GIT_EXEC_PATH',
      'GIT_EXTERNAL_DIFF',
    ]) {
      expect(key in env).toBe(false);
    }
  });

  test('a clone env built from an ambient GIT_SSL_CAINFO runs git without tripping the guard', async () => {
    const env = buildCloneEnv({
      PATH: process.env.PATH ?? '',
      GIT_SSL_CAINFO: '/etc/ca.pem',
      GIT_LFS_SKIP_SMUDGE: '1',
      GIT_EXEC_PATH: '/tmp/evil',
    });
    const out = await simpleGit(buildCloneGitOptions(tmpdir(), [], env))
      .env(env)
      .raw(['--version']);
    expect(out).toContain('git version');
  });
});

describe('buildCloneAuthEnv', () => {
  test('sets GITQUIRE_GH_TOKEN and GITQUIRE_GH_TOKEN_HOST when a relay token is present', () => {
    const env = buildCloneAuthEnv(
      { relayToken: { token: 'ghs_relay', host: 'github.com' } },
      { PATH: '/usr/bin' },
    );
    expect(env.GITQUIRE_GH_TOKEN).toBe('ghs_relay');
    expect(env.GITQUIRE_GH_TOKEN_HOST).toBe('github.com');
  });

  test('sets no relay vars when relayToken is absent (Tier B/C/none)', () => {
    const env = buildCloneAuthEnv({}, { PATH: '/usr/bin' });
    expect('GITQUIRE_GH_TOKEN' in env).toBe(false);
    expect('GITQUIRE_GH_TOKEN_HOST' in env).toBe(false);
  });

  test('strips an inherited GITQUIRE_GH_TOKEN when no relay token was resolved', () => {
    const env = buildCloneAuthEnv(
      {},
      { PATH: '/usr/bin', GITQUIRE_GH_TOKEN: 'ghs_stale', GITQUIRE_GH_TOKEN_HOST: 'github.com' },
    );
    expect('GITQUIRE_GH_TOKEN' in env).toBe(false);
    expect('GITQUIRE_GH_TOKEN_HOST' in env).toBe(false);
  });

  test('a resolved relay token overrides an inherited stale one', () => {
    const env = buildCloneAuthEnv(
      { relayToken: { token: 'ghs_fresh', host: 'ghes.acme.test' } },
      { PATH: '/usr/bin', GITQUIRE_GH_TOKEN: 'ghs_stale', GITQUIRE_GH_TOKEN_HOST: 'github.com' },
    );
    expect(env.GITQUIRE_GH_TOKEN).toBe('ghs_fresh');
    expect(env.GITQUIRE_GH_TOKEN_HOST).toBe('ghes.acme.test');
  });

  test('relays GITQUIRE_GH_TOKEN_LOGIN when the relay token names its account', () => {
    const env = buildCloneAuthEnv(
      { relayToken: { token: 'ghs_relay', host: 'github.com', login: 'alice' } },
      { PATH: '/usr/bin' },
    );
    expect(env.GITQUIRE_GH_TOKEN_LOGIN).toBe('alice');
  });

  test('an anonymous relay token sets no login var and strips an inherited one', () => {
    const env = buildCloneAuthEnv(
      { relayToken: { token: 'ghs_relay', host: 'github.com' } },
      { PATH: '/usr/bin', GITQUIRE_GH_TOKEN_LOGIN: 'stale-name' },
    );
    expect(env.GITQUIRE_GH_TOKEN).toBe('ghs_relay');
    expect('GITQUIRE_GH_TOKEN_LOGIN' in env).toBe(false);
  });

  test('strips an inherited GITQUIRE_GH_TOKEN_LOGIN when no relay token was resolved', () => {
    const env = buildCloneAuthEnv({}, { PATH: '/usr/bin', GITQUIRE_GH_TOKEN_LOGIN: 'stale-name' });
    expect('GITQUIRE_GH_TOKEN_LOGIN' in env).toBe(false);
  });
});

describe('buildCloneGitOptions', () => {
  test('opts into the env-based unsafe flags so the user PAGER/SSH/askpass/editor/GIT_CONFIG_COUNT env is honored', () => {
    const o = buildCloneGitOptions('/work/dir', ['credential.helper=!gh auth git-credential']);
    expect(o.baseDir).toBe('/work/dir');
    expect(o.config).toEqual(['credential.helper=!gh auth git-credential']);
    expect(o.unsafe).toEqual({
      allowUnsafeCredentialHelper: true,
      allowUnsafePager: true,
      allowUnsafeSshCommand: true,
      allowUnsafeAskPass: true,
      allowUnsafeEditor: true,
      allowUnsafeConfigEnvCount: true,
      allowUnsafeUrlRewrite: true,
    });
    expect(o.allowEnvironment).toEqual(expect.arrayContaining(['EDITOR', 'PAGER']));
    expect(
      buildCloneGitOptions('/work/dir', [], { GIT_SSH_COMMAND: 'ssh' }).allowEnvironment,
    ).toContain('GIT_SSH_COMMAND');
  });

  test('passes an empty config through unchanged (no credential helper injected)', () => {
    const o = buildCloneGitOptions('/work/dir', []);
    expect(o.config).toEqual([]);
    expect(o.unsafe?.allowUnsafePager).toBe(true);
  });
});

describe('buildCloneGitOptions — simple-git EDITOR env guard', () => {
  const editorEnv: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    EDITOR: 'vim',
  };

  it('negative control: without allowUnsafeEditor the guard rejects when EDITOR is set', async () => {
    const git = simpleGit({ baseDir: tmpdir() } as Partial<SimpleGitOptions>).env(editorEnv);
    let err: unknown;
    try {
      await git.raw(['--version']);
    } catch (e) {
      err = e;
    }
    expect(String(err instanceof Error ? err.message : err)).toContain('allowUnsafeEditor');
  });

  it('buildCloneGitOptions honors EDITOR — git runs instead of tripping the guard', async () => {
    const git = simpleGit(buildCloneGitOptions(tmpdir(), [])).env(editorEnv);
    const out = await git.raw(['--version']);
    expect(out).toContain('git version');
  });
});
