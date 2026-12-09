import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CHAT_DELIVERED_TEXT,
  ChatPostError,
  type ChatTargetAnswer,
  chatMessage,
  chatPayload,
  chatTargetId,
  createChatNotifier,
  guessChatFormat,
  postToChat,
  readChatDelivery,
  resolveChatConfig,
} from './chat-notifier.ts';
import type { Mention } from './mentions.ts';

function mention(id: string, at: string, body = 'Can you check <this> & that, @alice?'): Mention {
  return {
    id,
    path: 'notes/Quarterly report.md',
    docName: 'notes/Quarterly report',
    threadId: id.split(':')[0] as string,
    commentId: id.split(':')[1] as string,
    author: { id: 'github-2', login: 'bob', name: 'Bob' },
    at,
    body,
    quote: 'the numbers',
    resolved: false,
    logins: ['alice'],
  };
}

const silentLog = { warn: () => {}, info: () => {} };
const external = 'https://wiki.example.com';

describe('chat settings', () => {
  it('is off without a URL and refuses plain http to other hosts', () => {
    expect(resolveChatConfig({})).toEqual({ kind: 'off' });
    expect(resolveChatConfig({ GITQUIRE_CHAT_WEBHOOK_URL: 'not a url' }).kind).toBe('invalid');
    const plain = resolveChatConfig({ GITQUIRE_CHAT_WEBHOOK_URL: 'http://chat.example.com/x' });
    expect(plain.kind).toBe('invalid');
    const local = resolveChatConfig({ GITQUIRE_CHAT_WEBHOOK_URL: 'http://localhost:9000/x' });
    expect(local.kind).toBe('on');
    const bad = resolveChatConfig({
      GITQUIRE_CHAT_WEBHOOK_URL: 'https://chat.example.com/x',
      GITQUIRE_CHAT_FORMAT: 'irc',
    });
    expect(bad.kind).toBe('invalid');
  });

  it('picks the format from the address unless it is set', () => {
    expect(guessChatFormat(new URL('https://hooks.slack.com/services/T/B/x'))).toBe('slack');
    expect(guessChatFormat(new URL('https://discord.com/api/webhooks/1/x'))).toBe('discord');
    expect(guessChatFormat(new URL('https://acme.webhook.office.com/webhookb2/x'))).toBe('teams');
    expect(guessChatFormat(new URL('https://prod-1.westeurope.logic.azure.com/x'))).toBe('teams');
    expect(guessChatFormat(new URL('https://chat.acme.com/hooks/abc'))).toBe('slack');
    expect(guessChatFormat(new URL('https://matrix.acme.com/webhook/abc'))).toBe('generic');
    const forced = resolveChatConfig({
      GITQUIRE_CHAT_WEBHOOK_URL: 'https://chat.acme.com/hooks/abc',
      GITQUIRE_CHAT_FORMAT: 'Generic',
      GITQUIRE_EXTERNAL_URL: `${external}/`,
    });
    expect(forced).toEqual({
      kind: 'on',
      config: { url: 'https://chat.acme.com/hooks/abc', format: 'generic', externalUrl: external },
    });
  });
});

describe('chat messages', () => {
  const message = chatMessage({ externalUrl: external }, mention('t1:c1', '2026-11-12T09:00:00Z'));

  it('names the author, the mentioned people, the page and links to it', () => {
    expect(message).toEqual({
      who: 'Bob',
      page: 'Quarterly report',
      docName: 'notes/Quarterly report',
      link: 'https://wiki.example.com/#/notes/Quarterly%20report',
      mentioned: ['@alice'],
      quote: 'the numbers',
      comment: 'Can you check <this> & that, @alice?',
    });
  });

  it('formats for Slack with escaping and a link', () => {
    const link = '<https://wiki.example.com/#/notes/Quarterly%20report|Quarterly report>';
    const quote = '> Can you check &lt;this&gt; &amp; that, @alice?';
    const text = `Bob mentioned @alice in ${link}\n${quote}`;
    expect(chatPayload('slack', message)).toEqual({ text });
  });

  it('formats for Discord without pinging anyone', () => {
    const payload = chatPayload('discord', message) as {
      content: string;
      allowed_mentions: unknown;
    };
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    expect(payload.content).toContain('Bob mentioned @alice in Quarterly report (https://');
  });

  it('formats for Teams as a card with a button', () => {
    const payload = chatPayload('teams', message) as {
      attachments: { content: { body: { text: string }[]; actions: { url: string }[] } }[];
    };
    const card = payload.attachments[0]?.content;
    expect(card?.body[0]?.text).toBe('Bob mentioned @alice in Quarterly report');
    expect(card?.actions[0]?.url).toBe(message.link);
    const noLink = chatPayload('teams', { ...message, link: undefined }) as typeof payload;
    expect(noLink.attachments[0]?.content.actions).toEqual([]);
  });

  it('sends plain JSON to other services', () => {
    expect(chatPayload('generic', message)).toMatchObject({
      event: 'mention',
      author: 'Bob',
      mentioned: ['@alice'],
      url: message.link,
    });
  });
});

describe('chat messages behind the front door', () => {
  it('name the wiki in every format, and only behind the front door', () => {
    const inWiki = chatMessage(
      { externalUrl: external, wiki: 'team/handbook' },
      mention('t1:c1', '2026-11-12T09:00:00Z'),
    );
    expect((chatPayload('slack', inWiki) as { text: string }).text).toContain(
      '|Quarterly report (team/handbook)>',
    );
    expect((chatPayload('discord', inWiki) as { content: string }).content).toContain(
      'in Quarterly report (team/handbook) (https://',
    );
    expect(chatPayload('generic', inWiki)).toMatchObject({
      page: 'Quarterly report',
      wiki: 'team/handbook',
    });
    const env = {
      GITQUIRE_CHAT_WEBHOOK_URL: 'https://chat.acme.com/hooks/abc',
      GITQUIRE_REPO: 'team/handbook',
    };
    const on = resolveChatConfig(env);
    expect(on.kind === 'on' && on.config.wiki).toBe('team/handbook');
  });
});

describe('chat notifier', () => {
  function setup(mentions: Mention[], savedState?: string) {
    const dir = mkdtempSync(join(tmpdir(), 'gq-chat-'));
    if (savedState !== undefined) writeFileSync(join(dir, 'chat.json'), savedState);
    const posts: unknown[] = [];
    const state = { mentions, fail: undefined as ChatPostError | undefined, clock: 0 };
    const notifier = createChatNotifier({
      index: { all: () => state.mentions },
      config: () => ({
        kind: 'post',
        config: {
          url: 'https://chat.example.com/hooks/x',
          format: 'generic',
          externalUrl: external,
        },
      }),
      stateFile: join(dir, 'chat.json'),
      post: async (_url, payload) => {
        if (state.fail !== undefined) throw state.fail;
        posts.push(payload);
      },
      log: silentLog,
      now: () => state.clock,
    });
    return { dir, posts, state, notifier };
  }

  it('starts with the mentions that exist and then posts each new one once', async () => {
    const { dir, posts, state, notifier } = setup([mention('t1:c1', '2026-11-12T09:00:00Z')]);
    try {
      expect(await notifier.round()).toBe(0);
      expect(posts).toEqual([]);
      state.mentions = [
        ...state.mentions,
        mention('t2:c2', '2026-11-12T10:00:00Z', 'second'),
        mention('t3:c3', '2026-11-12T09:30:00Z', 'third'),
      ];
      expect(await notifier.round()).toBe(2);
      expect(posts.map((post) => (post as { comment: string }).comment)).toEqual([
        'third',
        'second',
      ]);
      expect(await notifier.round()).toBe(0);
      const saved = JSON.parse(readFileSync(join(dir, 'chat.json'), 'utf8'));
      expect(saved.posted.sort()).toEqual(['t1:c1', 't2:c2', 't3:c3']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('waits after a failure and drops a mention the webhook refuses for good', async () => {
    const { dir, posts, state, notifier } = setup([]);
    try {
      await notifier.round();
      state.mentions = [mention('t1:c1', '2026-11-12T09:00:00Z')];
      state.fail = new ChatPostError('down', 503);
      expect(await notifier.round()).toBe(0);
      state.fail = undefined;
      expect(await notifier.round()).toBe(0);
      state.clock += 3 * 60_000;
      expect(await notifier.round()).toBe(1);
      state.mentions = [...state.mentions, mention('t2:c2', '2026-11-12T10:00:00Z')];
      state.fail = new ChatPostError('bad payload', 400);
      expect(await notifier.round()).toBe(0);
      state.fail = undefined;
      expect(await notifier.round()).toBe(0);
      expect(posts).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps retrying while the webhook is missing', async () => {
    const { dir, posts, state, notifier } = setup([]);
    try {
      await notifier.round();
      state.mentions = [mention('t1:c1', '2026-11-12T09:00:00Z')];
      state.fail = new ChatPostError('gone', 404);
      expect(await notifier.round()).toBe(0);
      state.fail = undefined;
      state.clock += 3 * 60_000;
      expect(await notifier.round()).toBe(1);
      expect(posts).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('starts again from now when the state file is damaged', async () => {
    const { dir, posts, notifier } = setup(
      [mention('t1:c1', '2026-11-12T09:00:00Z')],
      '{"posted": [',
    );
    try {
      expect(await notifier.round()).toBe(0);
      expect(await notifier.round()).toBe(0);
      expect(posts).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('forgets removed mentions without posting older ones again', async () => {
    const many = Array.from({ length: 6000 }, (_, n) => mention(`t${n}:c`, '2026-11-01T09:00:00Z'));
    const { dir, posts, state, notifier } = setup(many);
    try {
      state.clock = Date.parse('2026-11-12T00:00:00Z');
      expect(await notifier.round()).toBe(0);
      state.mentions = many.slice(1000);
      expect(await notifier.round()).toBe(0);
      state.mentions = many;
      expect(await notifier.round()).toBe(0);
      state.mentions = [...many, mention('new:c', '2026-11-12T09:00:00Z')];
      expect(await notifier.round()).toBe(1);
      expect(posts).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('chat notifier with a changing target', () => {
  const first = 'https://chat.example.com/hooks/first';
  const second = 'https://chat.example.com/hooks/second';

  function setup(savedState?: string) {
    const dir = mkdtempSync(join(tmpdir(), 'gq-chat-target-'));
    const stateFile = join(dir, 'chat.json');
    if (savedState !== undefined) writeFileSync(stateFile, savedState);
    const posts: { url: string; payload: unknown }[] = [];
    const state = {
      mentions: [] as Mention[],
      answer: { kind: 'none' } as ChatTargetAnswer,
      fail: undefined as ChatPostError | undefined,
      clock: Date.parse('2026-12-08T10:00:00Z'),
      indexReads: 0,
    };
    const notifier = createChatNotifier({
      index: {
        all: () => {
          state.indexReads += 1;
          return state.mentions;
        },
      },
      config: () => state.answer,
      stateFile,
      post: async (url, payload) => {
        if (state.fail !== undefined) throw state.fail;
        posts.push({ url, payload });
      },
      log: silentLog,
      now: () => state.clock,
    });
    const to = (url: string, format: 'generic' | 'slack' = 'generic'): ChatTargetAnswer => ({
      kind: 'post',
      config: { url, format, externalUrl: external },
    });
    const saved = () => JSON.parse(readFileSync(stateFile, 'utf8'));
    return { dir, stateFile, posts, state, notifier, to, saved };
  }

  it('starts from now when a wiki moves to another channel, without replaying old mentions', async () => {
    const { dir, posts, state, notifier, to, saved } = setup();
    try {
      state.answer = to(first);
      await notifier.round();
      state.mentions = [mention('t1:c1', '2026-12-08T10:01:00Z')];
      expect(await notifier.round()).toBe(1);
      state.answer = { kind: 'wait' };
      state.mentions = [...state.mentions, mention('t2:c2', '2026-12-08T10:02:00Z')];
      expect(await notifier.round()).toBe(0);
      state.answer = to(second);
      state.clock += 60_000;
      expect(await notifier.round()).toBe(0);
      expect(saved()).toMatchObject({
        target: chatTargetId(second),
        since: '2026-12-08T10:01:00.000Z',
      });
      expect(saved().last).toBeUndefined();
      state.mentions = [...state.mentions, mention('t3:c3', '2026-12-08T10:03:00Z', 'third')];
      expect(await notifier.round()).toBe(1);
      expect(posts.map((post) => post.url)).toEqual([first, second]);
      expect(posts[1]?.payload).toMatchObject({ comment: 'third' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps going when only the format changes', async () => {
    const { dir, posts, state, notifier, to } = setup();
    try {
      state.answer = to(first);
      await notifier.round();
      state.answer = to(first, 'slack');
      state.mentions = [mention('t1:c1', '2026-12-08T10:01:00Z')];
      expect(await notifier.round()).toBe(1);
      expect(posts[0]?.payload).toHaveProperty('text');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not replay what was said while chat was off', async () => {
    const { dir, posts, state, notifier, to, saved } = setup();
    try {
      state.answer = to(first);
      await notifier.round();
      state.answer = { kind: 'none' };
      state.mentions = [mention('t1:c1', '2026-12-08T10:01:00Z')];
      expect(await notifier.round()).toBe(0);
      expect(saved().target).toBeNull();
      state.answer = to(first);
      expect(await notifier.round()).toBe(0);
      state.mentions = [...state.mentions, mention('t2:c2', '2026-12-08T10:02:00Z')];
      expect(await notifier.round()).toBe(1);
      expect(posts).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not read the mention index while chat stays off', async () => {
    const { dir, state, notifier, saved } = setup();
    try {
      state.mentions = [mention('t1:c1', '2026-12-08T09:00:00Z')];
      expect(await notifier.round()).toBe(0);
      expect(saved()).toMatchObject({ target: null, posted: [] });
      await notifier.round();
      await notifier.round();
      expect(state.indexReads).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('takes over the state of a version that did not record the target', async () => {
    const { dir, posts, state, notifier, to, saved } = setup(
      JSON.stringify({ version: 1, since: '2026-12-01T00:00:00Z', posted: [] }),
    );
    try {
      state.answer = to(first);
      state.mentions = [mention('t1:c1', '2026-12-08T09:00:00Z')];
      expect(await notifier.round()).toBe(1);
      expect(saved().target).toBe(chatTargetId(first));
      expect(posts).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the last result, and since when it has been failing', async () => {
    const { dir, stateFile, state, notifier, to } = setup();
    try {
      expect(readChatDelivery(stateFile)).toBeUndefined();
      state.answer = to(first);
      await notifier.round();
      state.mentions = [mention('t1:c1', '2026-12-08T10:01:00Z')];
      await notifier.round();
      expect(readChatDelivery(stateFile)).toEqual({
        at: '2026-12-08T10:00:00.000Z',
        ok: true,
        text: CHAT_DELIVERED_TEXT,
      });
      state.mentions = [...state.mentions, mention('t2:c2', '2026-12-08T10:02:00Z')];
      state.fail = new ChatPostError(
        'The chat webhook answered 404: no hook at /services/T1/B2/s3cr3t.',
        404,
      );
      state.clock += 60_000;
      await notifier.round();
      state.clock += 10 * 60_000;
      await notifier.round();
      expect(readChatDelivery(stateFile)).toEqual({
        at: '2026-12-08T10:11:00.000Z',
        ok: false,
        text: 'The chat webhook answered 404: the chat service does not know this address.',
        failingSince: '2026-12-08T10:01:00.000Z',
      });
      state.fail = undefined;
      state.clock += 10 * 60_000;
      expect(await notifier.round()).toBe(1);
      expect(readChatDelivery(stateFile)).toEqual({
        at: '2026-12-08T10:21:00.000Z',
        ok: true,
        text: CHAT_DELIVERED_TEXT,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps no part of a failure message that could carry the address', async () => {
    const { dir, stateFile, state, notifier, to } = setup();
    try {
      state.answer = to(first);
      await notifier.round();
      state.mentions = [mention('t1:c1', '2026-12-08T10:01:00Z')];
      state.fail = new Error('connect to https://hooks.example.org/s3cr3t failed (ECONNREFUSED)');
      await notifier.round();
      expect(readChatDelivery(stateFile)?.text).toBe(
        'The chat webhook could not be reached (ECONNREFUSED).',
      );
      state.clock += 2 * 60 * 60_000;
      state.fail = new Error('https://hooks.example.org/s3cr3t said no');
      await notifier.round();
      expect(readChatDelivery(stateFile)?.text).toBe('A mention could not be posted.');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records why it waits, once, without moving on', async () => {
    const { dir, stateFile, state, notifier, to, saved } = setup();
    try {
      state.answer = to(first);
      await notifier.round();
      state.answer = { kind: 'wait', problem: 'cannot open the address' };
      expect(await notifier.round()).toBe(0);
      const before = readFileSync(stateFile, 'utf8');
      state.clock += 60_000;
      await notifier.round();
      expect(readFileSync(stateFile, 'utf8')).toBe(before);
      expect(saved()).toMatchObject({
        target: chatTargetId(first),
        last: {
          ok: false,
          text: 'cannot open the address',
          failingSince: '2026-12-08T10:00:00.000Z',
        },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses the target's own poster", async () => {
    const { dir, state, notifier, to } = setup();
    try {
      const own: string[] = [];
      state.answer = to(first);
      await notifier.round();
      state.answer = {
        ...(to(first) as Extract<ChatTargetAnswer, { kind: 'post' }>),
        post: async (url) => {
          own.push(url);
        },
      };
      state.mentions = [mention('t1:c1', '2026-12-08T10:01:00Z')];
      expect(await notifier.round()).toBe(1);
      expect(own).toEqual([first]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
});

describe('posting', () => {
  it('posts JSON and reports an error answer', async () => {
    const received: string[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        received.push(`${req.headers['content-type']} ${body}`);
        res.statusCode = req.url === '/fail' ? 410 : 200;
        res.end('ok');
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('expected a port');
    await postToChat(`http://127.0.0.1:${address.port}/ok`, { text: 'hi' });
    expect(received).toEqual(['application/json {"text":"hi"}']);
    const failure = await postToChat(`http://127.0.0.1:${address.port}/fail`, {}).catch(
      (err) => err,
    );
    expect(failure).toBeInstanceOf(ChatPostError);
    expect(failure.status).toBe(410);
  });
});
