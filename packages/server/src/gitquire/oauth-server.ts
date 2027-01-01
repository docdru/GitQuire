import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { GateLogger, SessionUser } from './access-gate.ts';
import type { AccessVerdict } from './agent-access.ts';
import {
  ADDRESS_NAME_RULE,
  type AddressName,
  addressNameIn,
  addressPath,
} from './agent-address.ts';
import { type AgentTokenStore, cleanLabel, type IssuedConnectorTokens } from './agent-tokens.ts';
import {
  type AgentWikis,
  NO_WIKI_CHOSEN,
  readWikiChoice,
  WIKI_CHOICE_FIELDS,
  type WikiChoice,
  wikiChoiceFields,
} from './agent-wikis.ts';
import { createClientMetadataReader, type ReadClientMetadata } from './client-metadata.ts';
import { escapeHtml, isSameOriginRequest, readForm, redirect, sendHtml } from './http-util.ts';
import { decodeSigned, encodeSigned, safeEqual } from './signed-cookie.ts';

const PROTECTED_RESOURCE_PATH = '/.well-known/oauth-protected-resource';
const AUTHORIZATION_SERVER_PATH = '/.well-known/oauth-authorization-server';
const CODE_SECONDS = 120;
const CONSENT_SECONDS = 600;
const CLIENT_CACHE_MS = 10 * 60 * 1000;
const MAX_CACHED_CLIENTS = 200;
const MAX_CLIENT_READS_PER_MINUTE = 10;
const MAX_REDIRECT_URIS = 10;
const CONSENT_FIELDS = ['csrf', 'decision', ...WIKI_CHOICE_FIELDS];
const MAX_BODY_BYTES = 16 * 1024;
const TOKEN_AUTH_METHODS = ['none', 'client_secret_basic', 'client_secret_post'] as const;

interface OAuthClient {
  clientId: string;
  name: string;
  redirectUris: string[];
  confidential?: boolean;
}

export interface OAuthServerDeps {
  hostKey: string;
  host: { label: string; signInPath: string };
  externalUrl: URL;
  secret: string;
  store: AgentTokenStore;
  wikis: AgentWikis;
  log: GateLogger;
  sessionUser: (req: IncomingMessage) => SessionUser | undefined;
  checkAccess?: (login: string, id: number) => Promise<AccessVerdict>;
  agentsPagePath: string;
  readClientMetadata?: ReadClientMetadata;
  now?: () => number;
  randomId?: () => string;
}

export interface OAuthServer {
  handle: (req: IncomingMessage, res: ServerResponse, path: string, search: string) => boolean;
  wwwAuthenticate: (address?: AddressName) => string;
}

interface CodePayload {
  c: string;
  r: string;
  ch: string;
  u: SessionUser;
  a?: string;
  exp: number;
  j: string;
}

interface RegisteredClientPayload {
  r: string[];
  n: string;
  a?: 1;
}

class OAuthError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendOAuthJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify(value));
}

export function isAllowedRedirectUri(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.hash !== '' || url.username !== '' || url.password !== '') return false;
  if (url.protocol === 'https:') return true;
  return (
    url.protocol === 'http:' &&
    (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]')
  );
}

export function isMetadataDocumentClientId(clientId: string): boolean {
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.pathname === '/' || url.hash !== '') return false;
  if (url.username !== '' || url.password !== '') return false;
  const host = url.hostname;
  return !/^[\d.]+$/.test(host) && !host.startsWith('[') && host !== 'localhost';
}

export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

function cleanClientName(raw: unknown, fallback: string): string {
  return cleanLabel(raw, fallback).slice(0, 60);
}

function redirectUrisFrom(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_REDIRECT_URIS) {
    throw new OAuthError(400, 'invalid_redirect_uri', 'Give one to ten redirect URIs.');
  }
  const uris = value.filter((uri): uri is string => typeof uri === 'string');
  if (uris.length !== value.length || !uris.every(isAllowedRedirectUri)) {
    throw new OAuthError(
      400,
      'invalid_redirect_uri',
      'Redirect URIs must use https, or http on localhost.',
    );
  }
  return uris;
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new OAuthError(413, 'invalid_request', 'Request too large.');
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  const type = req.headers['content-type'] ?? '';
  if (type.includes('application/json')) {
    const parsed = parseJsonObject(text === '' ? '{}' : text);
    if (parsed === undefined) {
      throw new OAuthError(400, 'invalid_request', 'Body must be a JSON object.');
    }
    return parsed;
  }
  return Object.fromEntries(new URLSearchParams(text));
}

function stringParam(body: Record<string, unknown>, name: string): string | undefined {
  const value = body[name];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function decodeFormComponent(value: string): string {
  try {
    return decodeURIComponent(value.replaceAll('+', ' '));
  } catch {
    throw new OAuthError(401, 'invalid_client', 'The client credentials are malformed.');
  }
}

function basicClientCredentials(
  header: string | undefined,
): { id: string; secret: string } | undefined {
  if (header === undefined || !/^basic /i.test(header)) return undefined;
  const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon <= 0) {
    throw new OAuthError(401, 'invalid_client', 'The client credentials are malformed.');
  }
  return {
    id: decodeFormComponent(decoded.slice(0, colon)),
    secret: decodeFormComponent(decoded.slice(colon + 1)),
  };
}

export function createOAuthServer(deps: OAuthServerDeps): OAuthServer {
  const readClientMetadata = deps.readClientMetadata ?? createClientMetadataReader();
  const now = deps.now ?? Date.now;
  const randomId = deps.randomId ?? (() => randomBytes(16).toString('base64url'));
  const keyed = deps.hostKey;
  const oauthBase = `/oauth/${keyed}`;
  const authorizePath = `${oauthBase}/authorize`;
  const tokenPath = `${oauthBase}/token`;
  const registerPath = `${oauthBase}/register`;
  const mcpPath = `/mcp/${keyed}`;
  const origin = deps.externalUrl.origin;
  const issuer = `${origin}${oauthBase}`;
  const resourceOf = (address: AddressName) => `${origin}${addressPath(mcpPath, address)}`;
  const secretFor = (purpose: string): string => `${deps.secret}:${purpose}:${keyed}`;
  const clientSecret = secretFor('oauth-client');
  const codeSecret = secretFor('oauth-code');
  const consentSecret = secretFor('oauth-consent');
  const serverMetadataPaths = [
    `${AUTHORIZATION_SERVER_PATH}${oauthBase}`,
    `${oauthBase}${AUTHORIZATION_SERVER_PATH}`,
  ];
  const usedCodes = new Map<string, number>();
  const codeWikis = new Map<string, { wikis: WikiChoice; exp: number }>();
  const clientReads = new Map<number, number[]>();
  const clientCache = new Map<string, { client: OAuthClient; until: number }>();

  const protectedResource = (address: AddressName) => ({
    resource: resourceOf(address),
    authorization_servers: [issuer],
    bearer_methods_supported: ['header'],
    resource_name: address === undefined ? 'GitQuire' : `GitQuire (${address})`,
  });
  const authorizationServer = {
    issuer,
    authorization_endpoint: `${origin}${authorizePath}`,
    token_endpoint: `${origin}${tokenPath}`,
    registration_endpoint: `${origin}${registerPath}`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: [...TOKEN_AUTH_METHODS],
    client_id_metadata_document_supported: true,
    scopes_supported: ['wiki'],
  };

  function nowSeconds(): number {
    return Math.floor(now() / 1000);
  }

  function registeredClientSecret(clientId: string): string {
    const mac = createHmac('sha256', clientSecret).update(`secret:${clientId}`);
    return `gqs_${mac.digest('base64url')}`;
  }

  function admitClientRead(personId: number): void {
    const minuteAgo = now() - 60_000;
    for (const [person, times] of clientReads) {
      const recent = times.filter((time) => time > minuteAgo);
      if (recent.length === 0) clientReads.delete(person);
      else clientReads.set(person, recent);
    }
    const own = clientReads.get(personId) ?? [];
    if (own.length >= MAX_CLIENT_READS_PER_MINUTE) {
      throw new OAuthError(
        429,
        'temporarily_unavailable',
        'You are connecting too many apps at once. Try again in a minute.',
      );
    }
    clientReads.set(personId, [...own, now()]);
  }

  async function fetchClientMetadata(clientId: string, personId: number): Promise<OAuthClient> {
    const cached = clientCache.get(clientId);
    if (cached !== undefined && cached.until > now()) return cached.client;
    admitClientRead(personId);
    let text: string;
    try {
      text = await readClientMetadata(new URL(clientId));
    } catch {
      throw new OAuthError(400, 'invalid_client', 'Could not fetch the client metadata.');
    }
    const doc = parseJsonObject(text);
    if (doc === undefined) {
      throw new OAuthError(400, 'invalid_client', 'The client metadata is not JSON.');
    }
    if (doc.client_id !== clientId) {
      throw new OAuthError(400, 'invalid_client', 'The client metadata names another client.');
    }
    const client: OAuthClient = {
      clientId,
      name: cleanClientName(doc.client_name, new URL(clientId).hostname),
      redirectUris: redirectUrisFrom(doc.redirect_uris),
    };
    const oldest = clientCache.keys().next().value;
    if (clientCache.size >= MAX_CACHED_CLIENTS && oldest !== undefined) clientCache.delete(oldest);
    clientCache.set(clientId, { client, until: now() + CLIENT_CACHE_MS });
    return client;
  }

  async function resolveClient(
    clientId: string | undefined,
    personId?: number,
  ): Promise<OAuthClient> {
    if (clientId === undefined) {
      throw new OAuthError(400, 'invalid_client', 'client_id is required.');
    }
    if (personId !== undefined && isMetadataDocumentClientId(clientId)) {
      return fetchClientMetadata(clientId, personId);
    }
    if (!clientId.startsWith('gqc_')) {
      throw new OAuthError(400, 'invalid_client', 'Unknown client.');
    }
    const decoded = decodeSigned(clientSecret, clientId.slice(4)) as
      | Partial<RegisteredClientPayload>
      | undefined;
    if (decoded === undefined || !Array.isArray(decoded.r) || typeof decoded.n !== 'string') {
      throw new OAuthError(400, 'invalid_client', 'Unknown client.');
    }
    return {
      clientId,
      name: decoded.n,
      redirectUris: redirectUrisFrom(decoded.r),
      confidential: decoded.a === 1,
    };
  }

  async function authenticateClient(
    clientId: string,
    presentedSecret: string | undefined,
    personId?: number,
  ) {
    const client = await resolveClient(clientId, personId);
    if (client.confidential !== true) return client;
    if (
      presentedSecret === undefined ||
      !safeEqual(presentedSecret, registeredClientSecret(clientId))
    ) {
      throw new OAuthError(401, 'invalid_client', 'The client secret is missing or wrong.');
    }
    return client;
  }

  async function register(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req);
    const redirectUris = redirectUrisFrom(body.redirect_uris);
    const authMethod = body.token_endpoint_auth_method ?? 'none';
    if (!TOKEN_AUTH_METHODS.some((method) => method === authMethod)) {
      throw new OAuthError(
        400,
        'invalid_client_metadata',
        'token_endpoint_auth_method must be none, client_secret_basic or client_secret_post.',
      );
    }
    const confidential = authMethod !== 'none';
    const name = cleanClientName(body.client_name, new URL(redirectUris[0] ?? issuer).hostname);
    const payload: RegisteredClientPayload = confidential
      ? { r: redirectUris, n: name, a: 1 }
      : { r: redirectUris, n: name };
    const clientId = `gqc_${encodeSigned(clientSecret, payload)}`;
    deps.log.info({ client: name, confidential }, '[gitquire-oauth] client registered');
    sendOAuthJson(res, 201, {
      client_id: clientId,
      client_id_issued_at: nowSeconds(),
      ...(confidential
        ? { client_secret: registeredClientSecret(clientId), client_secret_expires_at: 0 }
        : {}),
      client_name: name,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: authMethod,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    });
  }

  interface AuthorizeRequest {
    client: OAuthClient;
    redirectUri: string;
    address: AddressName;
    codeChallenge: string;
    state: string | undefined;
  }

  function addressOf(resource: string | null): AddressName {
    if (resource === null || resource === issuer || resource === `${issuer}/`) return undefined;
    const found = resource.startsWith(`${origin}/`)
      ? addressNameIn(resource.slice(origin.length), mcpPath)
      : undefined;
    if (found === undefined) {
      throw new OAuthError(400, 'invalid_target', 'This server only grants access to its /mcp.');
    }
    if (found === 'invalid') throw new OAuthError(400, 'invalid_target', ADDRESS_NAME_RULE);
    return found.name;
  }

  async function parseAuthorize(
    params: URLSearchParams,
    personId: number,
  ): Promise<AuthorizeRequest> {
    const client = await resolveClient(params.get('client_id') ?? undefined, personId);
    const redirectUri = params.get('redirect_uri') ?? client.redirectUris[0];
    if (redirectUri === undefined || !client.redirectUris.includes(redirectUri)) {
      throw new OAuthError(400, 'invalid_request', 'The redirect URI is not registered.');
    }
    const address = addressOf(params.get('resource'));
    if (params.get('response_type') !== 'code') {
      throw new OAuthError(400, 'unsupported_response_type', 'Only response_type=code works.');
    }
    const codeChallenge = params.get('code_challenge');
    if (codeChallenge === null || params.get('code_challenge_method') !== 'S256') {
      throw new OAuthError(400, 'invalid_request', 'PKCE with S256 is required.');
    }
    return {
      client,
      redirectUri,
      address,
      codeChallenge,
      state: params.get('state') ?? undefined,
    };
  }

  function returnTo(request: AuthorizeRequest, values: Record<string, string>): string {
    const url = new URL(request.redirectUri);
    for (const [key, value] of Object.entries(values)) url.searchParams.set(key, value);
    if (request.state !== undefined) url.searchParams.set('state', request.state);
    url.searchParams.set('iss', issuer);
    return url.toString();
  }

  function connectedBefore(user: SessionUser, request: AuthorizeRequest) {
    return deps.store.connectorOf(user.id, request.client.clientId, request.address);
  }

  async function consentPage(
    res: ServerResponse,
    user: SessionUser,
    request: AuthorizeRequest,
    params: URLSearchParams,
    problem?: string,
  ): Promise<void> {
    const wikis = await deps.wikis.openTo(user);
    const before = connectedBefore(user, request);
    const chosen = before?.wikis;
    const limits =
      problem !== undefined ||
      chosen !== undefined ||
      (before === undefined && request.address !== undefined);
    const through =
      request.address === undefined
        ? ''
        : ` This is your connection named <strong>${escapeHtml(request.address)}</strong>, with its own choice of wikis.`;
    const csrf = encodeSigned(consentSecret, {
      u: user.id,
      exp: nowSeconds() + CONSENT_SECONDS,
    });
    const hidden = [...params.entries()]
      .filter(([key]) => !CONSENT_FIELDS.includes(key))
      .map(
        ([key, value]) =>
          `<input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(value)}">`,
      )
      .join('');
    const host = new URL(request.redirectUri).host;
    sendHtml(
      res,
      problem === undefined ? 200 : 400,
      'Connect an AI app',
      `${problem === undefined ? '' : `<p><strong>${escapeHtml(problem)}</strong></p>`}<p><strong>${escapeHtml(request.client.name)}</strong> wants to read and edit your wikis from ${escapeHtml(deps.host.label)} on this server as <strong>@${escapeHtml(user.login)}</strong>. Its edits will be credited to you.${through}</p>
<p class="muted">After you allow it, you go back to <code>${escapeHtml(host)}</code>. You can change its wikis or revoke access any time at <a href="${escapeHtml(deps.agentsPagePath)}">AI agent access</a>.</p>
<form method="post" action="${authorizePath}">${hidden}<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
${wikiChoiceFields(wikis, chosen, limits)}
<p><button type="submit" name="decision" value="allow">Allow</button> <button type="submit" name="decision" value="deny">Cancel</button></p>
</form>`,
    );
  }

  function errorPage(res: ServerResponse, err: OAuthError): void {
    sendHtml(res, err.status, 'Cannot connect', `<p>${escapeHtml(err.message)}</p>`);
  }

  async function authorizeGet(
    req: IncomingMessage,
    res: ServerResponse,
    search: string,
  ): Promise<void> {
    const user = deps.sessionUser(req);
    if (user === undefined) {
      redirect(res, `${deps.host.signInPath}?next=${encodeURIComponent(authorizePath + search)}`);
      return;
    }
    const params = new URLSearchParams(search);
    await consentPage(res, user, await parseAuthorize(params, user.id), params);
  }

  async function authorizePost(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isSameOriginRequest(req, deps.externalUrl)) {
      throw new OAuthError(403, 'access_denied', 'This form must be sent from the wiki itself.');
    }
    const user = deps.sessionUser(req);
    if (user === undefined) {
      throw new OAuthError(401, 'access_denied', 'Your sign-in expired. Start again from the app.');
    }
    const form = await readForm(req);
    const csrf = decodeSigned(consentSecret, form.get('csrf') ?? undefined) as
      | { u?: unknown; exp?: unknown }
      | undefined;
    if (csrf?.u !== user.id || typeof csrf.exp !== 'number' || csrf.exp <= nowSeconds()) {
      throw new OAuthError(400, 'access_denied', 'This page expired. Start again from the app.');
    }
    const decision = form.get('decision');
    const choice = new URLSearchParams(form);
    for (const name of CONSENT_FIELDS) form.delete(name);
    const request = await parseAuthorize(form, user.id);
    if (decision !== 'allow') {
      redirect(res, returnTo(request, { error: 'access_denied' }));
      return;
    }
    const read = readWikiChoice(choice, connectedBefore(user, request)?.wikis, deps.wikis.exists);
    if (read === 'none-chosen') {
      await consentPage(res, user, request, form, NO_WIKI_CHOSEN);
      return;
    }
    const payload: CodePayload = {
      c: request.client.clientId,
      r: request.redirectUri,
      ch: request.codeChallenge,
      u: user,
      ...(request.address === undefined ? {} : { a: request.address }),
      exp: nowSeconds() + CODE_SECONDS,
      j: randomId(),
    };
    rememberWikis(payload.j, read.choice, payload.exp);
    deps.log.info(
      { login: user.login, client: request.client.name },
      '[gitquire-oauth] access approved',
    );
    redirect(res, returnTo(request, { code: encodeSigned(codeSecret, payload) }));
  }

  function rememberWikis(jti: string, wikis: WikiChoice, exp: number): void {
    const t = nowSeconds();
    for (const [key, entry] of codeWikis) if (entry.exp <= t) codeWikis.delete(key);
    codeWikis.set(jti, { wikis, exp });
  }

  function rememberCode(jti: string, exp: number): boolean {
    const t = nowSeconds();
    for (const [key, until] of usedCodes) if (until <= t) usedCodes.delete(key);
    if (usedCodes.has(jti)) return false;
    usedCodes.set(jti, exp);
    return true;
  }

  async function ensureStillAllowed(
    person: { login: string; id: number },
    signIn = false,
  ): Promise<void> {
    if (deps.checkAccess === undefined) return;
    const verdict = await deps.checkAccess(person.login, person.id);
    if (signIn && verdict === 'unknown') {
      throw new OAuthError(
        503,
        'temporarily_unavailable',
        `${deps.host.label} cannot be reached right now, so access cannot be checked. Try again in a moment.`,
      );
    }
    if (verdict === 'denied') {
      throw new OAuthError(
        400,
        'invalid_grant',
        `This ${deps.host.label} account no longer has access.`,
      );
    }
  }

  function tokenResponse(res: ServerResponse, issued: IssuedConnectorTokens): void {
    sendOAuthJson(res, 200, {
      access_token: issued.accessToken,
      token_type: 'Bearer',
      expires_in: issued.expiresInSeconds,
      refresh_token: issued.refreshToken,
      scope: 'wiki',
    });
  }

  async function token(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req);
    const grantType = stringParam(body, 'grant_type');
    const basic = basicClientCredentials(req.headers.authorization);
    const bodyClientId = stringParam(body, 'client_id');
    if (basic !== undefined && bodyClientId !== undefined && bodyClientId !== basic.id) {
      throw new OAuthError(401, 'invalid_client', 'The client credentials disagree.');
    }
    const clientId = basic?.id ?? bodyClientId;
    const presentedSecret = basic?.secret ?? stringParam(body, 'client_secret');
    if (grantType === 'refresh_token') {
      const refreshToken = stringParam(body, 'refresh_token');
      if (refreshToken === undefined || clientId === undefined) {
        throw new OAuthError(400, 'invalid_request', 'refresh_token and client_id are required.');
      }
      if (!isMetadataDocumentClientId(clientId)) {
        await authenticateClient(clientId, presentedSecret);
      }
      const issued = deps.store.refreshConnector(refreshToken, clientId);
      if (issued === undefined) {
        throw new OAuthError(400, 'invalid_grant', 'The refresh token is not valid.');
      }
      try {
        await ensureStillAllowed(issued.record.owner);
      } catch (err) {
        deps.store.revoke(issued.record.id, 'admin');
        throw err;
      }
      tokenResponse(res, issued);
      return;
    }
    if (grantType !== 'authorization_code') {
      throw new OAuthError(400, 'unsupported_grant_type', 'Unsupported grant_type.');
    }
    const code = decodeSigned(codeSecret, stringParam(body, 'code')) as
      | Partial<CodePayload>
      | undefined;
    const verifier = stringParam(body, 'code_verifier');
    if (
      code === undefined ||
      typeof code.c !== 'string' ||
      typeof code.r !== 'string' ||
      typeof code.ch !== 'string' ||
      typeof code.exp !== 'number' ||
      typeof code.j !== 'string' ||
      code.u === undefined ||
      code.exp <= nowSeconds()
    ) {
      throw new OAuthError(400, 'invalid_grant', 'The code is not valid or has expired.');
    }
    if (clientId !== undefined && clientId !== code.c) {
      throw new OAuthError(400, 'invalid_grant', 'The code was issued to another client.');
    }
    const redirectUri = stringParam(body, 'redirect_uri');
    if (redirectUri !== undefined && redirectUri !== code.r) {
      throw new OAuthError(400, 'invalid_grant', 'The redirect URI does not match.');
    }
    if (verifier === undefined || !safeEqual(pkceChallenge(verifier), code.ch)) {
      throw new OAuthError(400, 'invalid_grant', 'The code verifier does not match.');
    }
    const client = await authenticateClient(code.c, presentedSecret, code.u.id);
    if (!rememberCode(code.j, code.exp)) {
      throw new OAuthError(400, 'invalid_grant', 'The code was already used.');
    }
    const approved = codeWikis.get(code.j);
    codeWikis.delete(code.j);
    if (approved === undefined) {
      throw new OAuthError(400, 'invalid_grant', 'The code is not valid or has expired.');
    }
    await ensureStillAllowed(code.u, true);
    const owner = code.u;
    tokenResponse(
      res,
      deps.store.createConnector(
        { id: owner.id, login: owner.login, name: owner.name, avatarUrl: owner.avatarUrl },
        client.name,
        client.clientId,
        approved.wikis,
        code.a,
      ),
    );
  }

  function run(res: ServerResponse, asPage: boolean, work: () => Promise<void>): void {
    work().catch((err: unknown) => {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      const oauthError =
        err instanceof OAuthError
          ? err
          : new OAuthError(500, 'server_error', 'Something went wrong. Try again.');
      if (!(err instanceof OAuthError)) {
        deps.log.error({ err }, '[gitquire-oauth] request failed');
      }
      if (asPage) {
        errorPage(res, oauthError);
      } else {
        sendOAuthJson(res, oauthError.status, {
          error: oauthError.code,
          error_description: oauthError.message,
        });
      }
    });
  }

  function handle(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    search: string,
  ): boolean {
    const describedResource = path.startsWith(PROTECTED_RESOURCE_PATH)
      ? addressNameIn(path.slice(PROTECTED_RESOURCE_PATH.length), mcpPath)
      : undefined;
    if (describedResource !== undefined && describedResource !== 'invalid') {
      sendOAuthJson(res, 200, protectedResource(describedResource.name));
      return true;
    }
    const describedServer = path.startsWith(AUTHORIZATION_SERVER_PATH)
      ? addressNameIn(path.slice(AUTHORIZATION_SERVER_PATH.length), mcpPath)
      : undefined;
    if (
      serverMetadataPaths.includes(path) ||
      (describedServer !== undefined && describedServer !== 'invalid')
    ) {
      sendOAuthJson(res, 200, authorizationServer);
      return true;
    }
    if (!path.startsWith(`${oauthBase}/`)) return false;
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      });
      res.end();
      return true;
    }
    if (path === authorizePath && req.method === 'GET') {
      run(res, true, () => authorizeGet(req, res, search));
      return true;
    }
    if (path === authorizePath && req.method === 'POST') {
      run(res, true, () => authorizePost(req, res));
      return true;
    }
    if (path === tokenPath && req.method === 'POST') {
      run(res, false, () => token(req, res));
      return true;
    }
    if (path === registerPath && req.method === 'POST') {
      run(res, false, () => register(req, res));
      return true;
    }
    sendOAuthJson(res, 404, { error: 'not_found' });
    return true;
  }

  return {
    handle,
    wwwAuthenticate: (address) =>
      `Bearer resource_metadata="${origin}${PROTECTED_RESOURCE_PATH}${addressPath(mcpPath, address)}"`,
  };
}
