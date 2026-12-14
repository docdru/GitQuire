import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionUser } from './access-gate.ts';
import { CHAT_DELIVERED_TEXT, ChatPostError, chatStatePath } from './chat-notifier.ts';
import {
  CHAT_WEBHOOK_API,
  CHAT_WEBHOOK_TEST_API,
  type ChatWebhookView,
  createChatWebhookApi,
} from './chat-webhook-api.ts';
import { createChatWebhooks, DAMAGED_WEBHOOK_TEXT } from './chat-webhook-config.ts';
import { chatWebhookPath } from './chat-webhook-store.ts';

const SECRET = 'k'.repeat(64);
const OWN = 'https://discord.com/api/webhooks/123456/very-secret-token-value';
const OTHER = 'https://hooks.slack.com/services/T000/B000/another-secret-value';
const SERVER = 'https://hooks.slack.com/services/T/B/server-secret-value';
const ADMIN: SessionUser = { id: 1, login: 'alice', name: 'Alice', avatarUrl: '', repoAdmin: true };
const MEMBER: SessionUser = { id: 2, login: 'bob', name: 'Bob', avatarUrl: '' };
const SERVER_ADMIN: SessionUser = { id: 3, login: 'Carol', name: 'Carol', avatarUrl: '' };
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const PUBLIC: Record<string, string> = {
  'discord.com': '162.159.135.232',
  'hooks.slack.com': '34.226.36.47',
  'chat.internal.example': '10.1.2.3',
};

interface SetUpOptions {
  env?: Record<string, string>;
  key?: string | undefined;
  post?: (url: string, payload: unknown) => Promise<void>;
}

function setUp(options: SetUpOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gq-chat-webhook-api-'));
  dirs.push(dir);
  const env = { GITQUIRE_WIKI_NAME: 'github/acme/handbook', ...options.env };
  const key = 'key' in options ? options.key : SECRET;
  const posts: { url: string; payload: unknown }[] = [];
  const logs: unknown[] = [];
  let clock = new Date('2026-12-08T10:00:00Z').getTime();
  const webhooks = createChatWebhooks({
    env,
    projectDir: dir,
    key: { current: () => key, problem: () => undefined, ready: async () => key },
    resolve: async (host) => {
      const address = PUBLIC[host];
      if (address === undefined) throw new Error('not found');
      return [{ address, family: 4 }];
    },
    ownPost:
      options.post ??
      (async (url, payload) => {
        posts.push({ url, payload });
      }),
    serverPost: async (url, payload) => {
      posts.push({ url, payload });
    },
  });
  const api = createChatWebhookApi({
    webhooks,
    stateFile: chatStatePath(dir),
    env,
    log: { info: (fields: unknown) => logs.push(fields) },
    now: () => new Date(clock),
  });
  const call = (
    method: string,
    path: string,
    user: SessionUser | undefined,
    body: Record<string, unknown> = {},
  ) => api.answer(method, path, user, async () => body);
  return {
    dir,
    webhooks,
    posts,
    logs,
    call,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

function viewOf(reply: { body: unknown }): ChatWebhookView {
  return reply.body as ChatWebhookView;
}

describe('GET the chat setting', () => {
  it('reads as the server channel when nothing is set, with canEdit for admins only', async () => {
    const { call } = setUp({ env: { GITQUIRE_CHAT_WEBHOOK_URL: SERVER } });
    const admin = await call('GET', CHAT_WEBHOOK_API, ADMIN);
    expect(admin.status).toBe(200);
    expect(admin.body).toEqual({
      mode: 'server',
      canEdit: true,
      server: { set: true, host: 'hooks.slack.com', format: 'slack' },
    });
    expect(viewOf(await call('GET', CHAT_WEBHOOK_API, MEMBER)).canEdit).toBe(false);
    expect(JSON.stringify(admin.body)).not.toContain('server-secret-value');
  });

  it('counts only repository admins as wiki admins, not GITQUIRE_ADMINS', async () => {
    const { call, webhooks } = setUp({ env: { GITQUIRE_ADMINS: 'carol, dave' } });
    expect(viewOf(await call('GET', CHAT_WEBHOOK_API, SERVER_ADMIN)).canEdit).toBe(false);
    const put = await call('PUT', CHAT_WEBHOOK_API, SERVER_ADMIN, { mode: 'off' });
    expect(put.status).toBe(403);
    expect(put.body).toMatchObject({ error: 'not-admin' });
    expect(webhooks.store.read()).toEqual({ kind: 'none' });
    const notAdmin = { ...ADMIN, repoAdmin: false };
    expect(viewOf(await call('GET', CHAT_WEBHOOK_API, notAdmin)).canEdit).toBe(false);
  });

  it('asks for a sign-in without a person', async () => {
    const { call } = setUp();
    expect((await call('GET', CHAT_WEBHOOK_API, undefined)).status).toBe(401);
  });

  it('shows the saved address only masked, with who and when and the last post', async () => {
    const { call, dir } = setUp();
    await call('PUT', CHAT_WEBHOOK_API, ADMIN, { mode: 'own', url: OWN });
    const last = { at: '2026-12-08T11:00:00.000Z', ok: true, text: CHAT_DELIVERED_TEXT };
    writeFileSync(
      chatStatePath(dir),
      JSON.stringify({ version: 1, since: '2026-12-08T10:00:00Z', posted: [], last }),
    );
    const reply = await call('GET', CHAT_WEBHOOK_API, MEMBER);
    expect(reply.body).toEqual({
      mode: 'own',
      canEdit: false,
      server: { set: false },
      own: {
        host: 'discord.com',
        masked: expect.stringContaining('discord.com/api/…'),
        format: 'discord',
        setBy: 'alice',
        setAt: '2026-12-08T10:00:00.000Z',
      },
      last,
    });
    const text = JSON.stringify(reply.body);
    expect(text).not.toContain('very-secret-token-value');
    expect(text).not.toContain('123456');
  });

  it('reads a damaged file as own with a failing last post', async () => {
    const { call, dir } = setUp();
    mkdirSync(dirname(chatWebhookPath(dir)), { recursive: true });
    writeFileSync(chatWebhookPath(dir), '{"version":1,"mode":"own"');
    const view = viewOf(await call('GET', CHAT_WEBHOOK_API, ADMIN));
    expect(view.mode).toBe('own');
    expect(view.own).toBeUndefined();
    expect(view.last).toMatchObject({ ok: false, text: DAMAGED_WEBHOOK_TEXT });
  });

  it('does not date a damaged file from an unrelated earlier failure', async () => {
    const { call, dir } = setUp();
    mkdirSync(dirname(chatWebhookPath(dir)), { recursive: true });
    writeFileSync(chatWebhookPath(dir), '{"version":1,"mode":"own"');
    const older = {
      at: '2026-12-01T09:00:00.000Z',
      ok: false,
      text: 'The chat service answered 500 (Internal Server Error).',
      failingSince: '2026-12-01T08:00:00.000Z',
    };
    writeFileSync(
      chatStatePath(dir),
      JSON.stringify({ version: 1, since: '2026-12-01T00:00:00Z', posted: [], last: older }),
    );
    const view = viewOf(await call('GET', CHAT_WEBHOOK_API, ADMIN));
    expect(view.last?.text).toBe(DAMAGED_WEBHOOK_TEXT);
    expect(view.last?.failingSince).toBe(view.last?.at);
    expect(view.last?.failingSince).not.toBe(older.failingSince);
  });

  it('keeps the time the notifier first saw the damaged file', async () => {
    const { call, dir } = setUp();
    mkdirSync(dirname(chatWebhookPath(dir)), { recursive: true });
    writeFileSync(chatWebhookPath(dir), '{"version":1,"mode":"own"');
    const recorded = {
      at: '2026-12-08T09:30:00.000Z',
      ok: false,
      text: DAMAGED_WEBHOOK_TEXT,
      failingSince: '2026-12-08T09:00:00.000Z',
    };
    writeFileSync(
      chatStatePath(dir),
      JSON.stringify({ version: 1, since: '2026-12-01T00:00:00Z', posted: [], last: recorded }),
    );
    const view = viewOf(await call('GET', CHAT_WEBHOOK_API, ADMIN));
    expect(view.last).toEqual(recorded);
  });
});

describe('PUT and DELETE the chat setting', () => {
  it('refuses people who are not wiki admins', async () => {
    const { call, webhooks } = setUp();
    for (const [method, path, body] of [
      ['PUT', CHAT_WEBHOOK_API, { mode: 'off' }],
      ['DELETE', CHAT_WEBHOOK_API, {}],
      ['POST', CHAT_WEBHOOK_TEST_API, {}],
    ] as const) {
      const reply = await call(method, path, MEMBER, body);
      expect(reply.status).toBe(403);
    }
    expect(webhooks.store.read()).toEqual({ kind: 'none' });
  });

  it('saves an own address and answers with the new GET body', async () => {
    const { call, webhooks, logs } = setUp();
    const reply = await call('PUT', CHAT_WEBHOOK_API, ADMIN, {
      mode: 'own',
      url: OWN,
      format: 'generic',
    });
    expect(reply.status).toBe(200);
    expect(viewOf(reply)).toMatchObject({
      mode: 'own',
      canEdit: true,
      own: { host: 'discord.com', format: 'generic', setBy: 'alice' },
    });
    expect(JSON.stringify(reply.body)).not.toContain('very-secret-token-value');
    expect(webhooks.store.url()).toBe(OWN);
    expect(logs).toEqual([{ by: 'alice', mode: 'own', host: 'discord.com' }]);
    expect(JSON.stringify(logs)).not.toContain('very-secret-token-value');
  });

  it('switches to off and server, and DELETE goes back to the server channel', async () => {
    const { call, webhooks, logs } = setUp();
    await call('PUT', CHAT_WEBHOOK_API, ADMIN, { mode: 'own', url: OWN });
    expect(viewOf(await call('PUT', CHAT_WEBHOOK_API, ADMIN, { mode: 'off' })).mode).toBe('off');
    expect(viewOf(await call('PUT', CHAT_WEBHOOK_API, ADMIN, { mode: 'server' })).mode).toBe(
      'server',
    );
    await call('PUT', CHAT_WEBHOOK_API, ADMIN, { mode: 'own', url: OWN });
    const removed = await call('DELETE', CHAT_WEBHOOK_API, ADMIN);
    expect(removed.status).toBe(200);
    expect(viewOf(removed)).toEqual({ mode: 'server', canEdit: true, server: { set: false } });
    expect(webhooks.store.read()).toEqual({ kind: 'none' });
    expect(logs.at(-1)).toEqual({ by: 'alice', mode: 'server' });
  });

  it.each([
    [{ mode: 'own', url: 'not a url' }, 'invalid-url'],
    [{ mode: 'own' }, 'invalid-url'],
    [{ mode: 'own', url: 'https://nowhere.example/hook' }, 'invalid-url'],
    [{ mode: 'own', url: 'http://discord.com/api/webhooks/1/x' }, 'not-https'],
    [{ mode: 'own', url: 'https://10.0.0.5/hook' }, 'private-address'],
    [{ mode: 'own', url: 'https://chat.internal.example/hooks/x' }, 'private-address'],
    [{ mode: 'own', url: OWN, format: 'irc' }, 'bad-format'],
  ])('refuses %j with %s', async (body, error) => {
    const { call, webhooks } = setUp();
    const reply = await call('PUT', CHAT_WEBHOOK_API, ADMIN, body);
    expect(reply.status).toBe(400);
    expect(reply.body).toMatchObject({ error });
    expect(webhooks.store.read()).toEqual({ kind: 'none' });
  });

  it('allows a private host listed in GITQUIRE_CHAT_WEBHOOK_HOSTS', async () => {
    const { call } = setUp({ env: { GITQUIRE_CHAT_WEBHOOK_HOSTS: 'chat.internal.example' } });
    const reply = await call('PUT', CHAT_WEBHOOK_API, ADMIN, {
      mode: 'own',
      url: 'https://chat.internal.example/hooks/abc',
    });
    expect(reply.status).toBe(200);
  });

  it('refuses an unknown mode', async () => {
    const { call } = setUp();
    const reply = await call('PUT', CHAT_WEBHOOK_API, ADMIN, { mode: 'everywhere' });
    expect(reply.status).toBe(400);
    expect(reply.body).toMatchObject({ error: 'invalid-mode' });
  });

  it('answers 503 locked when the sealing key is not ready', async () => {
    const { call, webhooks } = setUp({ key: undefined });
    const reply = await call('PUT', CHAT_WEBHOOK_API, ADMIN, { mode: 'own', url: OWN });
    expect(reply.status).toBe(503);
    expect(reply.body).toMatchObject({ error: 'locked' });
    expect(webhooks.store.read()).toEqual({ kind: 'none' });
  });
});

describe('POST a test message', () => {
  it('posts to an unsaved address after checking it, without saving it', async () => {
    const { call, posts, webhooks } = setUp();
    const reply = await call('POST', CHAT_WEBHOOK_TEST_API, ADMIN, { url: OWN });
    expect(reply).toEqual({ status: 200, body: { ok: true, text: CHAT_DELIVERED_TEXT } });
    expect(posts).toEqual([
      {
        url: OWN,
        payload: {
          content: 'Test message from GitQuire for github/acme/handbook',
          allowed_mentions: { parse: [] },
        },
      },
    ]);
    expect(webhooks.store.read()).toEqual({ kind: 'none' });
  });

  it('uses the format given for an unsaved address', async () => {
    const { call, posts } = setUp();
    await call('POST', CHAT_WEBHOOK_TEST_API, ADMIN, { url: OWN, format: 'slack' });
    expect(posts[0]?.payload).toEqual({
      text: 'Test message from GitQuire for github/acme/handbook',
    });
  });

  it('checks an unsaved address like a save', async () => {
    const { call, posts } = setUp();
    const reply = await call('POST', CHAT_WEBHOOK_TEST_API, ADMIN, {
      url: 'https://10.0.0.5/hook',
    });
    expect(reply.status).toBe(400);
    expect(reply.body).toMatchObject({ error: 'private-address' });
    const bad = await call('POST', CHAT_WEBHOOK_TEST_API, ADMIN, { url: OWN, format: 'x' });
    expect(bad.body).toMatchObject({ error: 'bad-format' });
    expect(posts).toEqual([]);
  });

  it('posts to the saved own address', async () => {
    const { call, posts } = setUp({ env: { GITQUIRE_CHAT_WEBHOOK_URL: SERVER } });
    await call('PUT', CHAT_WEBHOOK_API, ADMIN, { mode: 'own', url: OTHER });
    const reply = await call('POST', CHAT_WEBHOOK_TEST_API, ADMIN, {});
    expect(reply.body).toEqual({ ok: true, text: CHAT_DELIVERED_TEXT });
    expect(posts.map((post) => post.url)).toEqual([OTHER]);
  });

  it("posts to the server's channel when the wiki uses it", async () => {
    const { call, posts } = setUp({ env: { GITQUIRE_CHAT_WEBHOOK_URL: SERVER } });
    const reply = await call('POST', CHAT_WEBHOOK_TEST_API, ADMIN, {});
    expect(reply.body).toEqual({ ok: true, text: CHAT_DELIVERED_TEXT });
    expect(posts.map((post) => post.url)).toEqual([SERVER]);
  });

  it('says so when the wiki posts nowhere', async () => {
    const { call, posts } = setUp({ env: { GITQUIRE_CHAT_WEBHOOK_URL: SERVER } });
    await call('PUT', CHAT_WEBHOOK_API, ADMIN, { mode: 'off' });
    const reply = await call('POST', CHAT_WEBHOOK_TEST_API, ADMIN, {});
    expect(reply.body).toMatchObject({ ok: false });
    expect(posts).toEqual([]);
  });

  it('reports a failed post by status and a fixed reason, never the address or the answer', async () => {
    const echoes = (url: string) =>
      `${url} ${new URL(url).pathname}${new URL(url).search} %2Fvery-secret-token-value`;
    const { call } = setUp({
      post: async (url) => {
        throw new ChatPostError(`The chat webhook answered 404: ${echoes(url)}.`, 404);
      },
    });
    const reply = await call('POST', CHAT_WEBHOOK_TEST_API, ADMIN, { url: OWN });
    expect(reply).toEqual({
      status: 200,
      body: {
        ok: false,
        text: 'The chat webhook answered 404: the chat service does not know this address.',
      },
    });
  });

  it('keeps only a known error code of a failed connection', async () => {
    const thrown: unknown[] = [
      new ChatPostError(`connect ECONNREFUSED for ${OWN} (ECONNREFUSED)`),
      new ChatPostError(`The operation was aborted ${OWN} (ABORT_ERR)`),
      new ChatPostError(`getaddrinfo failed for ${OWN}`),
      new Error(`(${OWN})`),
      'not an error',
    ];
    const texts: string[] = [];
    for (const err of thrown) {
      const { call } = setUp({
        post: async () => {
          throw err;
        },
      });
      const reply = await call('POST', CHAT_WEBHOOK_TEST_API, ADMIN, { url: OWN });
      texts.push((reply.body as { text: string }).text);
    }
    expect(texts).toEqual([
      'The chat webhook could not be reached (ECONNREFUSED).',
      'The chat webhook did not answer in time (ABORT_ERR).',
      'The test message could not be posted.',
      'The test message could not be posted.',
      'The test message could not be posted.',
    ]);
  });

  it.each([
    [302, 'The chat webhook answered 302: a redirect, which GitQuire does not follow.'],
    [403, 'The chat webhook answered 403: the chat service refused the message.'],
    [429, 'The chat webhook answered 429: the chat service gets too many messages right now.'],
    [400, 'The chat webhook answered 400: the chat service did not accept the message.'],
    [502, 'The chat webhook answered 502: the chat service had a problem.'],
  ])('names a %i answer without its body', async (status, text) => {
    const { call } = setUp({
      post: async (url) => {
        throw new ChatPostError(`answered ${status}: invalid_token ${url}`, status);
      },
    });
    const reply = await call('POST', CHAT_WEBHOOK_TEST_API, ADMIN, { url: OWN });
    expect(reply.body).toEqual({ ok: false, text });
  });

  it('allows 5 tests a minute per wiki', async () => {
    const { call, tick, posts } = setUp();
    for (let i = 0; i < 5; i += 1) {
      expect((await call('POST', CHAT_WEBHOOK_TEST_API, ADMIN, { url: OWN })).status).toBe(200);
    }
    const limited = await call('POST', CHAT_WEBHOOK_TEST_API, ADMIN, { url: OWN });
    expect(limited.status).toBe(429);
    expect(limited.body).toMatchObject({ error: 'rate-limited' });
    expect(posts).toHaveLength(5);
    tick(60_000);
    expect((await call('POST', CHAT_WEBHOOK_TEST_API, ADMIN, { url: OWN })).status).toBe(200);
  });
});
