import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { fetchChatWebhookKey } from '../chat-webhook-config.ts';
import { fetchDoorToken, parseDoorToken } from '../door-token.ts';
import { startInstallationTokenManager } from '../github-app.ts';
import { internalSecret } from '../internal-request.ts';
import { DOOR_TOKEN_LIFETIME_MS, listenTokenSocket, type TokenSocket } from './token-socket.ts';

const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
const sockets: TokenSocket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) await socket.close();
});

function ask(path: string, secret: string, socket: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(
      { socketPath: socket, path, headers: { 'x-gitquire-internal': secret } },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('token socket of the front door', () => {
  it('hands each wiki process the token for its own repository only, found by its secret', async () => {
    const mine = internalSecret();
    const socket = await listenTokenSocket({
      wikiOfSecret: (secret) =>
        secret === mine ? 'github-1' : secret === 'b' ? 'github-2' : undefined,
      repoOf: (key) => (key === 'github-1' ? { owner: 'team', name: 'a' } : undefined),
      tokenFor: async (repo) => `token-for-${repo.name}`,
      log: silentLog,
      now: () => 1000,
    });
    sockets.push(socket);
    await expect(fetchDoorToken(socket.path)).resolves.toEqual({
      token: 'token-for-a',
      expiresAt: 1000 + DOOR_TOKEN_LIFETIME_MS,
    });
    expect(await ask('/token', 'unknown', socket.path)).toBe(403);
    expect(await ask('/token', 'b', socket.path)).toBe(403);
    expect(await ask('/other', mine, socket.path)).toBe(404);
  });

  it('passes on what the token may do to the repository contents, so the wiki need not ask GitHub', async () => {
    const socket = await listenTokenSocket({
      wikiOfSecret: () => 'github-1',
      repoOf: () => ({ owner: 'team', name: 'a' }),
      tokenFor: async () => 't',
      contentsOf: () => 'write',
      log: silentLog,
      now: () => 1000,
    });
    sockets.push(socket);
    await expect(fetchDoorToken(socket.path)).resolves.toEqual({
      token: 't',
      expiresAt: 1000 + DOOR_TOKEN_LIFETIME_MS,
      contents: 'write',
    });
    expect(parseDoorToken(200, '{"token":"t","expiresAt":5,"contents":"read"}')).toEqual({
      token: 't',
      expiresAt: 5,
      contents: 'read',
    });
    expect(parseDoorToken(200, '{"token":"t","expiresAt":5,"contents":7}')).toEqual({
      token: 't',
      expiresAt: 5,
    });
  });

  it('lets a GitHub wiki behind the front door push when its token may write, without asking GitHub', async () => {
    const socket = await listenTokenSocket({
      wikiOfSecret: () => 'github-1',
      repoOf: () => ({ owner: 'team', name: 'a' }),
      tokenFor: async () => 't',
      contentsOf: () => 'write',
      log: silentLog,
    });
    sockets.push(socket);
    const manager = await startInstallationTokenManager(
      { repo: { owner: 'team', name: 'a' }, gitHost: 'github.com' },
      {
        mintInstallationToken: () => fetchDoorToken(socket.path),
        repoInfo: async () => ({ defaultBranch: 'main' }),
      } as never,
      { log: silentLog },
    );
    const askedGitHub: string[] = [];
    const check = manager.wrapCheckPushPermission(async (opts) => {
      askedGitHub.push(opts.repo);
      return { kind: 'denied', reason: 'no-collaborator' };
    });
    expect(await check({ owner: 'team', repo: 'a', host: 'github.com' })).toEqual({
      kind: 'allowed',
    });
    expect(askedGitHub).toEqual([]);
    manager.stop();
  });

  it('answers 503 without a token, which the wiki reads as "try again"', async () => {
    const socket = await listenTokenSocket({
      wikiOfSecret: () => 'github-1',
      repoOf: () => ({ owner: 'team', name: 'a' }),
      tokenFor: async () => undefined,
      log: silentLog,
    });
    sockets.push(socket);
    await expect(fetchDoorToken(socket.path)).rejects.toThrow(/no token/);
    expect(parseDoorToken(200, '{"token":"t","expiresAt":5}')).toEqual({
      token: 't',
      expiresAt: 5,
    });
    expect(parseDoorToken(200, '{"token":""}')).toBeUndefined();
    expect(parseDoorToken(503, '{}')).toBeUndefined();
  });

  it('hands each wiki process the key for its own chat address only', async () => {
    const mine = internalSecret();
    const socket = await listenTokenSocket({
      wikiOfSecret: (secret) =>
        secret === mine ? 'github-1' : secret === 'off' ? 'github-2' : undefined,
      chatWebhookKeyOf: (key) => `key-of-${key}-${'x'.repeat(32)}`,
      repoOf: (key) => (key === 'github-1' ? { owner: 'team', name: 'a' } : undefined),
      tokenFor: async () => undefined,
      log: silentLog,
    });
    sockets.push(socket);
    await expect(fetchChatWebhookKey(socket.path)).resolves.toBe(
      `key-of-github-1-${'x'.repeat(32)}`,
    );
    expect(await ask('/chat-webhook-key', 'unknown', socket.path)).toBe(403);
    expect(await ask('/chat-webhook-key', 'off', socket.path)).toBe(403);
    const without = await listenTokenSocket({
      wikiOfSecret: () => 'github-1',
      repoOf: () => undefined,
      tokenFor: async () => undefined,
      log: silentLog,
    });
    sockets.push(without);
    expect(await ask('/chat-webhook-key', mine, without.path)).toBe(404);
    await expect(fetchChatWebhookKey(without.path)).rejects.toThrow('404');
  });
});
