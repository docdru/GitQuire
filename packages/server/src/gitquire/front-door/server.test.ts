import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  normalizeCommentTimes,
  writeCommentThreads,
} from '@gitquire/core/gitquire/comment-threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddableRepo, BotAccess, DoorHost, HostRepo, RepoAccess } from '../host/types.ts';
import { createPersonTickets, type PersonTickets } from '../people/ticket.ts';
import { createStatusEvents, type StatusEvents } from '../status/events.ts';
import { ACCESS_TTL_MS, createWikiAccess } from './access.ts';
import type { AllowedOwners } from './allowed-owners.ts';
import { createAppFiles } from './app-files.ts';
import {
  entryForTest,
  type HostBaseForTest,
  hostSettingsForTest,
  hostsForTest,
} from './door-hosts.test-helper.ts';
import { openEndedSessions } from './ended-sessions.ts';
import { createMentionCounts } from './mention-counts.ts';
import type { ForgejoTokenChecks, FrontDoorDeps } from './server.ts';
import { createFrontDoor, type FrontDoor } from './server.ts';
import type { FrontDoorSettings } from './settings.ts';
import { createWikiProcesses, type WikiProcesses } from './wiki-processes.ts';
import { openWikiTable, type WikiTable, wikiDir } from './wiki-table.ts';

const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

const CHILD = `
const http = require('node:http');
const server = http.createServer((req, res) => {
  if (req.url === '/readyz') { res.writeHead(200); res.end('ok'); return; }
  if (req.url === '/api/gitquire/stop-state') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ pushedAndClean: true }));
    return;
  }
  if (req.url === '/redirect') {
    res.writeHead(302, { location: '/somewhere', 'x-gitquire-view': 'd1', 'set-cookie': 'gq_view=d1; Path=/' });
    res.end();
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ repo: process.env.GITQUIRE_REPO, url: req.url, headers: req.headers }));
});
server.on('upgrade', (req, socket) => {
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n\\r\\n');
  socket.on('data', (chunk) => socket.write(chunk));
});
const socket = process.env.GITQUIRE_SOCKET;
server.listen(socket);
process.on('SIGTERM', () => { server.closeAllConnections(); server.close(() => process.exit(0)); });
`;

const baseA = {
  host: 'github' as 'github' | 'forgejo',
  id: 1,
  owner: 'team',
  ownerId: 7,
  name: 'a',
};
const baseB = {
  host: 'github' as 'github' | 'forgejo',
  id: 2,
  owner: 'team',
  ownerId: 7,
  name: 'b',
};
const baseC = {
  host: 'github' as 'github' | 'forgejo',
  id: 3,
  owner: 'team',
  ownerId: 7,
  name: 'c',
};
const baseD = {
  host: 'github' as 'github' | 'forgejo',
  id: 4,
  owner: 'other',
  ownerId: 9,
  name: 'd',
};

const people: Record<string, { id: number; login: string; name: string; avatarUrl: string }> = {
  'token-alice': { id: 11, login: 'alice', name: 'Alice', avatarUrl: '' },
  'token-bob': { id: 12, login: 'bob', name: 'Bob', avatarUrl: '' },
};

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

interface Rig {
  kind: 'github' | 'forgejo';
  base: string;
  data: string;
  door: FrontDoor;
  tickets: PersonTickets;
  table: WikiTable;
  processes: WikiProcesses;
  levels: Record<string, Record<string, RepoAccess>>;
  bot: { answer: BotAccess | undefined };
  gone: Set<number>;
  forgotten: string[];
  memory: { usedBytes: number; limitBytes: number };
  events: StatusEvents;
  advance: (ms: number) => void;
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gq-door-test-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function rig(
  options: {
    host?: 'github' | 'forgejo';
    readAccountAddress?: FrontDoorDeps['readAccountAddress'];
    seen?: FrontDoorDeps['seen'];
    personRoutes?: FrontDoorDeps['personRoutes'];
    appFiles?: FrontDoorDeps['appFiles'];
    endedSessions?: FrontDoorDeps['endedSessions'];
  } = {},
): Promise<Rig> {
  const data = tempDir();
  const script = join(tempDir(), 'child.cjs');
  writeFileSync(script, CHILD);
  let time = Date.UTC(2026, 10, 21);
  const levels: Rig['levels'] = {
    alice: { a: 'admin', b: 'write', c: 'admin' },
    bob: { a: 'write', b: 'none' },
  };
  const bot: Rig['bot'] = { answer: undefined };
  const gone = new Set<number>();
  const kind = options.host ?? 'github';
  const [repoA, repoB, repoC, repoD] = [baseA, baseB, baseC, baseD].map((repo) => ({
    ...repo,
    host: kind,
  })) as [typeof baseA, typeof baseB, typeof baseC, typeof baseD];
  const host: DoorHost = {
    authorizeUrl: ({ state }) => `https://host.example/authorize?state=${state}`,
    exchangeCode: async ({ code }) => `token-${code}`,
    person: async (token) => people[token],
    access: async (token, repo) => levels[people[token]?.login ?? '']?.[repo.name] ?? 'none',
    accessByBot: async ({ login }, repo) => bot.answer ?? levels[login]?.[repo.name] ?? 'none',
    addableRepos: async () => ({
      state: 'listed',
      repos: [repoA, repoC, repoD] as AddableRepo[],
    }),
    repoById: async (id) => {
      if (gone.has(id)) return { state: 'gone' };
      const found = [repoA, repoB, repoC, repoD].find((r) => r.id === id);
      return found === undefined ? { state: 'gone' } : { state: 'found', repo: found };
    },
    health: async () => 'ok',
    tokenFor: async () => 'tok',
    selfCheck: async () => ({ ok: true }),
  };
  const table = openWikiTable(join(data, 'server', 'wikis.json'));
  table.add(repoA, 'alice', time);
  table.add(repoB, 'alice', time);
  const owners: AllowedOwners = {
    names: new Set(['team']),
    ...table.pinsOn('github'),
  };
  const hostBase: HostBaseForTest = {
    host: options.host ?? 'github',
    clientId: 'id',
    clientSecret: 'secret',
    webUrl: 'https://host.example',
    apiUrl: 'https://host.example/api',
    allowedOwners: owners.names,
    serverAdmins: new Set(['alice']),
    githubApp: undefined,
    forgejoBotToken: undefined,
  };
  const settings: FrontDoorSettings = {
    dataDir: data,
    externalUrl: new URL('http://127.0.0.1'),
    sessionSecret: '0123456789abcdef0123456789abcdef',
    sessionMaxAgeSeconds: 3600,
    hosts: [],
  };
  const now = () => time;
  const access = createWikiAccess({
    host,
    runnable: () => true,
    refused: (wiki, refusal) => table.disconnect(wiki.key, refusal),
    now,
  });
  const memory = { usedBytes: 0, limitBytes: 1000 };
  const events = createStatusEvents({ now });
  const processes = createWikiProcesses({
    memory: () => memory,
    dataDir: data,
    externalUrl: settings.externalUrl,
    env: { PATH: process.env.PATH, GITHUB_APP_PRIVATE_KEY: 'key' },
    cli: [process.execPath, script],
    hostOf: () => ({ host, owners }),
    table,
    tokenSocket: () => '/tmp/none.sock',
    log: silentLog,
    bootstrap: async () => {},
    events,
    now,
  });
  cleanup.push(() => processes.stopAll());
  const saved: Record<string, string> = {};
  const forgejoTokens: ForgejoTokenChecks | undefined =
    options.host === 'forgejo'
      ? {
          check: async (_repo: HostRepo, token: string) =>
            token === 'good' ? 'ok' : 'refused:token',
          save: (key, token) => {
            saved[key] = token;
          },
          forget: (key) => {
            delete saved[key];
          },
          isBotToken: (token) => token === 'bot',
        }
      : undefined;
  const hosts = hostsForTest(
    entryForTest({
      settings: hostSettingsForTest(hostBase),
      host,
      access,
      owners,
      ...(forgejoTokens === undefined ? {} : { forgejoTokens }),
      addWikiHelp: async () =>
        options.host === 'forgejo'
          ? { botLogin: 'gq-bot' }
          : { installUrl: 'https://github.com/apps/gq/installations/new' },
    }),
  );
  const tickets = createPersonTickets({ now });
  const forgotten: string[] = [];
  const door = createFrontDoor({
    settings,
    hosts,
    table,
    processes,
    mentionCounts: createMentionCounts(data, now),
    tickets,
    ...(options.personRoutes === undefined ? {} : { personRoutes: options.personRoutes }),
    ...(options.readAccountAddress === undefined
      ? {}
      : { readAccountAddress: options.readAccountAddress }),
    ...(options.seen === undefined ? {} : { seen: options.seen }),
    ...(options.appFiles === undefined ? {} : { appFiles: options.appFiles }),
    ...(options.endedSessions === undefined ? {} : { endedSessions: options.endedSessions }),
    wikiRemoved: (key) => forgotten.push(key),
    events,
    log: silentLog,
    now,
    randomState: () => 'state-1',
  });
  door.setReady(true);
  const server: Server = createServer(door.handleRequest);
  server.on('upgrade', door.handleUpgrade);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  settings.externalUrl = new URL(`http://127.0.0.1:${port}`);
  return {
    kind,
    base: `http://127.0.0.1:${port}`,
    data,
    door,
    tickets,
    table,
    processes,
    levels,
    gone,
    bot,
    forgotten,
    memory,
    events,
    advance: (ms) => {
      time += ms;
    },
  };
}

interface Answer {
  status: number;
  headers: { get: (name: string) => string | null; getSetCookie: () => string[] };
  text: () => Promise<string>;
  json: () => Promise<unknown>;
}

function httpFetch(
  url: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    redirect?: string;
  } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const sent = request(url, { method: init.method ?? 'GET', headers: init.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: res.statusCode ?? 0,
          headers: {
            get: (name) => {
              const value = res.headers[name.toLowerCase()];
              return value === undefined ? null : Array.isArray(value) ? value.join(', ') : value;
            },
            getSetCookie: () => res.headers['set-cookie'] ?? [],
          },
          text: async () => body,
          json: async () => JSON.parse(body),
        });
      });
    });
    sent.on('error', reject);
    sent.end(init.body);
  });
}

function cookiesOf(response: Answer): string[] {
  return response.headers.getSetCookie().map((line) => line.split(';')[0] ?? '');
}

async function signIn(r: Rig, who: string, given?: string): Promise<string> {
  const path = given ?? `/auth/${r.kind}/login?next=%2F`;
  const first = path.includes('add-wiki') ? await signIn(r, who) : '';
  const start = await httpFetch(`${r.base}${path}`, {
    redirect: 'manual',
    headers: { cookie: first },
  });
  const state = cookiesOf(start).find((c) => c.startsWith('gq_oauth_state='));
  const back = await httpFetch(`${r.base}/auth/${r.kind}/callback?code=${who}&state=state-1`, {
    redirect: 'manual',
    headers: { cookie: state ?? '' },
  });
  expect(back.status).toBe(302);
  const session = cookiesOf(back).find((c) => c.startsWith('gq_session=') && c !== 'gq_session=');
  expect(session).toBeDefined();
  return session ?? '';
}

async function get(r: Rig, path: string, cookie: string, headers: Record<string, string> = {}) {
  return httpFetch(`${r.base}${path}`, { redirect: 'manual', headers: { cookie, ...headers } });
}

function principal(echo: { headers: Record<string, string> }): Record<string, unknown> {
  return JSON.parse(
    Buffer.from(echo.headers['x-gitquire-principal'] ?? '', 'base64url').toString(),
  );
}

describe('front door', () => {
  let r: Rig;
  beforeEach(async () => {
    r = await rig();
  });

  it('answers its own health checks', async () => {
    expect((await httpFetch(`${r.base}/healthz`)).status).toBe(200);
    expect((await httpFetch(`${r.base}/readyz`)).status).toBe(200);
    r.door.setReady(false);
    expect((await httpFetch(`${r.base}/readyz`)).status).toBe(503);
  });

  it('sends a signed-out browser to sign-in at the root, with the state cookie at the root', async () => {
    const page = await get(r, '/w/github/team/a/page', '', { accept: 'text/html' });
    expect(page.status).toBe(302);
    expect(page.headers.get('location')).toBe(
      '/auth/github/login?next=%2Fw%2Fgithub%2Fteam%2Fa%2Fpage',
    );
    const start = await httpFetch(`${r.base}/auth/github/login?next=/w/github/team/a/`, {
      redirect: 'manual',
    });
    expect(start.headers.getSetCookie()[0]).toMatch(/^gq_oauth_state=.*; Path=\//);
    const api = await get(r, '/w/github/team/a/api/x', '');
    expect(api.status).toBe(401);
  });

  it('signs in once and opens both wikis, each in its own process with its own secret, prefix and admin flag', async () => {
    const session = await signIn(r, 'alice');
    const a = (await (await get(r, '/w/github/team/a/page?x=1', session)).json()) as {
      repo: string;
      url: string;
      headers: Record<string, string>;
    };
    const b = (await (await get(r, '/w/github/team/b/', session)).json()) as typeof a;
    expect(a.repo).toBe('team/a');
    expect(b.repo).toBe('team/b');
    expect(a.url).toBe('/page?x=1');
    expect(a.headers['x-gitquire-prefix']).toBe('/w/github/team/a');
    expect(b.headers['x-gitquire-prefix']).toBe('/w/github/team/b');
    expect(a.headers['x-gitquire-internal']).toBe(r.processes.secretOf('github-1'));
    expect(b.headers['x-gitquire-internal']).toBe(r.processes.secretOf('github-2'));
    expect(a.headers['x-gitquire-internal']).not.toBe(b.headers['x-gitquire-internal']);
    expect(principal(a)).toMatchObject({ login: 'alice', repoAdmin: true });
    expect(principal(b)).toMatchObject({ login: 'alice' });
    expect(principal(b).repoAdmin).toBeUndefined();
    expect(a.headers.cookie).toBeUndefined();
  });

  it('answers "busy, try again in a minute" instead of waking a wiki when memory is tight', async () => {
    const session = await signIn(r, 'alice');
    expect((await get(r, '/w/github/team/a/', session)).status).toBe(200);
    r.processes.hold('github-1');
    r.memory.usedBytes = 900;
    const page = await get(r, '/w/github/team/b/', session, { accept: 'text/html' });
    expect(page.status).toBe(503);
    expect(page.headers.get('retry-after')).toBe('60');
    expect(await page.text()).toContain('This server is busy. Try again in a minute.');
    const api = await get(r, '/w/github/team/b/api/x', session);
    expect(api.status).toBe(503);
    expect(await api.json()).toEqual({ error: 'server-busy' });
    expect(r.processes.isRunning('github-2')).toBe(false);
    expect(r.processes.isRunning('github-1')).toBe(true);
    expect(r.events.list().map(({ kind, wiki, text }) => ({ kind, wiki, text }))).toEqual([
      {
        kind: 'busy',
        wiki: 'github-2',
        text: 'Answered "server busy" to alice opening github/team/b.',
      },
      { kind: 'start', wiki: 'github-1', text: 'Started github/team/a in 0.0 s.' },
    ]);
    expect(r.events.busy()).toMatchObject({ today: 2, last7Days: 2 });
  });

  it('gives a person with one wiki "no wiki here" for the other, without naming it', async () => {
    const session = await signIn(r, 'bob');
    expect((await get(r, '/w/github/team/a/', session)).status).toBe(200);
    const page = await get(r, '/w/github/team/b/', session, { accept: 'text/html' });
    expect(page.status).toBe(404);
    const html = await page.text();
    expect(html).toContain('There is no wiki at this address.');
    expect(html).not.toContain('team/b');
    const api = await get(r, '/w/github/team/b/api/x', session);
    expect(api.status).toBe(404);
    expect(await api.json()).toEqual({
      error: 'not-a-wiki',
      hosts: 'This server hosts wikis from team.',
    });
    expect(r.processes.isRunning('github-2')).toBe(false);
    const list = (await (await get(r, '/api/front-door/wikis', session)).json()) as {
      wikis: Array<{ name: string }>;
    };
    expect(list.wikis.map((w) => w.name)).toEqual(['a']);
  });

  it('reads the account address with the sign-in token, and signs in even when that fails', async () => {
    const asked: string[] = [];
    const reading = await rig({
      readAccountAddress: async (entry, person, token) => {
        asked.push(`${entry.key}:${person.login}:${token}`);
        throw new Error('host refused');
      },
    });
    const session = await signIn(reading, 'alice');
    expect(asked).toEqual(['github:alice:token-alice']);
    expect((await get(reading, '/w/github/team/a/', session)).status).toBe(200);
  });

  it('does not hold up the sign-in while the host is slow to give the account address', async () => {
    const slow = await rig({ readAccountAddress: () => new Promise(() => {}) });
    const session = await signIn(slow, 'alice');
    expect((await get(slow, '/w/github/team/a/', session)).status).toBe(200);
  }, 3000);

  it('answers the email routes itself, the same in every wiki of the account, also from a draft (P1, P5, P12)', async () => {
    const seen: string[] = [];
    const door = await rig({
      personRoutes: {
        handles: (path) => path === '/api/gitquire/mentions/email',
        handle: (_req, res, who) => {
          seen.push(who?.person ?? 'nobody');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ person: who?.person }));
        },
      },
    });
    const alice = await signIn(door, 'alice');
    const bob = await signIn(door, 'bob');
    const inA = await get(door, '/w/github/team/a/api/gitquire/mentions/email', alice);
    const inB = await get(door, '/w/github/team/b/api/gitquire/mentions/email', alice);
    expect(await inA.json()).toEqual({ person: 'github-11' });
    expect(await inB.json()).toEqual({ person: 'github-11' });
    const drafted = await get(
      door,
      '/w/github/team/a/api/gitquire/mentions/email',
      `${alice}; gq_view_github-1=d1`,
    );
    expect(await drafted.json()).toEqual({ person: 'github-11' });
    expect(
      await (await get(door, '/w/github/team/a/api/gitquire/mentions/email', bob)).json(),
    ).toEqual({
      person: 'github-12',
    });
    expect((await get(door, '/w/github/team/b/api/gitquire/mentions/email', bob)).status).toBe(404);
    expect(seen).toEqual(['github-11', 'github-11', 'github-11', 'github-12']);
    expect(door.processes.isRunning('github-1')).toBe(false);
  });

  it('gives each forwarded request a person ticket that names the person only to that wiki', async () => {
    const session = await signIn(r, 'alice');
    const a = (await (
      await get(r, '/w/github/team/a/', session, { 'x-gitquire-person-ticket': 'forged' })
    ).json()) as { headers: Record<string, string> };
    const ticket = a.headers['x-gitquire-person-ticket'];
    expect(ticket).not.toBe('forged');
    expect(r.tickets.personOf(ticket, 'github-1')).toEqual({ person: 'github-11', login: 'alice' });
    expect(r.tickets.personOf(ticket, 'github-2')).toBeUndefined();
  });

  it('notes that the person opened GitQuire on every forwarded request, for the idle rule', async () => {
    const visits: string[] = [];
    const door = await rig({ seen: (person, login) => visits.push(`${person} ${login}`) });
    const session = await signIn(door, 'alice');
    expect(visits).toEqual([]);
    await get(door, '/w/github/team/a/', session);
    await get(door, '/w/github/team/a/api/gitquire/tree', session);
    expect(visits).toEqual(['github-11 alice', 'github-11 alice']);
  });

  it('replaces x-gitquire-* headers a browser sends with its own', async () => {
    const session = await signIn(r, 'bob');
    const echo = (await (
      await get(r, '/w/github/team/a/', session, {
        'x-gitquire-principal': Buffer.from(
          JSON.stringify({ id: 1, login: 'root', repoAdmin: true }),
        ).toString('base64url'),
        'x-gitquire-internal': 'forged',
        'x-gitquire-prefix': '/w/github/team/b',
        'x-gitquire-view': 'other',
      })
    ).json()) as { headers: Record<string, string> };
    expect(principal(echo)).toMatchObject({ login: 'bob' });
    expect(principal(echo).repoAdmin).toBeUndefined();
    expect(echo.headers['x-gitquire-prefix']).toBe('/w/github/team/a');
    expect(echo.headers['x-gitquire-view']).toBeUndefined();
    expect(echo.headers['x-gitquire-internal']).toBe(r.processes.secretOf('github-1'));
  });

  it('adds the trailing slash, the prefix to redirects, and keeps the open draft in a per-wiki cookie', async () => {
    const session = await signIn(r, 'alice');
    const bare = await get(r, '/w/github/team/a?x=1', session);
    expect(bare.status).toBe(302);
    expect(bare.headers.get('location')).toBe('/w/github/team/a/?x=1');
    const moved = await get(r, '/w/github/team/a/redirect', session);
    expect(moved.headers.get('location')).toBe('/w/github/team/a/somewhere');
    expect(cookiesOf(moved)).toEqual(['gq_view_github-1=d1']);
    const echo = (await (
      await get(r, '/w/github/team/a/', `${session}; gq_view_github-1=d1; gq_view_github-2=d2`)
    ).json()) as { headers: Record<string, string> };
    expect(echo.headers['x-gitquire-view']).toBe('d1');
    const other = (await (
      await get(r, '/w/github/team/b/', `${session}; gq_view_github-1=d1`)
    ).json()) as {
      headers: Record<string, string>;
    };
    expect(other.headers['x-gitquire-view']).toBeUndefined();
  });

  it('routes a GET without a wiki prefix by its Referer after the access check', async () => {
    const alice = await signIn(r, 'alice');
    const image = (await (
      await get(r, '/dot.png', alice, { referer: `${r.base}/w/github/team/b/page` })
    ).json()) as { repo: string; url: string };
    expect(image).toMatchObject({ repo: 'team/b', url: '/dot.png' });
    const bob = await signIn(r, 'bob');
    expect(
      (await get(r, '/dot.png', bob, { referer: `${r.base}/w/github/team/b/page` })).status,
    ).toBe(404);
    const post = await httpFetch(`${r.base}/dot.png`, {
      method: 'POST',
      headers: { cookie: alice, referer: `${r.base}/w/github/team/b/page` },
    });
    expect(post.status).toBe(404);
  });

  it('answers an address without the host as no wiki, and shows the list at the root', async () => {
    const session = await signIn(r, 'alice');
    for (const path of ['/docs/plan', '/w/team/a/', '/w/team/a/docs/plan']) {
      const answer = await get(r, path, session, { accept: 'text/html' });
      expect(answer.status).toBe(404);
      expect(answer.headers.get('location')).toBeNull();
    }
    const anonymous = await get(r, '/w/team/a/docs/plan', '', { accept: 'text/html' });
    expect(anonymous.status).toBe(302);
    expect(anonymous.headers.get('location')).toContain('/auth/github/');
    expect(anonymous.headers.get('location')).not.toContain('/w/github/');
    const home = await get(r, '/', session, { accept: 'text/html' });
    const html = await home.text();
    expect(html).toContain('href="/w/github/team/a/"');
    expect(html).toContain('href="/w/github/team/b/"');
    expect(html).not.toContain('gq-default-wiki');
    expect(html).toContain('This server hosts wikis from team.');
    expect((await get(r, '/_door/old-address.js', '')).status).toBe(404);
  });

  it('redirects a renamed wiki to its new address only for people with access', async () => {
    const bob = await signIn(r, 'bob');
    r.table.rename('github-2', { owner: 'team', name: 'handbook' });
    expect((await get(r, '/w/github/team/b/page', bob)).status).toBe(404);
    expect((await get(r, '/w/github/team/handbook/page', bob)).status).toBe(404);
  });

  it('forwards the open draft only when the cookie holds a draft name, on both hops', async () => {
    const session = await signIn(r, 'alice');
    const forged = `${session}; gq_view_github-1=d1%0d%0ax-gitquire-principal:%20forged`;
    const echo = (await (await get(r, '/w/github/team/a/', forged)).json()) as {
      headers: Record<string, string>;
    };
    expect(echo.headers['x-gitquire-view']).toBeUndefined();
    expect(principal(echo)).toMatchObject({ login: 'alice' });
    const port = Number(new URL(r.base).port);
    const line = await new Promise<string>((resolve) => {
      const socket = connect(port, '127.0.0.1');
      socket.once('data', (chunk) => {
        resolve(String(chunk).split('\r\n')[0] ?? '');
        socket.destroy();
      });
      socket.write(
        `GET /w/github/team/a/collab HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nCookie: ${forged}\r\n\r\n`,
      );
    });
    expect(line).toBe('HTTP/1.1 101 Switching Protocols');
  });

  it('sends after sign-in only to a safe local address, and signs out only from its own pages', async () => {
    const start = await httpFetch(`${r.base}/auth/github/login?next=%2F%2Fevil.example`, {
      redirect: 'manual',
    });
    const state = cookiesOf(start).find((c) => c.startsWith('gq_oauth_state=')) ?? '';
    const back = await httpFetch(`${r.base}/auth/github/callback?code=alice&state=state-1`, {
      headers: { cookie: state },
    });
    expect(back.headers.get('location')).toBe('/');
    const session = await signIn(r, 'alice');
    const crossSite = await httpFetch(`${r.base}/auth/logout`, {
      method: 'POST',
      headers: { cookie: session, origin: 'https://evil.example' },
    });
    expect(crossSite.status).toBe(403);
    const own = await httpFetch(`${r.base}/auth/logout`, {
      method: 'POST',
      headers: { cookie: session, origin: r.base },
    });
    expect(own.status).toBe(200);
  });

  it('redirects a renamed wiki to its new address and answers an unknown one with the allowed owners', async () => {
    const session = await signIn(r, 'alice');
    r.table.rename('github-2', { owner: 'team', name: 'handbook' });
    const old = await get(r, '/w/github/team/b/page?x=1', session);
    expect(old.status).toBe(301);
    expect(old.headers.get('location')).toBe('/w/github/team/handbook/page?x=1');
    const unknown = await get(r, '/w/github/other/x/', session);
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({
      error: 'not-a-wiki',
      hosts: 'This server hosts wikis from team.',
    });
  });

  it('makes a wiki only from a fresh host answer, only under an allowed owner, only once (R1, R18)', async () => {
    const session = await signIn(r, 'alice');
    const post = (body: unknown) =>
      httpFetch(`${r.base}/api/front-door/wikis`, {
        method: 'POST',
        headers: { cookie: session, origin: r.base, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await post({ id: 3 })).status).toBe(409);
    expect((await get(r, '/api/front-door/addable', session)).status).toBe(409);
    const added = await signIn(r, 'alice', '/auth/github/add-wiki?next=%2Fadd');
    const addable = (await (await get(r, '/api/front-door/addable', added)).json()) as {
      repos: Array<{ name: string; wiki?: string }>;
      canAdd: boolean;
      needsToken: boolean;
    };
    expect(addable.repos.map((repo) => [repo.name, repo.wiki])).toEqual([
      ['a', '/w/github/team/a/'],
      ['c', undefined],
    ]);
    expect(addable).toMatchObject({ canAdd: true, needsToken: false });
    expect((await post({ id: 4 })).status).toBe(403);
    expect((await post({ id: 2 })).status).toBe(403);
    expect((await post({ id: 1 })).status).toBe(409);
    const made = await post({ id: 3 });
    expect(made.status).toBe(201);
    expect(await made.json()).toMatchObject({
      wiki: { key: 'github-3', address: '/w/github/team/c/', admin: true },
    });
    expect(r.table.byKey('github-3')).toMatchObject({ state: 'on', addedBy: 'alice' });
    expect(r.table.pinsOn('github').pinned()).toEqual({ team: 7 });
    const crossSite = await httpFetch(`${r.base}/api/front-door/wikis`, {
      method: 'POST',
      headers: {
        cookie: session,
        origin: 'https://evil.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ id: 3 }),
    });
    expect(crossSite.status).toBe(403);
  });

  it('cuts an open live-editing connection at the re-check after access is lost (R8)', async () => {
    const session = await signIn(r, 'bob');
    const port = Number(new URL(r.base).port);
    const socket = connect(port, '127.0.0.1');
    const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
    const opened = new Promise<string>((resolve) =>
      socket.once('data', (chunk) => resolve(String(chunk))),
    );
    socket.write(
      `GET /w/github/team/a/collab HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nCookie: ${session}\r\n\r\n`,
    );
    expect(await opened).toContain('101 Switching Protocols');
    await r.door.recheckConnections();
    expect(socket.destroyed).toBe(false);
    r.levels.bob = { a: 'none' };
    r.advance(ACCESS_TTL_MS + 1);
    await r.door.recheckConnections();
    await closed;
  });

  it('ends one sign-in at sign-out, with its live-editing connections, and keeps the others', async () => {
    const session = await signIn(r, 'alice');
    const elsewhere = await signIn(r, 'alice');
    const socket = connect(Number(new URL(r.base).port), '127.0.0.1');
    const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
    const opened = new Promise<string>((resolve) =>
      socket.once('data', (chunk) => resolve(String(chunk))),
    );
    socket.write(
      `GET /w/github/team/a/collab HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nCookie: ${session}\r\n\r\n`,
    );
    expect(await opened).toContain('101 Switching Protocols');
    const out = await httpFetch(`${r.base}/auth/logout`, {
      method: 'POST',
      headers: { cookie: session, origin: r.base },
    });
    expect(out.status).toBe(200);
    await closed;
    expect((await get(r, '/auth/me', session)).status).toBe(401);
    expect((await get(r, '/auth/me', elsewhere)).status).toBe(200);
    expect((await get(r, '/auth/me', await signIn(r, 'alice'))).status).toBe(200);
  });

  it('says so when it could not save a sign-out, and still refuses the old sign-in', async () => {
    const file = join(tempDir(), 'not-a-folder', 'ended.json');
    writeFileSync(dirname(file), '');
    const own = await rig({ endedSessions: openEndedSessions({ file, log: silentLog }) });
    const session = await signIn(own, 'alice');
    const out = await httpFetch(`${own.base}/auth/logout`, {
      method: 'POST',
      headers: { cookie: session, origin: own.base },
    });
    expect(out.status).toBe(503);
    expect(await out.text()).toContain('could not save');
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
    expect((await get(own, '/auth/me', session)).status).toBe(401);
  });

  it('refuses a websocket without a session or access', async () => {
    const port = Number(new URL(r.base).port);
    const answer = (cookie: string) =>
      new Promise<string>((resolve) => {
        const socket = connect(port, '127.0.0.1');
        socket.once('data', (chunk) => {
          resolve(String(chunk).split('\r\n')[0] ?? '');
          socket.destroy();
        });
        socket.write(
          `GET /w/github/team/b/collab HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nCookie: ${cookie}\r\n\r\n`,
        );
      });
    expect(await answer('')).toBe('HTTP/1.1 401 Unauthorized');
    expect(await answer(await signIn(r, 'bob'))).toBe('HTTP/1.1 404 Not Found');
  });

  it('keeps people inside while the host is unreachable (R14) and shows admins why a wiki is disconnected (R15)', async () => {
    const alice = await signIn(r, 'alice');
    r.bot.answer = 'unreachable';
    r.advance(ACCESS_TTL_MS + 1);
    expect((await get(r, '/w/github/team/a/', alice)).status).toBe(200);
    r.bot.answer = 'refused:removed';
    r.advance(ACCESS_TTL_MS + 1);
    expect((await get(r, '/w/github/team/a/', alice)).status).toBe(403);
    expect(r.table.byKey('github-1')).toMatchObject({ state: 'disconnected', reason: 'removed' });
    const list = (await (await get(r, '/api/front-door/wikis', alice)).json()) as {
      wikis: Array<{ name: string; state: string; reason?: string }>;
    };
    expect(list.wikis.find((w) => w.name === 'a')).toMatchObject({
      state: 'disconnected',
      reason: 'removed',
    });
    const page = await get(r, '/w/github/team/a/', alice, { accept: 'text/html' });
    expect(await page.text()).toContain('GitQuire no longer has access to this repository');
    const bob = await signIn(r, 'bob');
    expect((await get(r, '/w/github/team/a/', bob)).status).toBe(404);
    const bobList = (await (await get(r, '/api/front-door/wikis', bob)).json()) as {
      wikis: unknown[];
    };
    expect(bobList.wikis).toEqual([]);
  });
});

describe('a person whose access the host cannot confirm', () => {
  it('gets the same answer as for an address that is no wiki while the host is down', async () => {
    const r = await rig();
    r.levels.bob = { a: 'none' };
    const bob = await signIn(r, 'bob');
    r.bot.answer = 'unreachable';
    r.advance(ACCESS_TTL_MS + 1);

    const page = await get(r, '/w/github/team/a/', bob, { accept: 'text/html' });
    const none = await get(r, '/w/github/team/zz/', bob, { accept: 'text/html' });
    expect(page.status).toBe(404);
    expect(await page.text()).toBe(await none.text());
    const api = await get(r, '/w/github/team/a/api/gitquire/repository', bob);
    expect(api.status).toBe(404);
    expect(await api.json()).toEqual(await (await get(r, '/w/github/team/zz/api/x', bob)).json());

    const alice = await signIn(r, 'alice');
    r.advance(ACCESS_TTL_MS + 1);
    expect((await get(r, '/w/github/team/a/', alice)).status).toBe(200);
  });
});

describe('wiki list and Add a wiki pages', () => {
  let r: Rig;
  beforeEach(async () => {
    r = await rig();
  });

  const postForm = (
    path: string,
    cookie: string,
    fields: Record<string, string>,
    origin = r.base,
  ) =>
    httpFetch(`${r.base}${path}`, {
      method: 'POST',
      headers: {
        cookie,
        origin,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(fields).toString(),
    });

  it('lists only the wikis a person may open, and why a wiki is disconnected only to its admins', async () => {
    const alice = await signIn(r, 'alice');
    const bob = await signIn(r, 'bob');
    r.table.disconnect('github-1', 'removed');
    const mine = await (await get(r, '/', alice, { accept: 'text/html' })).text();
    expect(mine).toContain(
      '<li data-wiki="github-1"><div class="card off"><span class="name"><span class="owner">github/team/</span>a</span><span class="meta"><span class="warn">disconnected</span><span class="chip">admin</span></span>',
    );
    expect(mine).toContain('GitQuire no longer has access to this repository');
    expect(mine).toContain('<a class="card" href="/w/github/team/b/">');
    expect(mine).toContain('<a class="card add" href="/add-wiki">');
    expect(mine).toContain('<p>Signed in as alice.</p><p>This server hosts wikis from team.</p>');
    const his = await (await get(r, '/', bob, { accept: 'text/html' })).text();
    expect(his).toContain('You have no wikis on this server yet.');
    expect(his).not.toContain('team/a');
    expect(his).not.toContain('team/b');
  });

  it('opens the only wiki a person has straight away, and lists it at /?all', async () => {
    const bob = await signIn(r, 'bob');
    const home = await get(r, '/', bob, { accept: 'text/html' });
    expect([home.status, home.headers.get('location')]).toEqual([302, '/w/github/team/a/']);
    const all = await get(r, '/?all', bob, { accept: 'text/html' });
    expect(all.status).toBe(200);
    expect(await all.text()).toContain('<a class="card" href="/w/github/team/a/">');
    const alice = await signIn(r, 'alice');
    expect((await get(r, '/', alice, { accept: 'text/html' })).status).toBe(200);
  });

  it('keeps /?all across sign-in', async () => {
    const out = await get(r, '/?all', '', { accept: 'text/html' });
    expect(out.status).toBe(302);
    expect(out.headers.get('location')).toContain(`next=${encodeURIComponent('/?all')}`);
  });

  it('shows the list instead of opening the one wiki when it is disconnected', async () => {
    r.table.disconnect('github-2', 'removed');
    r.levels.alice = { a: 'none', b: 'admin' };
    const alice = await signIn(r, 'alice');
    const home = await get(r, '/', alice, { accept: 'text/html' });
    expect(home.status).toBe(200);
    expect(await home.text()).toContain('<span class="warn">disconnected</span>');
  });

  it('asks the host again before showing Add a wiki, then lists the repos the person administers', async () => {
    const plain = await signIn(r, 'alice');
    const first = await get(r, '/add-wiki', plain, { accept: 'text/html' });
    expect(first.status).toBe(302);
    expect(first.headers.get('location')).toBe('/auth/github/add-wiki?next=%2Fadd-wiki');
    const session = await signIn(r, 'alice', '/auth/github/add-wiki?next=%2Fadd-wiki');
    const page = await (await get(r, '/add-wiki', session, { accept: 'text/html' })).text();
    expect(page).toContain(
      '<tr data-repo="1"><td><code>team/a</code></td><td><a href="/w/github/team/a/">',
    );
    expect(page).toContain(
      '<input type="hidden" name="id" value="3"><button type="submit">Make this a wiki</button>',
    );
    expect(page).not.toContain('other/d');
    expect(page).toContain('href="https://github.com/apps/gq/installations/new"');
    expect(page).toContain('This server hosts wikis from team.');
    expect((await postForm('/add-wiki', session, { id: '3' }, 'https://evil.example')).status).toBe(
      403,
    );
    const refused = await postForm('/add-wiki', session, { id: '4' });
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain('role="alert"');
    const made = await postForm('/add-wiki', session, { id: '3' });
    expect(made.status).toBe(303);
    expect(made.headers.get('location')).toBe('/w/github/team/c/');
    expect(r.table.byKey('github-3')).toMatchObject({ state: 'on', addedBy: 'alice' });
  });

  it('lets a server administrator remove a disconnected wiki, keeping its files, which frees its name', async () => {
    const session = await signIn(r, 'alice', '/auth/github/add-wiki?next=%2Fadd-wiki');
    r.table.rename('github-1', { owner: 'team', name: 'c' });
    r.gone.add(1);
    expect((await postForm('/add-wiki', session, { id: '3' })).status).toBe(409);
    mkdirSync(join(r.data, 'wikis', 'github-1'), { recursive: true });
    writeFileSync(join(r.data, 'wikis', 'github-1', 'unpushed.md'), 'kept');

    const list = await (await get(r, '/', session, { accept: 'text/html' })).text();
    expect(list).toContain('Remove the wiki');
    expect((await postForm('/add-wiki/remove', session, { key: 'github-1' })).status).toBe(400);
    const removed = await postForm('/add-wiki/remove', session, {
      key: 'github-1',
      confirm: 'yes',
    });
    expect(removed.status).toBe(303);
    expect(r.table.byKey('github-1')).toBeUndefined();
    expect(r.forgotten).toEqual(['github-1']);
    expect(existsSync(join(r.data, 'wikis', 'github-1'))).toBe(false);
    const kept = readdirSync(join(r.data, 'wikis-removed'));
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatch(/^github-1-/);
    expect(readFileSync(join(r.data, 'wikis-removed', kept[0] ?? '', 'unpushed.md'), 'utf8')).toBe(
      'kept',
    );

    expect((await postForm('/add-wiki', session, { id: '3' })).status).toBe(303);
    expect(r.table.byKey('github-3')).toMatchObject({ name: 'c', state: 'on' });
  });

  it('removes only disconnected wikis, and only for server administrators', async () => {
    const alice = await signIn(r, 'alice');
    const connected = await postForm('/add-wiki/remove', alice, {
      key: 'github-1',
      confirm: 'yes',
    });
    expect(connected.status).toBe(409);
    expect(r.table.byKey('github-1')).toBeDefined();

    r.table.disconnect('github-2', 'gone');
    r.levels.bob = { a: 'admin', b: 'admin' };
    const bob = await signIn(r, 'bob');
    const asBob = await postForm('/add-wiki/remove', bob, { key: 'github-2', confirm: 'yes' });
    const unknown = await postForm('/add-wiki/remove', bob, { key: 'github-99', confirm: 'yes' });
    expect(asBob.status).toBe(404);
    expect(await asBob.text()).toBe(await unknown.text());
    expect(r.table.byKey('github-2')).toBeDefined();
    expect(await (await get(r, '/', bob, { accept: 'text/html' })).text()).not.toContain(
      'Remove the wiki',
    );
  });

  it('adds a repository whose name a renamed wiki still has, once the host gives that wiki its new name', async () => {
    const session = await signIn(r, 'alice', '/auth/github/add-wiki?next=%2Fadd-wiki');
    r.table.rename('github-1', { owner: 'team', name: 'c' });
    const added = await postForm('/add-wiki', session, { id: '3' });
    expect(added.status).toBe(303);
    expect(r.table.byKey('github-1')).toMatchObject({ name: 'a' });
    expect(r.table.byKey('github-3')).toMatchObject({ name: 'c', state: 'on' });
  });

  it('refuses a name a wiki still has while the host cannot name it, and says why when its repository is gone', async () => {
    const session = await signIn(r, 'alice', '/auth/github/add-wiki?next=%2Fadd-wiki');
    r.table.rename('github-1', { owner: 'team', name: 'c' });
    r.gone.add(1);
    const refused = await postForm('/add-wiki', session, { id: '3' });
    expect(refused.status).toBe(409);
    expect(r.table.byKey('github-1')).toMatchObject({ state: 'disconnected', reason: 'gone' });
    expect(await refused.text()).toContain(
      'The wiki of a repository that no longer exists on GitHub still has the name team/c',
    );
    expect(r.table.byKey('github-3')).toBeUndefined();
  });

  it('answers an address that is no wiki, and a wiki without access, with the same page pointing to Add a wiki', async () => {
    const bob = await signIn(r, 'bob');
    const unknown = await get(r, '/w/github/team/zzz/', bob, { accept: 'text/html' });
    const hidden = await get(r, '/w/github/team/b/', bob, { accept: 'text/html' });
    const page = await unknown.text();
    expect(unknown.status).toBe(404);
    expect(hidden.status).toBe(404);
    expect(await hidden.text()).toBe(page);
    expect(page).toContain('can make it one at <a href="/add-wiki">Add a wiki</a>');
    expect(page).toContain('This server hosts wikis from team.');
  });

  it('lists the wikis with the Add a wiki page address for the app menu', async () => {
    const session = await signIn(r, 'alice');
    expect(await (await get(r, '/api/front-door/wikis', session)).json()).toMatchObject({
      addWikiPage: '/add-wiki',
      hosts: 'This server hosts wikis from team.',
    });
  });
});

function mentionPage(threadId: string, mentioned: string[]): string {
  const comment = normalizeCommentTimes({
    id: `${threadId}-1`,
    author: { id: 'github-99', login: 'carol' },
    createdAt: '2026-11-20T09:00:00.000Z',
    body: `Please look, ${mentioned.map((login) => `@${login}`).join(' ')}`,
    mentions: mentioned,
  });
  return writeCommentThreads('The quarterly numbers look good.\n', [
    { id: threadId, anchor: { exact: 'quarterly numbers' }, resolved: false, comments: [comment] },
  ]);
}

describe('mention counts across wikis', () => {
  it("counts a person's unread mentions only in wikis they may open", async () => {
    const r = await rig();
    const a = wikiDir(r.data, { key: 'github-1' });
    const b = wikiDir(r.data, { key: 'github-2' });
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    writeFileSync(join(a, 'one.md'), mentionPage('c-1', ['alice', 'bob']));
    writeFileSync(join(b, 'two.md'), mentionPage('c-2', ['alice', 'bob']));
    writeFileSync(join(b, 'three.md'), mentionPage('c-3', ['bob']));
    const alice = await signIn(r, 'alice');
    const bob = await signIn(r, 'bob');
    const hers = (await (await get(r, '/api/front-door/wikis', alice)).json()) as {
      unread: number;
      wikis: Array<{ key: string; unread?: number }>;
    };
    expect(hers.unread).toBe(2);
    expect(hers.wikis.map((w) => [w.key, w.unread])).toEqual([
      ['github-1', 1],
      ['github-2', 1],
    ]);
    const his = (await (await get(r, '/api/front-door/wikis', bob)).json()) as typeof hers;
    expect(his).toMatchObject({ unread: 1, wikis: [{ key: 'github-1', unread: 1 }] });
    expect(JSON.stringify(his)).not.toContain('github-2');
    const page = await (await get(r, '/?all', bob, { accept: 'text/html' })).text();
    expect(page).toContain('data-unread="1">1 unread mention</strong>');
    expect(page).not.toContain('team/b');
    r.table.disconnect('github-2', 'removed');
    const later = (await (await get(r, '/api/front-door/wikis', alice)).json()) as typeof hers;
    expect(later.unread).toBe(1);
    expect(later.wikis.find((w) => w.key === 'github-2')?.unread).toBeUndefined();
  });
});

describe('front door on Forgejo', () => {
  it('names the person by the host it holds, not by the process-wide host (S9)', async () => {
    const r = await rig({ host: 'forgejo' });
    const alice = await signIn(r, 'alice');
    const me = await (await get(r, '/auth/me', alice)).json();
    expect(me).toMatchObject({ login: 'alice', principalId: 'forgejo-11' });
  });

  it('explains on Add a wiki that the bot must be repo admin and a server administrator enters the token', async () => {
    const r = await rig({ host: 'forgejo' });
    const alice = await signIn(r, 'alice', '/auth/forgejo/add-wiki?next=%2Fadd-wiki');
    const page = await (await get(r, '/add-wiki', alice, { accept: 'text/html' })).text();
    expect(page).toContain('<strong>@gq-bot</strong>');
    expect(page).toContain('make that account an administrator of the repository');
    expect(page).toContain('a server administrator signs in to');
    expect(page).toContain(
      'with the <code>write:repository</code> and <code>write:issue</code> permissions',
    );
    expect(page).toContain('<input type="password" name="token"');
    const bob = await signIn(r, 'bob', '/auth/forgejo/add-wiki?next=%2Fadd-wiki');
    const his = await (await get(r, '/add-wiki', bob, { accept: 'text/html' })).text();
    expect(his).toContain('A server administrator can add it.');
    expect(his).toContain('only server administrators add wikis');
    expect(his).not.toContain('name="token"');
    const form = (cookie: string, fields: Record<string, string>, path = '/add-wiki') =>
      httpFetch(`${r.base}${path}`, {
        method: 'POST',
        headers: { cookie, origin: r.base, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields).toString(),
      });
    expect((await form(bob, { id: '3', token: 'good' })).status).toBe(403);
    expect((await form(alice, { id: '3', token: 'wrong' })).status).toBe(400);
    expect((await form(alice, { id: '3', token: 'good' })).headers.get('location')).toBe(
      '/w/forgejo/team/c/',
    );
    r.table.disconnect('forgejo-1', 'token');
    const home = await (await get(r, '/', alice, { accept: 'text/html' })).text();
    expect(home).toContain('action="/add-wiki/token"');
    const asBob = await form(bob, { key: 'forgejo-1', token: 'good' }, '/add-wiki/token');
    const unknownAsBob = await form(bob, { key: 'forgejo-99', token: 'good' }, '/add-wiki/token');
    expect(asBob.status).toBe(404);
    expect(await asBob.text()).toBe(await unknownAsBob.text());
    const put = (key: string) =>
      httpFetch(`${r.base}/api/front-door/wikis/${key}/token`, {
        method: 'PUT',
        headers: { cookie: bob, origin: r.base, 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'good' }),
      });
    const known = await put('forgejo-1');
    const unknown = await put('forgejo-99');
    expect([known.status, await known.text()]).toEqual([unknown.status, await unknown.text()]);
    const saved = await form(alice, { key: 'forgejo-1', token: 'good' }, '/add-wiki/token');
    expect(saved.status).toBe(303);
  });

  it('keeps the list of repositories 30 minutes, then carries the entered token through a new sign-in', async () => {
    const r = await rig({ host: 'forgejo' });
    const alice = await signIn(r, 'alice', '/auth/forgejo/add-wiki?next=%2Fadd-wiki');
    const page = await (await get(r, '/add-wiki', alice, { accept: 'text/html' })).text();
    expect(page).toContain('GitQuire keeps this list for 30 minutes');
    r.advance(29 * 60 * 1000);
    expect((await get(r, '/add-wiki', alice, { accept: 'text/html' })).status).toBe(200);

    r.advance(2 * 60 * 1000);
    const sent = await httpFetch(`${r.base}/add-wiki`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        cookie: alice,
        origin: r.base,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ id: '3', token: 'good' }).toString(),
    });
    expect(sent.status).toBe(302);
    expect(sent.headers.get('location')).toBe('/auth/forgejo/add-wiki?next=%2Fadd-wiki');
    expect(r.table.byKey('forgejo-3')).toBeUndefined();

    const again = await get(r, '/auth/forgejo/add-wiki?next=%2Fadd-wiki', alice);
    const state = cookiesOf(again).find((c) => c.startsWith('gq_oauth_state='));
    const back = await httpFetch(`${r.base}/auth/forgejo/callback?code=alice&state=state-1`, {
      redirect: 'manual',
      headers: { cookie: state ?? '' },
    });
    expect(back.headers.get('location')).toBe('/add-wiki');
    const fresh = cookiesOf(back).find((c) => c.startsWith('gq_session=')) ?? '';
    const done = await get(r, '/add-wiki', fresh, { accept: 'text/html' });
    expect(done.status).toBe(303);
    expect(done.headers.get('location')).toBe('/w/forgejo/team/c/');
    expect(r.table.byKey('forgejo-3')).toMatchObject({ state: 'on', addedBy: 'alice' });
    const after = await (await get(r, '/add-wiki', fresh, { accept: 'text/html' })).text();
    expect(after).not.toContain('role="status"');
  });

  it('says why it asked the host again when the list had expired', async () => {
    const r = await rig({ host: 'forgejo' });
    const alice = await signIn(r, 'alice', '/auth/forgejo/add-wiki?next=%2Fadd-wiki');
    r.advance(31 * 60 * 1000);
    expect((await get(r, '/add-wiki', alice, { accept: 'text/html' })).status).toBe(302);
    const fresh = await signIn(r, 'alice', '/auth/forgejo/add-wiki?next=%2Fadd-wiki');
    const page = await (await get(r, '/add-wiki', fresh, { accept: 'text/html' })).text();
    expect(page).toContain('again for your repositories: the list is kept for 30 minutes.');
    expect(page).not.toContain('carried over');
  });

  it('lets only a server administrator add a wiki, with a token that works for the repository (F10)', async () => {
    const r = await rig({ host: 'forgejo' });
    const session = await signIn(r, 'alice', '/auth/forgejo/add-wiki?next=%2F');
    const post = (body: unknown) =>
      httpFetch(`${r.base}/api/front-door/wikis`, {
        method: 'POST',
        headers: { cookie: session, origin: r.base, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const missing = await post({ id: 3 });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({
      error: 'token-required',
      message:
        "Enter a token of GitQuire's account limited to this repository, with write:repository and write:issue.",
    });
    expect((await post({ id: 3, token: 'bot' })).status).toBe(400);
    expect(await (await post({ id: 3, token: 'wrong' })).json()).toMatchObject({
      error: 'token-refused',
    });
    expect((await post({ id: 3, token: 'good' })).status).toBe(201);
    const bob = await signIn(r, 'bob', '/auth/forgejo/add-wiki?next=%2F');
    const answer = (await (await get(r, '/api/front-door/addable', bob)).json()) as {
      canAdd: boolean;
    };
    expect(answer.canAdd).toBe(false);
  });
});

describe('personal settings at the front door', () => {
  it('keeps one set of settings per account for all its wikis, also from a draft (P6, P12)', async () => {
    const { createPersonRoutes, settingsRoutes } = await import('../people/person-routes.ts');
    const { personSettings } = await import('../people/settings.ts');
    const { createPeopleStore } = await import('../people/store.ts');
    const data = tempDir();
    const store = createPeopleStore(join(data, 'people'));
    let base = '';
    const r = await rig({
      personRoutes: createPersonRoutes({
        routes: [settingsRoutes(personSettings(store))],
        sameOrigin: (req) => req.headers.origin === undefined || req.headers.origin === base,
        log: silentLog,
      }),
    });
    base = r.base;
    const alice = await signIn(r, 'alice');
    const put = await httpFetch(`${r.base}/w/github/team/a/api/gitquire/me/settings`, {
      method: 'PUT',
      redirect: 'manual',
      headers: { cookie: alice, origin: r.base, 'content-type': 'application/json' },
      body: JSON.stringify({ yaml: 'editor:\n  spellcheck: false\n' }),
    });
    expect(put.status).toBe(200);
    const inB = await get(r, '/w/github/team/b/api/gitquire/me/settings', alice);
    expect(await inB.json()).toEqual({
      personal: true,
      login: 'alice',
      yaml: 'editor:\n  spellcheck: false\n',
    });
    const mode = await httpFetch(`${r.base}/w/github/team/b/api/gitquire/drafts/agent-mode`, {
      method: 'PUT',
      redirect: 'manual',
      headers: {
        cookie: `${alice}; gq_view_github-2=d1`,
        origin: r.base,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ mode: 'draft' }),
    });
    expect(await mode.json()).toEqual({ mode: 'draft' });
    expect(
      await (await get(r, '/w/github/team/a/api/gitquire/drafts/agent-mode', alice)).json(),
    ).toEqual({
      mode: 'draft',
    });
    const forged = await httpFetch(`${r.base}/w/github/team/a/api/gitquire/me/settings`, {
      method: 'PUT',
      redirect: 'manual',
      headers: {
        cookie: alice,
        origin: 'https://evil.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ yaml: 'x: 1\n' }),
    });
    expect(forged.status).toBe(403);
    expect(r.processes.isRunning('github-1')).toBe(false);
    expect(store.people()).toEqual(['github-11']);
  });
});

describe('app files served by the front door', () => {
  let r: Rig;
  beforeEach(async () => {
    const app = tempDir();
    mkdirSync(join(app, 'assets'), { recursive: true });
    writeFileSync(
      join(app, 'index.html'),
      '<!doctype html><html><head><script>window.__x = 1;</script></head><body>GitQuire</body></html>',
    );
    writeFileSync(join(app, 'assets', 'index-AbCdEf12.js'), 'console.log(1);');
    writeFileSync(join(app, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    r = await rig({ appFiles: createAppFiles(app) });
  });

  it('serves the app files of any wiki address and at the root without naming a wiki, signed out too', async () => {
    for (const path of [
      '/w/github/team/a/assets/index-AbCdEf12.js',
      '/w/github/nobody/nothing/assets/index-AbCdEf12.js',
      '/assets/index-AbCdEf12.js',
      '/w/github/team/a/favicon.svg',
    ]) {
      const answer = await get(r, path, '');
      expect(answer.status, path).toBe(200);
      const text = await answer.text();
      expect(text, path).not.toContain('team');
      expect(answer.headers.get('set-cookie'), path).toBeNull();
      expect(JSON.stringify(answer.headers), path).not.toContain('team/a');
    }
    expect(r.processes.isRunning('github-1')).toBe(false);
    const page = await get(r, '/w/github/team/a/', '', { accept: 'text/html' });
    expect(page.status).toBe(302);
    expect(page.headers.get('location')).toContain('/auth/github/login');
  });

  it('serves index.html after the access check and wakes the wiki without waiting for it', async () => {
    const session = await signIn(r, 'alice');
    const touch = vi.spyOn(r.processes, 'touch');
    const index = await get(r, '/w/github/team/a/', session);
    expect(index.status).toBe(200);
    expect(await index.text()).toContain('GitQuire');
    expect(touch).toHaveBeenCalledWith('github-1');
    expect(index.headers.get('cache-control')).toBe('no-cache');
    expect(index.headers.get('content-security-policy')).toContain("script-src 'self'");
    await expect.poll(() => r.processes.isRunning('github-1')).toBe(true);
    const script = await get(r, '/w/github/team/a/assets/index-AbCdEf12.js', session);
    expect(script.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');

    const api = (await (await get(r, '/w/github/team/a/api/x', session)).json()) as { url: string };
    expect(api.url).toBe('/api/x');
    expect(r.processes.isRunning('github-1')).toBe(true);
  });

  it('still keeps a person out of a wiki they cannot open, with the same answer as an unknown address', async () => {
    const session = await signIn(r, 'bob');
    const refused = await get(r, '/w/github/team/b/', session, { accept: 'text/html' });
    const unknown = await get(r, '/w/github/team/zzz/', session, { accept: 'text/html' });
    expect(refused.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await refused.text()).toBe(await unknown.text());
    expect(r.processes.isRunning('github-2')).toBe(false);
  });

  it('leaves a disconnected wiki to its explanation page', async () => {
    const session = await signIn(r, 'alice');
    r.table.disconnect('github-1', 'refused:removed');
    const page = await get(r, '/w/github/team/a/', session, { accept: 'text/html' });
    expect(page.status).not.toBe(200);
    expect(await page.text()).not.toContain('GitQuire</body>');
  });

  it('leaves draft opening and other wiki pages to the wiki', async () => {
    const session = await signIn(r, 'alice');
    const opening = (await (await get(r, '/w/github/team/a/?draft=d1', session)).json()) as {
      url: string;
    };
    expect(opening.url).toBe('/?draft=d1');
    const inDraft = (await (
      await get(r, '/w/github/team/a/', `${session}; gq_view_github-1=d1`)
    ).json()) as { url: string; headers: Record<string, string> };
    expect(inDraft.url).toBe('/');
    expect(inDraft.headers['x-gitquire-view']).toBe('d1');
    const page = (await (await get(r, '/w/github/team/a/docs/page', session)).json()) as {
      url: string;
    };
    expect(page.url).toBe('/docs/page');
  });
});
