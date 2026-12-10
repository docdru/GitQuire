import { credentialHostFromRemoteUrl } from '@gitquire/core';
import {
  type CredentialUrlMatchReader,
  type GitHubAccountSource,
  loginShapedUserinfoUser,
  resolveGitHubAccountFromUrl,
  sameGitHubLogin,
} from '@gitquire/server';
import type { SimpleGitOptions } from 'simple-git';
import type { GhDetectResult } from '../auth/gh-detect.ts';
import { type ResolvedAuth, resolveAuth } from '../auth/resolve-auth.ts';
import type { TokenStore } from '../auth/token-store.ts';
import { parseGitUrl } from '../github/url.ts';

const CLONE_USER_ENVIRONMENT: readonly string[] = ['EDITOR', 'VISUAL', 'PAGER', 'SSH_ASKPASS'];

const CLONE_DROPPED_GIT_ENVIRONMENT = new Set([
  'git_dir',
  'git_work_tree',
  'git_index_file',
  'git_object_directory',
  'git_alternate_object_directories',
  'git_common_dir',
  'git_namespace',
  'git_prefix',
  'git_exec_path',
  'git_external_diff',
  'git_proxy_command',
  'git_template_dir',
  'git_config',
]);

function isDroppedGitEnvironmentKey(key: string): boolean {
  return CLONE_DROPPED_GIT_ENVIRONMENT.has(key.toLowerCase());
}

export interface CloneEnvOptions {
  keepGitEnvironment?: boolean;
}

export function buildCloneEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env,
  options: CloneEnvOptions = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    if (!options.keepGitEnvironment && isDroppedGitEnvironmentKey(key)) continue;
    env[key] = value;
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.LANG = 'C';
  env.LC_ALL = 'C';
  return env;
}

export function buildCloneAuthEnv(
  resolved: Pick<ResolvedAuth, 'relayToken'>,
  sourceEnv: NodeJS.ProcessEnv = process.env,
  options: CloneEnvOptions = {},
): Record<string, string> {
  const env = buildCloneEnv(sourceEnv, options);
  if (resolved.relayToken) {
    env.GITQUIRE_GH_TOKEN = resolved.relayToken.token;
    env.GITQUIRE_GH_TOKEN_HOST = resolved.relayToken.host;
    if (resolved.relayToken.login) env.GITQUIRE_GH_TOKEN_LOGIN = resolved.relayToken.login;
    else delete env.GITQUIRE_GH_TOKEN_LOGIN;
  } else {
    delete env.GITQUIRE_GH_TOKEN;
    delete env.GITQUIRE_GH_TOKEN_HOST;
    delete env.GITQUIRE_GH_TOKEN_LOGIN;
  }
  return env;
}

export function resolveSelfCliArgs(
  argv: readonly string[] = process.argv,
  execPath: string = process.execPath,
): string[] {
  const entry = argv[1];
  return entry ? [execPath, entry] : [execPath];
}

export function buildCloneGitOptions(
  cwd: string,
  gitConfig: string[],
  env: Record<string, string> = {},
): Partial<SimpleGitOptions> {
  return {
    baseDir: cwd,
    config: gitConfig,
    allowEnvironment: [...CLONE_USER_ENVIRONMENT, ...Object.keys(env)],
    unsafe: {
      allowUnsafeCredentialHelper: true,
      allowUnsafePager: true,
      allowUnsafeSshCommand: true,
      allowUnsafeAskPass: true,
      allowUnsafeEditor: true,
      allowUnsafeConfigEnvCount: true,
      allowUnsafeUrlRewrite: true,
    },
  };
}

export interface CloneAuthResolution {
  auth: ResolvedAuth;
  declaredMiss?: {
    declaredLogin: string;
    declaredSource: Exclude<GitHubAccountSource, 'active'>;
  };
}

export function formatDeclaredAccountMiss(
  miss: CloneAuthResolution['declaredMiss'],
  wording: { url: string; operation: string },
): string | null {
  if (miss === undefined) return null;
  const { declaredLogin, declaredSource } = miss;
  let mechanism: string;
  switch (declaredSource) {
    case 'remote-url':
      mechanism = `${wording.url} names ${declaredLogin}`;
      break;
    case 'credential-config':
      mechanism = `Your Git credential configuration names ${declaredLogin}`;
      break;
    default:
      mechanism = `Your Git configuration names ${declaredLogin}`;
  }
  return (
    `⚠ ${mechanism}, but the GitHub CLI couldn't confirm that account — ${wording.operation} used its active account.\n` +
    `  Run \`gh auth status\` to see which account that is. If ${declaredLogin} is listed as active, nothing is wrong; confirming an account by name needs GitHub CLI 2.40 or newer.\n`
  );
}

export async function resolveCloneAuth(
  cloneUrl: string,
  tokenStore: TokenStore,
  options: {
    selfCliArgs?: readonly string[];
    cwd?: string;
    _detectGhFn?: (host?: string, options?: { login?: string }) => GhDetectResult;
    _readCredentialUrlMatch?: CredentialUrlMatchReader;
  } = {},
): Promise<CloneAuthResolution> {
  const parsed = parseGitUrl(cloneUrl);
  if (!parsed) {
    throw new Error(`Invalid git URL: ${stripUrlPassword(cloneUrl)}`);
  }
  if (cloneUrl.trim().startsWith('http://')) return { auth: { tier: 'none', gitConfig: [] } };
  const account = resolveGitHubAccountFromUrl(cloneUrl, {
    cwd: options.cwd,
    _readCredentialUrlMatch: options._readCredentialUrlMatch,
  });
  const credentialHost = credentialHostFromRemoteUrl(cloneUrl) ?? undefined;
  const auth = await resolveAuth(
    account.host ?? parsed.hostname,
    tokenStore,
    { selfCliArgs: options.selfCliArgs, login: account.login, credentialHost },
    options._detectGhFn,
  );
  const declaredMiss =
    account.login !== undefined &&
    auth.tier === 'A' &&
    !sameGitHubLogin(auth.relayToken?.login, account.login)
      ? { declaredLogin: account.login, declaredSource: account.source }
      : undefined;
  return { auth, ...(declaredMiss !== undefined ? { declaredMiss } : {}) };
}

function stripUrlPassword(url: string): string {
  return url.replace(
    /^([a-z][a-z0-9+.-]*:\/\/)([^/]*)@/i,
    (_whole, scheme: string, userinfo: string) => {
      const colon = userinfo.indexOf(':');
      const user = colon === -1 ? userinfo : userinfo.slice(0, colon);
      return user !== '' && loginShapedUserinfoUser(user) !== undefined
        ? `${scheme}${user}@`
        : scheme;
    },
  );
}
