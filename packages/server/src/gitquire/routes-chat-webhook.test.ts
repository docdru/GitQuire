import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { chatStatePath, readChatDelivery } from './chat-notifier.ts';
import type { Mention } from './mentions.ts';
import { createGitQuireRoutes } from './routes.ts';

const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
const SECRET = 'w'.repeat(64);
const OWN = 'https://discord.com/api/webhooks/1/own-token';
const SERVER = 'https://hooks.slack.com/services/T/B/server';
const at = new Date('2026-12-08T10:00:00Z');
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function mention(id: string, text: string): Mention {
  return {
    id,
    path: 'plan.md',
    docName: 'plan',
    threadId: id,
    commentId: 'c',
    author: { id: 'github-2', login: 'bob', name: 'Bob' },
    at: '2030-01-01T10:00:00Z',
    body: `@alice ${text}`,
    quote: 'the budget',
    resolved: false,
    logins: ['alice'],
  };
}

function setUp(env: Record<string, string>, notify: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'gq-routes-webhook-'));
  dirs.push(dir);
  const mentions: Mention[] = [];
  const serverPosts: string[] = [];
  const ownPosts: string[] = [];
  const routes = createGitQuireRoutes({
    projectDir: dir,
    log: silentLog,
    notify,
    chatRoundMs: 10,
    extraMentions: () => mentions,
    env: { GITQUIRE_EXTERNAL_URL: 'https://brain.example.com/', ...env },
    chatWebhookKey: { current: () => SECRET, problem: () => undefined, ready: async () => SECRET },
    postToChat: async (url, payload) => {
      serverPosts.push(`${url} ${JSON.stringify(payload)}`);
    },
    postToOwnChat: async (url, payload) => {
      ownPosts.push(`${url} ${JSON.stringify(payload)}`);
    },
  });
  return { dir, routes, serverPosts, ownPosts, mentions };
}

describe("a wiki's own chat channel", () => {
  it('posts there without a server channel, and the timer runs anyway', async () => {
    const { dir, routes, ownPosts, serverPosts, mentions } = setUp({}, true);
    try {
      routes.chatWebhooks.store.setOwn(OWN, undefined, 'alice', at);
      await routes.chatRound();
      mentions.push(mention('7f3a', 'please look'));
      for (let tries = 0; tries < 200 && ownPosts.length === 0; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(ownPosts).toHaveLength(1);
      expect(ownPosts[0]).toContain(OWN);
      expect(ownPosts[0]).toContain('please look');
      expect(serverPosts).toEqual([]);
      expect(readChatDelivery(chatStatePath(dir))).toMatchObject({ ok: true });
    } finally {
      routes.stop();
    }
  });

  it("goes back to the server's channel from now on, and posts nothing when off", async () => {
    const { routes, ownPosts, serverPosts, mentions } = setUp(
      { GITQUIRE_CHAT_WEBHOOK_URL: SERVER },
      false,
    );
    try {
      routes.chatWebhooks.store.setOwn(OWN, undefined, 'alice', at);
      expect(await routes.chatRound()).toBe(0);
      mentions.push(mention('7f3a', 'first'));
      expect(await routes.chatRound()).toBe(1);
      routes.chatWebhooks.store.setMode('off', 'alice', at);
      mentions.push(mention('8e2b', 'while off'));
      expect(await routes.chatRound()).toBe(0);
      routes.chatWebhooks.store.remove();
      expect(await routes.chatRound()).toBe(0);
      mentions.push(mention('9d1c', 'on the server'));
      expect(await routes.chatRound()).toBe(1);
      expect(ownPosts).toHaveLength(1);
      expect(serverPosts).toHaveLength(1);
      expect(serverPosts[0]).toContain(SERVER);
      expect(serverPosts[0]).toContain('on the server');
    } finally {
      routes.stop();
    }
  });
});
