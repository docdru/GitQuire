import { describe, expect, it } from 'vitest';
import { createForgejoRepoClient } from './forgejo-repo.ts';

const CONFIG = {
  repo: { owner: 'team', name: 'wiki' },
  branch: undefined,
  webUrl: 'https://x.org:3000',
  apiUrl: 'https://x.org:3000/api/v1',
  gitHost: 'x.org:3000',
  botToken: 'bot',
  repoToken: 'limited',
};

describe('Forgejo repository client', () => {
  it('gives Git the limited token and clones from the web address', async () => {
    const config = CONFIG;
    let auth: string | null = null;
    const client = createForgejoRepoClient(config, {
      now: () => 1000,
      fetch: (async (_input: string | URL | Request, init?: RequestInit) => {
        auth = new Headers(init?.headers).get('authorization');
        return new Response(JSON.stringify({ default_branch: 'main' }), { status: 200 });
      }) as typeof fetch,
    });
    const minted = await client.mintInstallationToken();
    expect(minted.token).toBe('limited');
    expect(minted.contents).toBe('write');
    expect(minted.expiresAt).toBeGreaterThan(1000);
    expect(await client.repoInfo(minted.token)).toEqual({
      defaultBranch: 'main',
      cloneUrl: 'https://x.org:3000/team/wiki.git',
    });
    expect(auth).toBe('token limited');
  });
});
