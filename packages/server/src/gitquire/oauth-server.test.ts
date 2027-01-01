import { mkdtempSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { AccessVerdict } from './agent-access.ts';
import { type AgentTokenStore, createAgentTokenStore } from './agent-tokens.ts';
import type { AgentWikis } from './agent-wikis.ts';
import type { ReadClientMetadata } from './client-metadata.ts';
import {
  createOAuthServer,
  isAllowedRedirectUri,
  isMetadataDocumentClientId,
  type OAuthServer,
  pkceChallenge,
} from './oauth-server.ts';

const SECRET = 'y'.repeat(40);
const NOW = Date.UTC(2026, 10, 11, 12, 0, 0);
const EXTERNAL = 'https://wiki.example.com';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const CIMD = 'https://claude.ai/oauth/claude-code-client-metadata';
const VERIFIER = 'v'.repeat(50);
const HOST = { label: 'GitHub', signInPath: '/auth/github/login' };
const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
const ALICE = { id: 42, login: 'alice', name: 'Alice A', avatarUrl: 'https://a/42' };
const BOB = { id: 43, login: 'bob', name: 'Bob B', avatarUrl: 'https://a/43' };

interface FakeResponse {
  status: number | undefined;
  headers: Record<string, unknown>;
  body: string;
  done: Promise<void>;
  res: ServerResponse;
}

function fakeResponse(): FakeResponse {
  const { promise: done, resolve } = Promise.withResolvers<void>();
  const state = { status: undefined, headers: {}, body: '', done } as unknown as FakeResponse;
  const res = {
    headersSent: false,
    writableEnded: false,
    writeHead(status: number, headers: Record<string, unknown>) {
      state.status = status;
      state.headers = headers;
      res.headersSent = true;
      return res;
    },
    end(chunk?: string) {
      if (chunk !== undefined) state.body += chunk;
      res.writableEnded = true;
      resolve();
      return res;
    },
  };
  state.res = res as unknown as ServerResponse;
  return state;
}

function fakeRequest(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): IncomingMessage {
  const stream = Readable.from(init.body === undefined ? [] : [Buffer.from(init.body)]);
  return Object.assign(stream, {
    url,
    method: init.method ?? 'GET',
    headers: init.headers ?? {},
  }) as unknown as IncomingMessage;
}

const WIKIS: AgentWikis = {
  openTo: async () => [
    { key: 'github-1', name: 'github/team/a' },
    { key: 'github-2', name: 'github/team/b' },
  ],
  exists: (key) => ['github-1', 'github-2', 'github-3'].includes(key),
};

const cookie = 'gq_session=alice';
const bobCookie = 'gq_session=bob';
const PEOPLE = new Map([
  [cookie, ALICE],
  [bobCookie, BOB],
]);

const readClientMetadata: ReadClientMetadata = async (url) => {
  if (String(url) !== CIMD) throw new Error('not found');
  return JSON.stringify({ client_id: CIMD, client_name: 'Claude', redirect_uris: [CALLBACK] });
};

interface Gate {
  handleRequest: (req: IncomingMessage, res: ServerResponse) => boolean;
}

function setup(options: { access?: AccessVerdict; readClientMetadata?: ReadClientMetadata } = {}): {
  store: AgentTokenStore;
  gate: Gate;
  oauth: OAuthServer;
} {
  const file = join(mkdtempSync(join(tmpdir(), 'gq-oauth-')), 'tokens.json');
  const store = createAgentTokenStore({ file, log: silentLog, now: () => NOW });
  const oauth = createOAuthServer({
    hostKey: 'github',
    host: HOST,
    agentsPagePath: '/auth/github/agents',
    externalUrl: new URL(EXTERNAL),
    secret: SECRET,
    store,
    log: silentLog,
    wikis: WIKIS,
    sessionUser: (req) => PEOPLE.get(req.headers.cookie ?? ''),
    checkAccess: async () => options.access ?? 'allowed',
    readClientMetadata: options.readClientMetadata ?? readClientMetadata,
    now: () => NOW,
  });
  const gate: Gate = {
    handleRequest: (req, res) => {
      const url = new URL(req.url ?? '/', EXTERNAL);
      return oauth.handle(req, res, url.pathname, url.search);
    },
  };
  return { store, gate, oauth };
}

async function send(
  gate: Gate,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<FakeResponse> {
  const res = fakeResponse();
  const handled = gate.handleRequest(fakeRequest(url, init), res.res);
  if (!handled) throw new Error(`gate passed ${url} through`);
  await res.done;
  return res;
}

function authorizeQuery(clientId: string, address = ''): string {
  return new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: pkceChallenge(VERIFIER),
    code_challenge_method: 'S256',
    state: 'xyz',
    resource: `${EXTERNAL}/mcp/github${address}`,
  }).toString();
}

const ALL_WIKIS = [['wikis', 'all']];
const ONLY_FIRST = [
  ['wikis', 'only'],
  ['shown', 'github-1,github-2'],
  ['wiki', 'github-1'],
];

async function decide(
  gate: Gate,
  clientId: string,
  choice: string[][],
  decision: 'allow' | 'deny' = 'allow',
  address = '',
): Promise<FakeResponse> {
  const consent = await send(gate, `/oauth/github/authorize?${authorizeQuery(clientId, address)}`, {
    headers: { cookie },
  });
  expect(consent.status).toBe(200);
  const csrf = /name="csrf" value="([^"]+)"/.exec(consent.body)?.[1] ?? '';
  const form = new URLSearchParams(authorizeQuery(clientId, address));
  form.set('csrf', csrf);
  form.set('decision', decision);
  for (const [name, value] of choice) form.append(name ?? '', value ?? '');
  return send(gate, '/oauth/github/authorize', {
    method: 'POST',
    headers: { cookie, origin: EXTERNAL, 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
}

async function approve(gate: Gate, clientId: string, choice = ALL_WIKIS, address = '') {
  const approved = await decide(gate, clientId, choice, 'allow', address);
  expect(approved.status).toBe(302);
  return new URL(String(approved.headers.Location));
}

async function exchange(gate: Gate, fields: Record<string, string>): Promise<FakeResponse> {
  return send(gate, '/oauth/github/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
}

describe('OAuth discovery', () => {
  it('points /mcp/github callers at the protected-resource metadata', async () => {
    const { gate, oauth } = setup();
    expect(oauth.wwwAuthenticate()).toBe(
      `Bearer resource_metadata="${EXTERNAL}/.well-known/oauth-protected-resource/mcp/github"`,
    );
    const resource = JSON.parse(
      (await send(gate, '/.well-known/oauth-protected-resource/mcp/github')).body,
    );
    expect(resource).toMatchObject({
      resource: `${EXTERNAL}/mcp/github`,
      authorization_servers: [`${EXTERNAL}/oauth/github`],
    });
    const server = JSON.parse(
      (await send(gate, '/.well-known/oauth-authorization-server/oauth/github')).body,
    );
    expect(server).toMatchObject({
      issuer: `${EXTERNAL}/oauth/github`,
      token_endpoint: `${EXTERNAL}/oauth/github/token`,
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
    });
  });

  it('answers nothing for the unkeyed addresses of the retired single wiki', () => {
    const { gate } = setup();
    for (const path of [
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-protected-resource/mcp',
      '/oauth/authorize',
      '/oauth/token',
    ]) {
      expect(gate.handleRequest(fakeRequest(path), fakeResponse().res)).toBe(false);
    }
  });
});

describe('OAuth sign-in for connectors', () => {
  it('runs the full flow with a metadata-document client', async () => {
    const { store, gate } = setup();
    const back = await approve(gate, CIMD);
    expect(back.origin + back.pathname).toBe(CALLBACK);
    expect(back.searchParams.get('state')).toBe('xyz');
    expect(back.searchParams.get('iss')).toBe(`${EXTERNAL}/oauth/github`);
    const code = back.searchParams.get('code') ?? '';

    const tokens = await exchange(gate, {
      grant_type: 'authorization_code',
      code,
      client_id: CIMD,
      redirect_uri: CALLBACK,
      code_verifier: VERIFIER,
    });
    expect(tokens.status).toBe(200);
    const body = JSON.parse(tokens.body) as Record<string, string>;
    expect(body.token_type).toBe('Bearer');
    expect(store.verify(body.access_token ?? '')).toMatchObject({
      kind: 'connector',
      label: 'Claude',
      owner: { login: 'alice' },
    });

    const reused = await exchange(gate, {
      grant_type: 'authorization_code',
      code,
      client_id: CIMD,
      code_verifier: VERIFIER,
    });
    expect(JSON.parse(reused.body).error).toBe('invalid_grant');

    const refreshed = await exchange(gate, {
      grant_type: 'refresh_token',
      refresh_token: body.refresh_token ?? '',
      client_id: CIMD,
    });
    expect(refreshed.status).toBe(200);
    const next = JSON.parse(refreshed.body) as Record<string, string>;
    expect(store.verify(next.access_token ?? '')?.owner.login).toBe('alice');
    expect(store.verify(body.access_token ?? '')).toBeUndefined();
  });

  async function connected(
    gate: Gate,
    choice: string[][],
    address = '',
  ): Promise<Record<string, string>> {
    const code = (await approve(gate, CIMD, choice, address)).searchParams.get('code') ?? '';
    const tokens = await exchange(gate, {
      grant_type: 'authorization_code',
      code,
      client_id: CIMD,
      code_verifier: VERIFIER,
    });
    expect(tokens.status).toBe(200);
    return JSON.parse(tokens.body) as Record<string, string>;
  }

  it('keeps the wikis chosen on the consent page on the connector, also when it renews', async () => {
    const { store, gate } = setup();
    const first = await connected(gate, ONLY_FIRST);
    expect(store.verify(first.access_token ?? '')?.wikis).toEqual(['github-1']);
    const renewed = await exchange(gate, {
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token ?? '',
      client_id: CIMD,
    });
    const next = JSON.parse(renewed.body) as Record<string, string>;
    expect(store.verify(next.access_token ?? '')?.wikis).toEqual(['github-1']);
  });

  it('offers the earlier choice again when the same app reconnects', async () => {
    const { gate } = setup();
    const url = `/oauth/github/authorize?${authorizeQuery(CIMD)}`;
    const before = (await send(gate, url, { headers: { cookie } })).body;
    expect(before).toMatch(/value="all" checked/);
    await connected(gate, ONLY_FIRST);
    const after = (await send(gate, url, { headers: { cookie } })).body;
    expect(after).toMatch(/value="only" checked/);
    expect(after).toMatch(/value="github-1" checked/);
    expect(after).not.toMatch(/value="github-2" checked/);
  });

  it('keeps one connection per named address, each with its own wikis', async () => {
    const { store, gate } = setup();
    const plain = await connected(gate, ALL_WIKIS);
    const work = await connected(gate, ONLY_FIRST, '/work');
    expect(store.verify(plain.access_token ?? '')?.address).toBeUndefined();
    expect(store.verify(plain.access_token ?? '')?.wikis).toBeUndefined();
    expect(store.verify(work.access_token ?? '')).toMatchObject({
      address: 'work',
      wikis: ['github-1'],
    });
    await connected(gate, ONLY_FIRST, '/work');
    expect(store.verify(work.access_token ?? '')).toBeUndefined();
    expect(store.verify(plain.access_token ?? '')).toBeDefined();
    expect(store.list()).toHaveLength(2);
  });

  it('starts a new named address with "Only these", and says which one it is', async () => {
    const { gate } = setup();
    const page = async () =>
      (
        await send(gate, `/oauth/github/authorize?${authorizeQuery(CIMD, '/work')}`, {
          headers: { cookie },
        })
      ).body;
    expect(await page()).toMatch(/value="only" checked/);
    expect(await page()).toContain('<strong>work</strong>');
    await connected(gate, ALL_WIKIS, '/work');
    expect(await page()).toMatch(/value="all" checked/);
  });

  it('describes each named address and refuses an invalid one', async () => {
    const { gate, oauth } = setup();
    const metadata = '/.well-known/oauth-protected-resource/mcp/github';
    expect(JSON.parse((await send(gate, `${metadata}/work`)).body)).toMatchObject({
      resource: `${EXTERNAL}/mcp/github/work`,
      authorization_servers: [`${EXTERNAL}/oauth/github`],
    });
    expect(oauth.wwwAuthenticate('work')).toContain(`${metadata}/work"`);
    expect(gate.handleRequest(fakeRequest(`${metadata}/Work`), fakeResponse().res)).toBe(false);
    for (const address of ['/Work', '/a/b', '/-a', 'x']) {
      const answer = await send(gate, `/oauth/github/authorize?${authorizeQuery(CIMD, address)}`, {
        headers: { cookie },
      });
      expect(answer.status).toBe(400);
    }
  });

  it('asks again when no wiki is chosen and when the choice is missing', async () => {
    const { store, gate } = setup();
    for (const choice of [[], [['wikis', 'only']]]) {
      const answer = await decide(gate, CIMD, choice);
      expect(answer.status).toBe(400);
      expect(answer.body).toContain('Choose at least one wiki');
      expect(answer.body).toContain('name="csrf"');
    }
    expect(store.list()).toEqual([]);
  });

  it('lets Cancel through without a choice', async () => {
    const { gate } = setup();
    const answer = await decide(gate, CIMD, [], 'deny');
    expect(answer.status).toBe(302);
    expect(String(answer.headers.Location)).toContain('error=access_denied');
  });

  it('does not take the answers of the form from the address of the request', async () => {
    const { gate } = setup();
    const page = await send(
      gate,
      `/oauth/github/authorize?${authorizeQuery(CIMD)}&wikis=all&shown=x&wiki=y&decision=allow&csrf=z`,
      { headers: { cookie } },
    );
    expect(page.status).toBe(200);
    for (const name of ['wikis', 'wiki', 'decision']) {
      expect(page.body).not.toContain(`type="hidden" name="${name}"`);
    }
    expect(page.body.match(/name="csrf"/g)).toHaveLength(1);
    expect(page.body.match(/name="shown"/g)).toHaveLength(1);
  });

  it('registers a client dynamically and accepts it', async () => {
    const { gate } = setup();
    const registered = await send(gate, '/oauth/github/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Cursor', redirect_uris: [CALLBACK] }),
    });
    expect(registered.status).toBe(201);
    const clientId = (JSON.parse(registered.body) as { client_id: string }).client_id;
    const back = await approve(gate, clientId);
    expect(back.searchParams.get('code')).toBeTruthy();
  });

  it('registers a confidential client like Le Chat and checks its secret', async () => {
    const { gate } = setup();
    const registered = await send(gate, '/oauth/github/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Mistral Le Chat',
        redirect_uris: [CALLBACK],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'client_secret_basic',
        scope: 'wiki',
      }),
    });
    expect(registered.status).toBe(201);
    const client = JSON.parse(registered.body) as Record<string, unknown>;
    expect(client.token_endpoint_auth_method).toBe('client_secret_basic');
    expect(client.client_secret_expires_at).toBe(0);
    const clientId = String(client.client_id);
    const clientSecret = String(client.client_secret);
    expect(clientSecret).toMatch(/^gqs_/);
    const basic = `Basic ${Buffer.from(
      `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`,
    ).toString('base64')}`;

    const back = await approve(gate, clientId);
    const fields = {
      grant_type: 'authorization_code',
      code: back.searchParams.get('code') ?? '',
      redirect_uri: CALLBACK,
      code_verifier: VERIFIER,
    };
    const withoutSecret = await exchange(gate, { ...fields, client_id: clientId });
    expect(withoutSecret.status).toBe(401);
    expect(JSON.parse(withoutSecret.body).error).toBe('invalid_client');
    const wrongSecret = await exchange(gate, {
      ...fields,
      client_id: clientId,
      client_secret: 'gqs_wrong',
    });
    expect(wrongSecret.status).toBe(401);

    const tokens = await send(gate, '/oauth/github/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basic },
      body: new URLSearchParams(fields).toString(),
    });
    expect(tokens.status).toBe(200);
    const body = JSON.parse(tokens.body) as Record<string, string>;

    const refreshed = await exchange(gate, {
      grant_type: 'refresh_token',
      refresh_token: body.refresh_token ?? '',
      client_id: clientId,
      client_secret: clientSecret,
    });
    expect(refreshed.status).toBe(200);
  });

  it('refuses an unknown token endpoint auth method', async () => {
    const { gate } = setup();
    const registered = await send(gate, '/oauth/github/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        redirect_uris: [CALLBACK],
        token_endpoint_auth_method: 'private_key_jwt',
      }),
    });
    expect(registered.status).toBe(400);
    expect(JSON.parse(registered.body).error).toBe('invalid_client_metadata');
  });

  it('refuses a wrong code verifier', async () => {
    const { gate } = setup();
    const back = await approve(gate, CIMD);
    const res = await exchange(gate, {
      grant_type: 'authorization_code',
      code: back.searchParams.get('code') ?? '',
      client_id: CIMD,
      code_verifier: 'w'.repeat(50),
    });
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body).error).toBe('invalid_grant');
  });

  it('refuses people who lost access to the repository', async () => {
    const { gate } = setup({ access: 'denied' });
    const back = await approve(gate, CIMD);
    const res = await exchange(gate, {
      grant_type: 'authorization_code',
      code: back.searchParams.get('code') ?? '',
      client_id: CIMD,
      code_verifier: VERIFIER,
    });
    expect(JSON.parse(res.body).error).toBe('invalid_grant');
  });

  it('refuses a new connection while access is unknown, but renews one', async () => {
    let verdict: AccessVerdict = 'unknown';
    const file = join(mkdtempSync(join(tmpdir(), 'gq-oauth-')), 'tokens.json');
    const store = createAgentTokenStore({ file, log: silentLog, now: () => NOW });
    const oauth = createOAuthServer({
      hostKey: 'github',
      host: HOST,
      agentsPagePath: '/auth/github/agents',
      externalUrl: new URL(EXTERNAL),
      secret: SECRET,
      store,
      log: silentLog,
      wikis: WIKIS,
      sessionUser: (req) => (req.headers.cookie === cookie ? ALICE : undefined),
      checkAccess: async () => verdict,
      readClientMetadata,
      now: () => NOW,
    });
    const gate: Gate = {
      handleRequest: (req, res) => {
        const url = new URL(req.url ?? '/', EXTERNAL);
        return oauth.handle(req, res, url.pathname, url.search);
      },
    };
    const code = async () => (await approve(gate, CIMD)).searchParams.get('code') ?? '';
    const refused = await exchange(gate, {
      grant_type: 'authorization_code',
      code: await code(),
      client_id: CIMD,
      code_verifier: VERIFIER,
    });
    expect(refused.status).toBe(503);
    expect(JSON.parse(refused.body).error).toBe('temporarily_unavailable');
    expect(store.list()).toEqual([]);

    verdict = 'allowed';
    const issued = await exchange(gate, {
      grant_type: 'authorization_code',
      code: await code(),
      client_id: CIMD,
      code_verifier: VERIFIER,
    });
    expect(issued.status).toBe(200);
    verdict = 'unknown';
    const renewed = await exchange(gate, {
      grant_type: 'refresh_token',
      refresh_token: JSON.parse(issued.body).refresh_token,
      client_id: CIMD,
    });
    expect(renewed.status).toBe(200);
  });

  it('sends signed-out people through GitHub sign-in first', async () => {
    const { gate } = setup();
    const res = await send(gate, `/oauth/github/authorize?${authorizeQuery(CIMD)}`);
    expect(res.status).toBe(302);
    const location = String(res.headers.Location);
    expect(location.startsWith('/auth/github/login?next=%2Foauth%2Fgithub%2Fauthorize')).toBe(true);
  });

  it('reads client metadata only for signed-in people, and only so often', async () => {
    let reads = 0;
    const { gate } = setup({
      readClientMetadata: async () => {
        reads += 1;
        throw new Error('unreachable');
      },
    });
    const open = (n: number, headers: Record<string, string>) =>
      send(
        gate,
        `/oauth/github/authorize?${authorizeQuery(`https://app${n}.example/client.json`)}`,
        { headers },
      );
    expect((await open(0, {})).status).toBe(302);
    const renewed = await exchange(gate, {
      grant_type: 'refresh_token',
      refresh_token: 'unknown',
      client_id: CIMD,
    });
    expect(renewed.status).toBe(400);
    expect(reads).toBe(0);
    for (let n = 0; n < 10; n += 1) expect((await open(n, { cookie })).status).toBe(400);
    expect((await open(10, { cookie })).status).toBe(429);
    expect(reads).toBe(10);
    expect((await open(10, { cookie: bobCookie })).status).toBe(400);
    expect(reads).toBe(11);
  });

  it('refuses an unregistered redirect URI without redirecting', async () => {
    const { gate } = setup();
    const query = new URLSearchParams(authorizeQuery(CIMD));
    query.set('redirect_uri', 'https://evil.example/callback');
    const res = await send(gate, `/oauth/github/authorize?${query}`, { headers: { cookie } });
    expect(res.status).toBe(400);
    expect(res.headers.Location).toBeUndefined();
  });

  it('honours Cancel on the consent page', async () => {
    const { gate } = setup();
    const consent = await send(gate, `/oauth/github/authorize?${authorizeQuery(CIMD)}`, {
      headers: { cookie },
    });
    const csrf = /name="csrf" value="([^"]+)"/.exec(consent.body)?.[1] ?? '';
    const form = new URLSearchParams(authorizeQuery(CIMD));
    form.set('csrf', csrf);
    form.set('decision', 'deny');
    const res = await send(gate, '/oauth/github/authorize', {
      method: 'POST',
      headers: { cookie, origin: EXTERNAL },
      body: form.toString(),
    });
    expect(new URL(String(res.headers.Location)).searchParams.get('error')).toBe('access_denied');
  });
});

describe('client checks', () => {
  it('accepts https and loopback redirect URIs only', () => {
    expect(isAllowedRedirectUri(CALLBACK)).toBe(true);
    expect(isAllowedRedirectUri('http://localhost:3334/callback')).toBe(true);
    expect(isAllowedRedirectUri('http://example.com/callback')).toBe(false);
    expect(isAllowedRedirectUri('javascript:alert(1)')).toBe(false);
  });

  it('only fetches metadata documents from https host names', () => {
    expect(isMetadataDocumentClientId(CIMD)).toBe(true);
    expect(isMetadataDocumentClientId('https://10.0.0.1/client.json')).toBe(false);
    expect(isMetadataDocumentClientId('https://localhost/client.json')).toBe(false);
    expect(isMetadataDocumentClientId('http://claude.ai/client.json')).toBe(false);
    expect(isMetadataDocumentClientId('gqc_abc')).toBe(false);
  });
});
