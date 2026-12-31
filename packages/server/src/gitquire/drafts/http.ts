import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { type GateLogger, type SessionUser, safeNextPath } from '../access-gate.ts';
import { pathOf, redirect, sendJson } from '../http-util.ts';
import { internalRequestHeaders, isInternalRequest } from '../internal-request.ts';
import { proxyRequest, proxyUpgrade } from '../process-pool/forward.ts';
import { ServerBusyError } from '../process-pool/memory.ts';
import {
  encodeProxiedUser,
  FORWARDED_PREFIX_HEADER,
  FORWARDED_VIEW_HEADER,
  forwardedPrefix,
  forwardedView,
  PROXIED_PRINCIPAL_HEADER,
} from '../request-person.ts';
import { handleReviewRequest, isAgentRequest, reviewRoute } from '../reviews/http.ts';
import { isVerdictKind, type ReviewOverview } from '../reviews/model.ts';
import type { PublishDecision, Publishing } from '../reviews/publish.ts';
import type { ReviewService } from '../reviews/service.ts';
import { isSameOrigin } from '../routes.ts';
import { redactSecrets } from '../status/report.ts';
import type { DraftInstances } from './instances.ts';
import {
  cleanTitle,
  type DraftRecord,
  EDITS_DRAFT_HEADER,
  EDITS_HEADER,
  type EditTarget,
  isEditTarget,
  isOpen,
  isSlug,
  servedByLive,
} from './model.ts';
import type { Proposals } from './proposals.ts';
import { handleProposalRequest, proposalPathSlug } from './proposals-http.ts';
import { DraftError, type DraftService } from './service.ts';

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_NOTE = 2000;
const MAX_LOGINS = 20;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const MCP_SESSION_HEADER = 'mcp-session-id';
const MAX_STICKY = 500;

const DRAFT_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface DraftsHttpDeps {
  service: DraftService;
  instances: DraftInstances;
  sessionUser: (req: IncomingMessage) => SessionUser | undefined;
  agentOwner: (req: IncomingMessage) => SessionUser | undefined;
  log: GateLogger;
  reviews?: ReviewService;
  proposals?: Proposals;
  publishing?: Publishing;
}

export interface DraftsHttp {
  handleRequest: (req: IncomingMessage, res: ServerResponse) => boolean;
  handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean;
  busyAnswers: () => number;
}

function wantsPage(req: IncomingMessage): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  return (req.headers.accept ?? '').includes('text/html');
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new DraftError(413, 'body-too-large', 'Request too large.');
    chunks.push(buffer);
  }
  if (size === 0) return {};
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    throw new DraftError(400, 'invalid-json', 'Body must be a JSON object.');
  }
  throw new DraftError(400, 'invalid-json', 'Body must be a JSON object.');
}

function note(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > MAX_NOTE) {
    throw new DraftError(400, 'invalid-note', 'The note is too long.');
  }
  return value;
}

function logins(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_LOGINS) {
    throw new DraftError(400, 'invalid-people', 'Choose up to 20 people.');
  }
  return value.map((entry) => {
    const login = typeof entry === 'string' ? entry.replace(/^@/, '').trim() : '';
    if (!LOGIN_RE.test(login))
      throw new DraftError(400, 'invalid-people', `"${String(entry)}" is not a GitHub login.`);
    return login;
  });
}

function resolutions(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new DraftError(400, 'invalid-resolution', 'Send the resolved pages as an object.');
  }
  const out: Record<string, string> = {};
  for (const [path, content] of Object.entries(value)) {
    if (typeof content !== 'string') {
      throw new DraftError(400, 'invalid-resolution', `The resolution for ${path} must be text.`);
    }
    out[path] = content;
  }
  return out;
}

const MAX_FAILURE_LINES = 3;

export function failureMessage(err: Error): string {
  const stderr = (err as { stderr?: unknown }).stderr;
  const lines = (typeof stderr === 'string' ? stderr : '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('hint:'));
  const reasons = lines.filter((line) => /^(?:fatal|error):/.test(line));
  const shown = (reasons.length > 0 ? reasons : lines).slice(0, MAX_FAILURE_LINES);
  if (shown.length > 0) return redactSecrets(`Git reported: ${shown.join(' ')}`);
  return redactSecrets(err.message.split('\n')[0] ?? '');
}

export function createDraftsHttp(deps: DraftsHttpDeps): DraftsHttp {
  const { service, instances } = deps;
  const lastView = new Map<number, string | null>();
  const sticky = new Map<string, string>();
  let busyAnswers = 0;

  function viewOf(req: IncomingMessage): string | undefined {
    const value = forwardedView(req);
    return isSlug(value) ? value : undefined;
  }

  function prefixed(req: IncomingMessage, location: string): string {
    return `${forwardedPrefix(req)}${location}`;
  }

  function childHeaders(req: IncomingMessage): Record<string, string> {
    const user = deps.sessionUser(req);
    const prefix = forwardedPrefix(req);
    return {
      ...internalRequestHeaders(),
      ...(user === undefined ? {} : { [PROXIED_PRINCIPAL_HEADER]: encodeProxiedUser(user) }),
      ...(prefix === '' ? {} : { [FORWARDED_PREFIX_HEADER]: prefix }),
    };
  }

  function openDraft(slug: string | undefined): DraftRecord | undefined {
    if (slug === undefined) return undefined;
    const draft = service.get(slug);
    return draft !== undefined && isOpen(draft) ? draft : undefined;
  }

  function withReview<T extends { slug: string }>(
    summary: T,
    user: SessionUser,
  ): T & { review?: ReviewOverview } {
    const draft = service.get(summary.slug);
    if (deps.reviews === undefined || draft === undefined || !isOpen(draft)) return summary;
    try {
      return { ...summary, review: deps.reviews.overview(draft, user) };
    } catch (err) {
      deps.log.warn({ err, draft: draft.slug }, '[gitquire-reviews] could not sum up the review');
      return summary;
    }
  }

  function requireUser(req: IncomingMessage): SessionUser {
    const user = deps.sessionUser(req);
    if (user === undefined) throw new DraftError(401, 'sign-in-required', 'Sign in to use drafts.');
    return user;
  }

  function viewHeaders(slug: string | null): Record<string, string> {
    return { [FORWARDED_VIEW_HEADER]: slug ?? '' };
  }

  function rememberView(req: IncomingMessage, slug: string | null): void {
    const user = deps.sessionUser(req);
    if (user !== undefined) lastView.set(user.id, slug);
  }

  async function api(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const method = req.method ?? 'GET';
    if (method !== 'GET' && !isSameOrigin(req)) {
      throw new DraftError(403, 'cross-origin', 'Cross-origin requests are not allowed.');
    }
    const user = requireUser(req);
    const viewing = viewOf(req);
    if (!isAgentRequest(req)) lastView.set(user.id, openDraft(viewing)?.slug ?? null);

    if (path === '/api/gitquire/drafts' && method === 'GET') {
      sendJson(res, 200, {
        enabled: true,
        me: user.login,
        viewing: openDraft(viewing)?.slug ?? null,
        requiredApprovals: deps.publishing?.requiredApprovals() ?? 0,
        drafts: service.list().map((summary) => withReview(summary, user)),
      });
      return;
    }
    if (path === '/api/gitquire/drafts' && method === 'POST') {
      const body = await readBody(req);
      const title = cleanTitle(body.title);
      if (title === undefined)
        throw new DraftError(
          400,
          'invalid-title',
          'Give the draft a name of up to 120 characters.',
        );
      const draft = await service.create(user, title);
      const open = body.open !== false;
      if (open) lastView.set(user.id, draft.slug);
      sendJson(res, 201, { draft: service.summary(draft) }, open ? viewHeaders(draft.slug) : {});
      return;
    }
    if (path === '/api/gitquire/drafts/move' && method === 'POST') {
      const body = await readBody(req);
      const title = cleanTitle(body.title);
      if (title === undefined)
        throw new DraftError(
          400,
          'invalid-title',
          'Give the draft a name of up to 120 characters.',
        );
      if (typeof body.path !== 'string')
        throw new DraftError(400, 'invalid-path', 'Choose a page.');
      const draft = await service.moveRecentEdits(user, body.path, title);
      lastView.set(user.id, draft.slug);
      sendJson(res, 201, { draft: service.summary(draft) }, viewHeaders(draft.slug));
      return;
    }
    if (path === '/api/gitquire/drafts/current' && method === 'GET') {
      const draft = openDraft(viewing);
      if (draft === undefined && viewing !== undefined) {
        const gone = service.get(viewing);
        sendJson(res, 200, {
          viewing: null,
          drift: null,
          closing: false,
          closed: {
            slug: viewing,
            title: gone?.title ?? viewing,
            status: gone?.status ?? 'discarded',
            closedBy: gone?.closedBy ?? null,
          },
        });
        return;
      }
      sendJson(res, 200, {
        viewing: draft === undefined ? null : withReview(service.summary(draft), user),
        drift: draft === undefined ? null : service.drift(draft.slug),
        closing: draft === undefined ? false : service.isClosing(draft.slug),
        closed: null,
      });
      return;
    }
    if (path === '/api/gitquire/drafts/agent-mode') {
      throw new DraftError(404, 'served-by-front-door', 'The front door answers this.');
    }
    if (path === '/api/gitquire/view' && method === 'POST') {
      const body = await readBody(req);
      const wanted = body.slug === null ? null : isSlug(body.slug) ? body.slug : undefined;
      if (wanted === undefined) throw new DraftError(400, 'invalid-draft', 'Choose a draft.');
      if (wanted !== null) service.requireOpen(wanted);
      lastView.set(user.id, wanted);
      sendJson(res, 200, { viewing: wanted }, viewHeaders(wanted));
      return;
    }

    if (path === '/api/gitquire/drafts/proposals' && method === 'GET') {
      sendJson(res, 200, {
        host: deps.proposals?.host ?? null,
        proposals: deps.proposals === undefined ? [] : await deps.proposals.list(user),
      });
      return;
    }
    const proposalSlug = proposalPathSlug(path);
    if (
      proposalSlug !== undefined &&
      deps.proposals !== undefined &&
      openDraft(proposalSlug) === undefined
    ) {
      await handleProposalRequest(
        {
          proposals: deps.proposals,
          drafts: service,
          reviews: deps.reviews,
          user,
          readBody: () => readBody(req),
        },
        req,
        res,
        path,
        proposalSlug,
      );
      return;
    }

    const reviewRequest = reviewRoute(path);
    if (reviewRequest !== undefined && deps.reviews !== undefined) {
      await handleReviewRequest(deps.reviews, req, res, reviewRequest, user, () => readBody(req));
      return;
    }

    const match = /^\/api\/gitquire\/drafts\/([a-z0-9-]+)\/([a-z]+)$/.exec(path);
    if (match === null) throw new DraftError(404, 'not-found', 'Unknown drafts request.');
    const slug = match[1] as string;
    const action = match[2] as string;

    if (action === 'changes' && method === 'GET') {
      sendJson(res, 200, { pages: service.changes(slug) });
      return;
    }
    if (method !== 'POST') throw new DraftError(405, 'method-not-allowed', 'Use POST.');
    const body = await readBody(req);
    const leave: Record<string, string> = viewing === slug ? viewHeaders(null) : {};
    switch (action) {
      case 'rename': {
        const title = cleanTitle(body.title);
        if (title === undefined)
          throw new DraftError(
            400,
            'invalid-title',
            'Give the draft a name of up to 120 characters.',
          );
        sendJson(res, 200, { draft: service.summary(service.rename(slug, title)) });
        return;
      }
      case 'ready': {
        const draft = await service.markReady(slug, user, logins(body.logins), note(body.note));
        sendJson(res, 200, { draft: service.summary(draft) });
        return;
      }
      case 'again': {
        if (isAgentRequest(req)) {
          throw new DraftError(403, 'agents-not-allowed', 'Assistants cannot ask for a review.');
        }
        const draft = service.askAgain(slug, user, logins(body.logins), note(body.note));
        sendJson(res, 200, { draft: service.summary(draft) });
        return;
      }
      case 'unready':
        sendJson(res, 200, { draft: service.summary(service.markDraft(slug)) });
        return;
      case 'review': {
        if (!isVerdictKind(body.verdict)) {
          throw new DraftError(
            400,
            'invalid-verdict',
            'Choose "approved", "changes" or "comment".',
          );
        }
        if (isAgentRequest(req)) {
          throw new DraftError(403, 'agents-not-allowed', 'Assistants cannot give a verdict.');
        }
        if (deps.reviews === undefined) {
          const draft = service.review(slug, user, body.verdict, note(body.note));
          sendJson(res, 200, { draft: service.summary(draft) });
          return;
        }
        const result = deps.reviews.verdict(
          slug,
          { user, agent: false },
          body.verdict,
          note(body.note),
        );
        sendJson(res, 200, { draft: service.summary(result.draft), verdicts: result.verdicts });
        return;
      }
      case 'publish': {
        if (isAgentRequest(req)) {
          throw new DraftError(403, 'agents-not-allowed', 'Assistants cannot publish drafts.');
        }
        if (body.force !== undefined && typeof body.force !== 'boolean') {
          throw new DraftError(400, 'invalid-force', 'Send "force" as true or false.');
        }
        const publishing = deps.publishing;
        let decision: PublishDecision | undefined;
        const draft = await service.publish(
          slug,
          user,
          publishing === undefined
            ? undefined
            : (open) => {
                decision = publishing.check(open, user, body.force === true);
              },
        );
        if (publishing !== undefined && decision !== undefined) {
          void publishing.published(draft, user, decision).catch((err: unknown) => {
            deps.log.warn({ err, draft: slug }, '[gitquire-reviews] publish summary failed');
          });
        }
        if (viewing === slug) lastView.set(user.id, null);
        sendJson(res, 200, { draft: service.summary(draft) }, leave);
        return;
      }
      case 'discard': {
        const draft = await service.discard(slug, user);
        if (viewing === slug) lastView.set(user.id, null);
        sendJson(res, 200, { draft: service.summary(draft) }, leave);
        return;
      }
      case 'update': {
        const result = await service.update(slug, user, resolutions(body.resolved));
        sendJson(res, 200, result);
        return;
      }
      default:
        throw new DraftError(404, 'not-found', 'Unknown drafts request.');
    }
  }

  function fail(res: ServerResponse, err: unknown): void {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (err instanceof DraftError) {
      sendJson(res, err.status, { error: err.code, message: err.message });
      return;
    }
    deps.log.error({ err }, '[gitquire-drafts] request failed');
    const message = err instanceof Error ? failureMessage(err) : 'Something went wrong.';
    sendJson(res, 500, { error: 'draft-failed', message });
  }

  function unreachable(req: IncomingMessage, res: ServerResponse, err: unknown): void {
    deps.log.error({ err }, '[gitquire-drafts] could not open a draft');
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const message = err instanceof Error ? err.message : 'The draft could not be opened.';
    const busy = err instanceof ServerBusyError;
    if (busy) busyAnswers++;
    if ((req.headers.accept ?? '').includes('text/html')) {
      res.writeHead(503, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        ...viewHeaders(null),
      });
      res.end(
        `<!doctype html><meta charset="utf-8"><title>Draft unavailable</title><p>${message.replace(/[<&]/g, '')}</p><p><a href="${prefixed(req, '/')}">Back to the live wiki</a></p>`,
      );
      return;
    }
    sendJson(
      res,
      503,
      { error: busy ? 'server-busy' : 'draft-unavailable', message },
      busy ? { 'Retry-After': '60' } : {},
    );
  }

  function chosenTarget(req: IncomingMessage): EditTarget | undefined {
    const value = req.headers[EDITS_HEADER];
    return isInternalRequest(req) && isEditTarget(value) ? value : undefined;
  }

  function chosenDraft(req: IncomingMessage): string | undefined {
    const value = req.headers[EDITS_DRAFT_HEADER];
    return isInternalRequest(req) && typeof value === 'string' && DRAFT_SLUG.test(value)
      ? value
      : undefined;
  }

  function agentTarget(
    owner: SessionUser,
    session: string | undefined,
    chosen: EditTarget | undefined,
    named: string | undefined,
  ): Promise<DraftRecord> | 'not-open' | undefined {
    if (session !== undefined) {
      const stuck = openDraft(sticky.get(session));
      return stuck === undefined ? undefined : Promise.resolve(stuck);
    }
    if (named !== undefined) {
      const draft = openDraft(named);
      return draft === undefined ? 'not-open' : Promise.resolve(draft);
    }
    if (chosen === 'live') return undefined;
    const viewed = openDraft(lastView.get(owner.id) ?? undefined);
    if (viewed !== undefined) return Promise.resolve(viewed);
    const mode = chosen ?? service.agentMode(owner.id);
    return mode === 'draft' ? service.agentDraft(owner) : undefined;
  }

  function routeAgent(req: IncomingMessage, res: ServerResponse): boolean {
    const owner = deps.agentOwner(req);
    if (owner === undefined) return false;
    const session = req.headers[MCP_SESSION_HEADER];
    const target = agentTarget(
      owner,
      typeof session === 'string' ? session : undefined,
      chosenTarget(req),
      chosenDraft(req),
    );
    if (target === undefined) return false;
    if (target === 'not-open') {
      sendJson(res, 409, {
        error: 'draft-not-open',
        message: 'That draft is not open: it was published, discarded or never existed.',
      });
      return true;
    }
    target
      .then(async (draft) => {
        const socket = await instances.ensure(draft);
        instances.touch(draft.slug);
        proxyRequest(req, res, socket, {
          extraHeaders: {
            ...internalRequestHeaders(),
            [PROXIED_PRINCIPAL_HEADER]: encodeProxiedUser(owner),
          },
          onResponse: (_status, headers) => {
            const id = headers[MCP_SESSION_HEADER];
            if (typeof id === 'string') {
              if (sticky.size >= MAX_STICKY) {
                const oldest = sticky.keys().next().value;
                if (oldest !== undefined) sticky.delete(oldest);
              }
              sticky.set(id, draft.slug);
            }
            return undefined;
          },
        });
      })
      .catch((err: unknown) => unreachable(req, res, err));
    return true;
  }

  function handleRequest(req: IncomingMessage, res: ServerResponse): boolean {
    const { path } = pathOf(req);
    if (path === '/mcp' || path.startsWith('/mcp/')) return routeAgent(req, res);
    if (path.startsWith('/api/gitquire/drafts') || path === '/api/gitquire/view') {
      api(req, res, path).catch((err: unknown) => fail(res, err));
      return true;
    }
    const url = new URL(req.url ?? '/', 'http://gitquire.invalid');
    const wanted = url.searchParams.get('draft');
    if (
      wanted !== null &&
      (req.method === 'GET' || req.method === 'HEAD') &&
      !path.startsWith('/api/')
    ) {
      url.searchParams.delete('draft');
      const target = openDraft(isSlug(wanted) ? wanted : undefined)?.slug ?? null;
      rememberView(req, target);
      redirect(res, prefixed(req, `${url.pathname}${url.search}`), viewHeaders(target));
      return true;
    }
    if (servedByLive(path)) return false;
    const slug = viewOf(req);
    if (slug === undefined) return false;
    const draft = openDraft(slug);
    if (draft === undefined) {
      if (wantsPage(req)) {
        const here = new URL(req.url ?? '/', 'http://gitquire.invalid');
        redirect(
          res,
          prefixed(req, safeNextPath(`${here.pathname}${here.search}`)),
          viewHeaders(null),
        );
        return true;
      }
      sendJson(res, 409, {
        error: 'draft-closed',
        message: 'This draft was published or discarded. Reload to go back to the live wiki.',
      });
      return true;
    }
    instances
      .ensure(draft)
      .then((socket) => {
        instances.touch(draft.slug);
        proxyRequest(req, res, socket, { extraHeaders: childHeaders(req) });
      })
      .catch((err: unknown) => unreachable(req, res, err));
    return true;
  }

  function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const { path } = pathOf(req);
    if (servedByLive(path)) return false;
    const slug = viewOf(req);
    if (slug === undefined) return false;
    const draft = openDraft(slug);
    if (draft === undefined) {
      socket.write('HTTP/1.1 409 Conflict\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return true;
    }
    if (service.isClosing(draft.slug)) {
      socket.write(
        'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
      );
      socket.destroy();
      return true;
    }
    instances
      .ensure(draft)
      .then((target) => {
        const release = instances.hold(draft.slug);
        proxyUpgrade(req, socket, head, target, release, childHeaders(req));
      })
      .catch((err: unknown) => {
        deps.log.error({ err }, '[gitquire-drafts] could not open a draft for live editing');
        socket.destroy();
      });
    return true;
  }

  return { handleRequest, handleUpgrade, busyAnswers: () => busyAnswers };
}
