import {
  type GitHubAppClient,
  GitHubAppConfigError,
  GitHubUnavailableError,
  type RetryOptions,
  retryWhileUnavailable,
} from '../github-app.ts';
import type { HostRepo } from './types.ts';

const TOKEN_RECHECK_MS = 12 * 60 * 60 * 1000;

export interface ForgejoRepoConfig {
  repo: HostRepo;
  branch: string | undefined;
  webUrl: string;
  apiUrl: string;
  gitHost: string;
  botToken: string | undefined;
  repoToken: string;
}

export function createForgejoRepoClient(
  config: ForgejoRepoConfig,
  deps: { fetch?: typeof fetch; now?: () => number; retry?: RetryOptions } = {},
): GitHubAppClient {
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const label = `${config.repo.owner}/${config.repo.name}`;
  const path = `/repos/${encodeURIComponent(config.repo.owner)}/${encodeURIComponent(config.repo.name)}`;

  async function repoInfo(token: string): Promise<{ defaultBranch: string; cloneUrl: string }> {
    let response: Response;
    try {
      response = await doFetch(`${config.apiUrl}${path}`, {
        headers: {
          Accept: 'application/json',
          Authorization: `token ${token}`,
          'User-Agent': 'GitQuire',
        },
      });
    } catch (err) {
      throw new GitHubUnavailableError(
        `Could not reach Forgejo: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (response.status >= 500 || response.status === 429) {
      throw new GitHubUnavailableError(`Forgejo answered HTTP ${response.status}.`);
    }
    const body = (await response.json().catch(() => undefined)) as
      | { default_branch?: unknown; message?: unknown }
      | undefined;
    if (response.status !== 200 || typeof body?.default_branch !== 'string') {
      throw new GitHubAppConfigError(
        `Could not read ${label} with GITQUIRE_HOST_REPO_TOKEN (HTTP ${response.status}: ${typeof body?.message === 'string' ? body.message : 'no message'}).`,
      );
    }
    return { defaultBranch: body.default_branch, cloneUrl: `${config.webUrl}/${label}.git` };
  }

  return {
    mintInstallationToken: async () => ({
      token: config.repoToken,
      expiresAt: now() + TOKEN_RECHECK_MS,
      contents: 'write',
    }),
    repoInfo: (token) => retryWhileUnavailable(() => repoInfo(token), deps.retry),
  };
}
