import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatPost } from './chat-notifier.ts';
import {
  type ChatWebhookKey,
  createChatTargetProvider,
  createChatWebhookKey,
  createChatWebhooks,
  DAMAGED_WEBHOOK_TEXT,
  KEY_UNAVAILABLE_TEXT,
  serverChatInfo,
  UNREADABLE_WEBHOOK_TEXT,
} from './chat-webhook-config.ts';
import { chatWebhookPath, createChatWebhookStore } from './chat-webhook-store.ts';

const SECRET = 'k'.repeat(64);
const OWN = 'https://discord.com/api/webhooks/1/own-token';
const SERVER = 'https://hooks.slack.com/services/T/B/server';
const at = new Date('2026-12-08T10:00:00Z');
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gq-webhook-config-'));
  dirs.push(dir);
  return dir;
}

function fixedKey(value: string | undefined, problem?: string): ChatWebhookKey {
  return {
    current: () => value,
    problem: () => problem,
    ready: async () => value,
  };
}

const ownPost: ChatPost = async () => {};
const serverPost: ChatPost = async () => {};

function setup(env: Record<string, string>, key: ChatWebhookKey = fixedKey(SECRET)) {
  const file = chatWebhookPath(project());
  const store = createChatWebhookStore(file, () => key.current());
  const target = createChatTargetProvider({
    env: { GITQUIRE_EXTERNAL_URL: 'https://wiki.example.com', GITQUIRE_WIKI_NAME: 'Team', ...env },
    store,
    key,
    ownPost,
    serverPost,
  });
  return { file, store, target };
}

describe('which chat a wiki posts to', () => {
  it('posts to the server channel when the wiki has not chosen', () => {
    const { target } = setup({ GITQUIRE_CHAT_WEBHOOK_URL: SERVER });
    const answer = target();
    expect(answer).toMatchObject({
      kind: 'post',
      config: { url: SERVER, format: 'slack', externalUrl: 'https://wiki.example.com' },
    });
    expect(answer.kind === 'post' && answer.post).toBe(serverPost);
  });

  it('posts nothing when neither the wiki nor the server has a channel', () => {
    expect(setup({}).target()).toEqual({ kind: 'none' });
    expect(setup({ GITQUIRE_CHAT_WEBHOOK_URL: 'http://chat.example.com/x' }).target()).toEqual({
      kind: 'none',
    });
  });

  it("posts to the wiki's own channel, through the guarded poster, before the server's", () => {
    const { store, target } = setup({ GITQUIRE_CHAT_WEBHOOK_URL: SERVER });
    store.setOwn(OWN, undefined, 'alice', at);
    const answer = target();
    expect(answer).toMatchObject({
      kind: 'post',
      config: { url: OWN, format: 'discord', externalUrl: 'https://wiki.example.com' },
    });
    expect(answer.kind === 'post' && answer.post).toBe(ownPost);
  });

  it('posts nothing when the wiki chose off, even with a server channel', () => {
    const { store, target } = setup({ GITQUIRE_CHAT_WEBHOOK_URL: SERVER });
    store.setMode('off', 'alice', at);
    expect(target()).toEqual({ kind: 'none' });
    store.setMode('server', 'alice', at);
    expect(target()).toMatchObject({ kind: 'post', config: { url: SERVER } });
    store.remove();
    expect(target()).toMatchObject({ kind: 'post', config: { url: SERVER } });
  });

  it('waits, saying why, when the setting is damaged or the address cannot be opened', () => {
    const { file, store, target } = setup({ GITQUIRE_CHAT_WEBHOOK_URL: SERVER });
    store.setMode('off', 'alice', at);
    writeFileSync(file, '{"version":1');
    expect(target()).toEqual({ kind: 'wait', problem: DAMAGED_WEBHOOK_TEXT });
    store.setOwn(OWN, undefined, 'alice', at);
    const rotated = createChatTargetProvider({
      env: {},
      store: createChatWebhookStore(file, () => 'r'.repeat(64)),
      key: fixedKey('r'.repeat(64)),
      ownPost,
    });
    expect(rotated()).toEqual({ kind: 'wait', problem: UNREADABLE_WEBHOOK_TEXT });
  });

  it('waits quietly for the key, and says so when the key cannot be had', () => {
    const { file, store } = setup({});
    store.setOwn(OWN, undefined, 'alice', at);
    const loading = createChatTargetProvider({
      env: { GITQUIRE_CHAT_WEBHOOK_URL: SERVER },
      store: createChatWebhookStore(file, () => undefined),
      key: fixedKey(undefined),
      ownPost,
    });
    expect(loading()).toEqual({ kind: 'wait' });
    const failing = createChatTargetProvider({
      env: { GITQUIRE_CHAT_WEBHOOK_URL: SERVER },
      store: createChatWebhookStore(file, () => undefined),
      key: fixedKey(undefined, 'no key'),
      ownPost,
    });
    expect(failing()).toEqual({ kind: 'wait', problem: 'no key' });
  });

  it("describes the server's channel without its address", () => {
    const { server } = createChatWebhooks({
      env: { GITQUIRE_CHAT_WEBHOOK_URL: SERVER },
      projectDir: project(),
      key: fixedKey(SECRET),
    });
    expect(serverChatInfo(server)).toEqual({ set: true, host: 'hooks.slack.com', format: 'slack' });
    expect(serverChatInfo({ kind: 'off' })).toEqual({ set: false });
    expect(serverChatInfo({ kind: 'invalid', reason: 'x' })).toEqual({ set: false });
  });

  it('builds the store, guard and provider from the environment', async () => {
    const dir = project();
    const webhooks = createChatWebhooks({
      env: { GITQUIRE_CHAT_WEBHOOK_HOSTS: 'chat.lan' },
      projectDir: dir,
      key: fixedKey(SECRET),
      resolve: async (host) => [
        { address: host === 'chat.lan' ? '10.0.0.2' : '127.0.0.1', family: 4 },
      ],
    });
    expect([...webhooks.hosts]).toEqual(['chat.lan']);
    expect(await webhooks.check('https://chat.lan/hooks/x')).toEqual({
      ok: true,
      url: 'https://chat.lan/hooks/x',
    });
    expect(await webhooks.check('https://other.example/hooks/x')).toEqual({
      ok: false,
      error: 'private-address',
    });
    webhooks.store.setOwn('https://chat.lan/hooks/x', undefined, 'alice', at);
    expect(webhooks.target()).toMatchObject({
      kind: 'post',
      config: { url: 'https://chat.lan/hooks/x', format: 'slack' },
      post: webhooks.ownPost,
    });
    expect(createChatWebhookStore(chatWebhookPath(dir), () => SECRET).url()).toBe(
      'https://chat.lan/hooks/x',
    );
  });
});

describe('the key that seals the address', () => {
  it('is fetched once and kept', async () => {
    let calls = 0;
    const key = createChatWebhookKey(async () => {
      calls += 1;
      return SECRET;
    });
    expect(key.current()).toBeUndefined();
    const [a, b] = await Promise.all([key.ready(), key.ready()]);
    expect([a, b]).toEqual([SECRET, SECRET]);
    expect(await key.ready()).toBe(SECRET);
    expect(key.current()).toBe(SECRET);
    expect(key.problem()).toBeUndefined();
    expect(calls).toBe(1);
  });

  it('asks again a minute after a failure and reports it meanwhile', async () => {
    let clock = 0;
    let answer: () => Promise<string> = async () => {
      throw new Error('connect ENOENT /tmp/door/token.sock');
    };
    const key = createChatWebhookKey(
      () => answer(),
      () => clock,
    );
    expect(await key.ready()).toBeUndefined();
    expect(key.problem()).toBe(KEY_UNAVAILABLE_TEXT);
    expect(key.problem()).not.toContain('token.sock');
    answer = async () => SECRET;
    expect(await key.ready()).toBeUndefined();
    clock += 61_000;
    expect(await key.ready()).toBe(SECRET);
    expect(key.problem()).toBeUndefined();
  });

  it('refuses a short key and has none outside the front door', async () => {
    const short = createChatWebhookKey(async () => 'short');
    expect(await short.ready()).toBeUndefined();
    expect(short.problem()).toBe(KEY_UNAVAILABLE_TEXT);
    const alone = createChatWebhookKey(undefined);
    expect(await alone.ready()).toBeUndefined();
    expect(alone.problem()).toContain('front door');
  });
});
