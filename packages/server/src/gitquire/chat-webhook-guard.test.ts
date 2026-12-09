import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { ResolvedAddress } from '../link-preview/guarded-fetch.ts';
import { ChatPostError } from './chat-notifier.ts';
import {
  admitChatWebhook,
  chatWebhookHostsFromEnv,
  checkChatWebhookUrl,
  createGuardedChatPost,
  parseOwnWebhookUrl,
  postPinned,
} from './chat-webhook-guard.ts';

function resolver(answers: Record<string, string[]>) {
  const asked: string[] = [];
  const resolve = async (host: string): Promise<ResolvedAddress[]> => {
    asked.push(host);
    const found = answers[host];
    if (found === undefined) throw new Error('ENOTFOUND');
    return found.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
  return { asked, resolve };
}

const none = new Set<string>();

describe('wiki chat address syntax', () => {
  it('takes https addresses only, without credentials', () => {
    expect(parseOwnWebhookUrl('https://hooks.slack.com/services/x')).toMatchObject({ ok: true });
    expect(parseOwnWebhookUrl('  https://hooks.slack.com/x  ')).toMatchObject({ ok: true });
    expect(parseOwnWebhookUrl('http://hooks.slack.com/x')).toEqual({
      ok: false,
      error: 'not-https',
    });
    expect(parseOwnWebhookUrl('ftp://example.com/x')).toEqual({ ok: false, error: 'not-https' });
    expect(parseOwnWebhookUrl('not a url')).toEqual({ ok: false, error: 'invalid-url' });
    expect(parseOwnWebhookUrl('')).toEqual({ ok: false, error: 'invalid-url' });
    expect(parseOwnWebhookUrl(42)).toEqual({ ok: false, error: 'invalid-url' });
    expect(parseOwnWebhookUrl('https://user:pw@example.com/x')).toEqual({
      ok: false,
      error: 'invalid-url',
    });
    expect(parseOwnWebhookUrl(`https://example.com/${'a'.repeat(3000)}`)).toEqual({
      ok: false,
      error: 'invalid-url',
    });
  });

  it('reads the allowed private hosts the way the front door checks them', () => {
    expect([
      ...chatWebhookHostsFromEnv({
        GITQUIRE_CHAT_WEBHOOK_HOSTS: ' Chat.Intranet.example , my_mattermost,mm.internal.',
      }),
    ]).toEqual(['chat.intranet.example', 'my_mattermost', 'mm.internal']);
    expect(chatWebhookHostsFromEnv({}).size).toBe(0);
    expect(chatWebhookHostsFromEnv({ GITQUIRE_CHAT_WEBHOOK_HOSTS: '10.0.0.5' }).size).toBe(0);
  });
});

describe('wiki chat address guard', () => {
  it.each([
    '10.1.2.3',
    '127.0.0.1',
    '169.254.169.254',
    '192.168.1.1',
    '172.16.0.1',
    '100.64.0.1',
    '0.0.0.0',
    '[::1]',
    '[fc00::1]',
    '[fd12:3456::1]',
    '[fe80::1]',
    '[::ffff:10.0.0.1]',
  ])('refuses the private address %s written in the URL', async (host) => {
    const { asked, resolve } = resolver({});
    expect(
      await admitChatWebhook(new URL(`https://${host}/hook`), { hosts: none, resolve }),
    ).toEqual({ ok: false, error: 'private-address' });
    expect(asked).toEqual([]);
  });

  it.each([
    ['10.0.0.7'],
    ['127.0.0.1'],
    ['169.254.169.254'],
    ['::1'],
    ['fc00::7'],
    ['fdab::7'],
    ['93.184.216.34', '10.0.0.7'],
  ])('refuses a name whose DNS answer points to %s', async (...addresses) => {
    const { resolve } = resolver({ 'chat.example.com': addresses });
    expect(
      await admitChatWebhook(new URL('https://chat.example.com/hook'), { hosts: none, resolve }),
    ).toEqual({ ok: false, error: 'private-address' });
  });

  it('lets a public address through and pins the first answer', async () => {
    const { resolve } = resolver({ 'hooks.slack.com': ['54.1.2.3', '2600:1f18::1'] });
    expect(
      await admitChatWebhook(new URL('https://hooks.slack.com/x'), { hosts: none, resolve }),
    ).toEqual({ ok: true, pinned: { address: '54.1.2.3', family: 4 } });
    expect(
      await admitChatWebhook(new URL('https://93.184.216.34/x'), { hosts: none, resolve }),
    ).toEqual({ ok: true, pinned: undefined });
  });

  it('lets a host the server admin listed reach a private address', async () => {
    const hosts = chatWebhookHostsFromEnv({
      GITQUIRE_CHAT_WEBHOOK_HOSTS: 'mattermost.lan,my_mattermost,mm.internal.',
    });
    const { resolve } = resolver({
      'mattermost.lan': ['10.0.0.9'],
      my_mattermost: ['172.18.0.4'],
      'mm.internal': ['10.0.0.8'],
      'other.lan': ['10.0.0.9'],
    });
    expect(
      await admitChatWebhook(new URL('https://Mattermost.LAN/hooks/x'), { hosts, resolve }),
    ).toEqual({ ok: true, pinned: { address: '10.0.0.9', family: 4 } });
    expect(
      await admitChatWebhook(new URL('https://my_mattermost/hooks/x'), { hosts, resolve }),
    ).toEqual({ ok: true, pinned: { address: '172.18.0.4', family: 4 } });
    expect(
      await admitChatWebhook(new URL('https://mm.internal/hooks/x'), { hosts, resolve }),
    ).toEqual({ ok: true, pinned: { address: '10.0.0.8', family: 4 } });
    expect(
      await admitChatWebhook(new URL('https://mattermost.lan./hooks/x'), { hosts, resolve }),
    ).toEqual({ ok: true, pinned: { address: '10.0.0.9', family: 4 } });
    expect(await admitChatWebhook(new URL('https://10.0.0.5/hooks/x'), { hosts, resolve })).toEqual(
      { ok: false, error: 'private-address' },
    );
    expect(
      await admitChatWebhook(new URL('https://other.lan/hooks/x'), { hosts, resolve }),
    ).toEqual({ ok: false, error: 'private-address' });
  });

  it('says when a name cannot be looked up', async () => {
    const { resolve } = resolver({ 'empty.example.com': [] });
    expect(
      await admitChatWebhook(new URL('https://missing.example.com/x'), { hosts: none, resolve }),
    ).toEqual({ ok: false, error: 'unresolvable' });
    expect(
      await admitChatWebhook(new URL('https://empty.example.com/x'), { hosts: none, resolve }),
    ).toEqual({ ok: false, error: 'unresolvable' });
  });

  it('checks a whole address for saving, with the codes of the settings API', async () => {
    const { resolve } = resolver({
      'hooks.slack.com': ['54.1.2.3'],
      'evil.example': ['127.0.0.1'],
    });
    const options = { hosts: none, resolve };
    expect(await checkChatWebhookUrl(' https://hooks.slack.com/services/a ', options)).toEqual({
      ok: true,
      url: 'https://hooks.slack.com/services/a',
    });
    expect(await checkChatWebhookUrl('http://hooks.slack.com/a', options)).toEqual({
      ok: false,
      error: 'not-https',
    });
    expect(await checkChatWebhookUrl('https://evil.example/a', options)).toEqual({
      ok: false,
      error: 'private-address',
    });
    expect(await checkChatWebhookUrl('nope', options)).toEqual({ ok: false, error: 'invalid-url' });
  });

  it('checks again at each post and never sends to a refused address', async () => {
    const answers: Record<string, string[]> = { 'chat.example.com': ['93.184.216.34'] };
    const { resolve } = resolver(answers);
    const sent: { url: string; pinned: ResolvedAddress | undefined; payload: unknown }[] = [];
    const post = createGuardedChatPost({
      hosts: none,
      resolve,
      send: async (url, pinned, payload) => {
        sent.push({ url: url.toString(), pinned, payload });
      },
    });
    await post('https://chat.example.com/hook', { text: 'hi' });
    expect(sent).toEqual([
      {
        url: 'https://chat.example.com/hook',
        pinned: { address: '93.184.216.34', family: 4 },
        payload: { text: 'hi' },
      },
    ]);
    answers['chat.example.com'] = ['192.168.0.10'];
    const refused = await post('https://chat.example.com/hook', {}).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(ChatPostError);
    expect((refused as ChatPostError).message).toContain('private');
    const plain = await post('http://chat.example.com/hook', {}).catch((err: unknown) => err);
    expect(plain).toBeInstanceOf(ChatPostError);
    expect(sent).toHaveLength(1);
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

async function listen(handler: Parameters<typeof createServer>[1]): Promise<number> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('expected a port');
  return address.port;
}

describe('posting to the pinned address', () => {
  it('connects to the checked address without a second lookup and sends JSON', async () => {
    const received: string[] = [];
    const port = await listen((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        received.push(`${req.method} ${req.headers.host} ${req.headers['content-type']} ${body}`);
        res.end('ok');
      });
    });
    await postPinned(
      new URL(`http://chat.invalid:${port}/hook`),
      { address: '127.0.0.1', family: 4 },
      { text: 'hi' },
    );
    expect(received).toEqual([`POST chat.invalid:${port} application/json {"text":"hi"}`]);
  });

  it('refuses to follow a redirect and reports an error answer', async () => {
    const port = await listen((req, res) => {
      req.resume();
      if (req.url === '/moved') {
        res.writeHead(302, { Location: 'http://169.254.169.254/' });
        res.end();
        return;
      }
      res.statusCode = 404;
      res.end('no such hook');
    });
    const pinned = { address: '127.0.0.1', family: 4 as const };
    const moved = await postPinned(new URL(`http://chat.invalid:${port}/moved`), pinned, {}).catch(
      (err: unknown) => err,
    );
    expect(moved).toBeInstanceOf(ChatPostError);
    expect((moved as ChatPostError).status).toBe(302);
    expect((moved as ChatPostError).message).toContain('redirect');
    const gone = await postPinned(new URL(`http://chat.invalid:${port}/gone`), pinned, {}).catch(
      (err: unknown) => err,
    );
    expect((gone as ChatPostError).status).toBe(404);
    expect((gone as ChatPostError).message).toContain('no such hook');
  });

  it('reports a connection that fails', async () => {
    const port = await listen((_req, res) => res.end());
    await new Promise<void>((resolve) => {
      servers.pop()?.close(() => resolve());
    });
    const failed = await postPinned(
      new URL(`http://chat.invalid:${port}/x`),
      { address: '127.0.0.1', family: 4 },
      {},
    ).catch((err: unknown) => err);
    expect(failed).toBeInstanceOf(ChatPostError);
    expect((failed as ChatPostError).status).toBeUndefined();
  });
});
