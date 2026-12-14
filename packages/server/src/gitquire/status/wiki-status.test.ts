import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stripBrowserHeaders } from '../front-door/translate.ts';
import { sendJson } from '../http-util.ts';
import { INTERNAL_REQUEST_HEADER, internalRequestHeaders } from '../internal-request.ts';
import { PERSON_TICKET_HEADER } from '../people/ticket.ts';
import { proxyRequest } from '../process-pool/forward.ts';
import { socketGet } from '../process-pool/pool.ts';
import {
  encodeProxiedUser,
  FORWARDED_PREFIX_HEADER,
  PROXIED_PRINCIPAL_HEADER,
} from '../request-person.ts';
import { readProcRss, rssFromProcStatus } from './proc-rss.ts';
import { WIKI_STATUS_PATH, WikiProcessStatusSchema } from './report.ts';
import { createWikiStatusRoute, type WikiStatusDeps, wikiProcessStatus } from './wiki-status.ts';

const TOKEN = 'ghp_aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3z5A';
const ALICE = { id: 42, login: 'alice', name: 'Alice A', avatarUrl: '' };

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

function deps(overrides: Partial<WikiStatusDeps> = {}): WikiStatusDeps {
  const pids: Record<string, number | undefined> = { plan: 4101, notes: 4102, gone: undefined };
  return {
    ownRss: () => 180 * 1024 * 1024,
    readRss: (pid) => (pid === 4101 ? 90 * 1024 * 1024 : undefined),
    drafts: {
      openCount: () => 3,
      running: () => Object.keys(pids),
      pid: (slug) => pids[slug],
      busyAnswers: () => 2,
    },
    syncStatus: () => ({
      hasRemote: true,
      lastSyncUtc: '2026-12-08T09:14:02.118Z',
      lastPushOkUtc: '2026-12-08T08:40:55.731Z',
      ahead: 2,
      behind: 0,
      consecutivePushFailures: 5,
      conflictCount: 0,
      pushError: `fatal: unable to access 'https://x-access-token:${TOKEN}@github.com/acme/handbook.git/': The requested URL returned error: 403`,
    }),
    ...overrides,
  };
}

function call(route: ReturnType<typeof createWikiStatusRoute>, headers: Record<string, string>) {
  return (method = 'GET') => {
    const out = { status: 0, body: '' };
    const done = Promise.withResolvers<void>();
    const res = {
      writeHead(status: number) {
        out.status = status;
        return res;
      },
      end(body: string) {
        out.body = body;
        done.resolve();
      },
    };
    const req = { url: WIKI_STATUS_PATH, method, headers } as IncomingMessage;
    const handled = route(req, res as never);
    return done.promise.then(() => ({ handled, ...out, json: JSON.parse(out.body) }));
  };
}

describe('what a wiki process says about itself', () => {
  it('adds up its drafts, counting a draft without a /proc entry as nothing', () => {
    const status = wikiProcessStatus(deps());
    expect(status).toMatchObject({
      rssBytes: 180 * 1024 * 1024,
      drafts: { open: 3, running: 3, rssBytes: 90 * 1024 * 1024 },
      draftBusyAnswers: 2,
      sync: {
        lastSyncAt: '2026-12-08T09:14:02.118Z',
        lastPushOkAt: '2026-12-08T08:40:55.731Z',
        ahead: 2,
        behind: 0,
        consecutivePushFailures: 5,
        conflictCount: 0,
      },
    });
    expect(WikiProcessStatusSchema.safeParse(status).success).toBe(true);
  });

  it('redacts the push error', () => {
    const pushError = wikiProcessStatus(deps()).sync?.pushError;
    expect(pushError).not.toContain(TOKEN);
    expect(pushError).toContain('https://[redacted]@github.com/acme/handbook.git/');
  });

  it('has no drafts and no sync when the wiki has neither', () => {
    const status = wikiProcessStatus(deps({ drafts: undefined, syncStatus: () => null }));
    expect(status).toMatchObject({
      drafts: { open: 0, running: 0, rssBytes: 0 },
      sync: null,
      draftBusyAnswers: 0,
    });
    expect(WikiProcessStatusSchema.safeParse(status).success).toBe(true);
  });

  it('reads its own memory from the process by default', () => {
    const { ownRss: _ownRss, ...rest } = deps();
    expect(wikiProcessStatus(rest).rssBytes).toBeGreaterThan(0);
  });
});

describe('reading memory from /proc', () => {
  it('reads VmRSS in bytes', () => {
    const text = 'Name:\tnode\nVmPeak:\t 1200000 kB\nVmRSS:\t  187412 kB\nThreads:\t11\n';
    expect(rssFromProcStatus(text)).toBe(187412 * 1024);
    expect(rssFromProcStatus('Name:\tzombie\n')).toBeUndefined();
  });

  it('reads this process and gives nothing for a pid that is not there', () => {
    expect(readProcRss(process.pid)).toBeGreaterThan(0);
    expect(readProcRss(2 ** 30)).toBeUndefined();
    expect(readProcRss(0)).toBeUndefined();
    expect(readProcRss(-1)).toBeUndefined();
  });
});

describe('the status route', () => {
  const route = createWikiStatusRoute(() => wikiProcessStatus(deps()));

  it('answers only internal requests', async () => {
    const outside = await call(route, {})();
    expect(outside).toMatchObject({ handled: true, status: 403, json: { error: 'internal-only' } });
    const guessed = await call(route, { [INTERNAL_REQUEST_HEADER]: 'a'.repeat(64) })();
    expect(guessed.status).toBe(403);
    const inside = await call(route, internalRequestHeaders())();
    expect(inside.status).toBe(200);
    expect(WikiProcessStatusSchema.safeParse(inside.json).success).toBe(true);
    expect(inside.body).not.toContain(TOKEN);
  });

  it('refuses a request forwarded for a person, even with the secret', async () => {
    const forwarded = {
      ...internalRequestHeaders(),
      [PROXIED_PRINCIPAL_HEADER]: encodeProxiedUser(ALICE),
      [FORWARDED_PREFIX_HEADER]: '/w/github/acme/handbook',
    };
    expect((await call(route, forwarded)()).status).toBe(403);
    expect(
      (
        await call(route, {
          ...internalRequestHeaders(),
          [PERSON_TICKET_HEADER]: 'ticket',
        })()
      ).status,
    ).toBe(403);
  });

  it('allows only GET', async () => {
    const posted = await call(route, internalRequestHeaders())('POST');
    expect(posted).toMatchObject({ status: 405, json: { error: 'method-not-allowed' } });
  });

  it('leaves other paths alone', () => {
    const req = { url: '/api/gitquire/stop-state', method: 'GET', headers: {} } as IncomingMessage;
    expect(route(req, {} as never)).toBe(false);
  });

  it('sends nothing that does not fit the shape', async () => {
    const broken = createWikiStatusRoute(() => ({
      ...wikiProcessStatus(deps()),
      rssBytes: -1,
    }));
    const out = await call(broken, internalRequestHeaders())();
    expect(out).toMatchObject({ status: 500, json: { error: 'status-failed' } });
  });
});

async function listen(server: Server, socket?: string): Promise<number> {
  await new Promise<void>((resolve) =>
    socket === undefined
      ? server.listen(0, '127.0.0.1', () => resolve())
      : server.listen(socket, () => resolve()),
  );
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  return typeof address === 'object' && address !== null ? address.port : 0;
}

function browserGet(port: number, path: string, headers: Record<string, string>) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
      );
    });
    r.on('error', reject);
    r.end();
  });
}

describe('through the front door forwarding', () => {
  it('a browser gets 403, while the front door asking on the socket gets the status', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gq-wiki-status-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const socket = join(dir, 'wiki.sock');
    const route = createWikiStatusRoute(() => wikiProcessStatus(deps()));
    await listen(
      createServer((req, res) => {
        if (!route(req, res)) sendJson(res, 404, { error: 'not-found' });
      }),
      socket,
    );
    const prefix = '/w/github/acme/handbook';
    const port = await listen(
      createServer((req, res) => {
        stripBrowserHeaders(req);
        req.url = (req.url ?? '/').slice(prefix.length);
        proxyRequest(req, res, socket, {
          extraHeaders: {
            ...internalRequestHeaders(),
            [PROXIED_PRINCIPAL_HEADER]: encodeProxiedUser(ALICE),
            [FORWARDED_PREFIX_HEADER]: prefix,
          },
        });
      }),
    );
    const browser = await browserGet(port, `${prefix}${WIKI_STATUS_PATH}`, {
      ...internalRequestHeaders(),
      cookie: 'gq_session=abc',
    });
    expect(browser.status).toBe(403);
    expect(JSON.parse(browser.body)).toEqual({ error: 'internal-only' });
    const door = await socketGet(socket, WIKI_STATUS_PATH);
    expect(door.status).toBe(200);
    expect(WikiProcessStatusSchema.safeParse(JSON.parse(door.body)).success).toBe(true);
  });
});
