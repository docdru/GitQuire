import type { IncomingMessage, ServerResponse } from 'node:http';
import { MCP_HOSTED_AGENT_HEADER } from '../../mcp/agent-identity.ts';
import type { SessionUser } from '../access-gate.ts';
import { DraftError } from '../drafts/service.ts';
import { sendJson } from '../http-util.ts';
import {
  type Checked,
  checkAnchor,
  checkBody,
  checkSuggestion,
  isSuggestionDecision,
} from './model.ts';
import type { ReviewActor, ReviewService } from './service.ts';

export const REVIEW_AGENT_HEADER = 'x-gitquire-agent';

const ROUTE_RE =
  /^\/api\/gitquire\/drafts\/([a-z0-9-]+)\/(review-state|viewed|threads)(?:\/(r-[0-9a-f]{6})(?:\/(comments|resolve|suggestion)(?:\/(rc-[0-9a-f]{6}))?)?)?$/;

interface ReviewRoute {
  slug: string;
  kind: 'review-state' | 'viewed' | 'threads';
  thread?: string;
  sub?: 'comments' | 'resolve' | 'suggestion';
  comment?: string;
}

export function reviewRoute(path: string): ReviewRoute | undefined {
  const match = ROUTE_RE.exec(path);
  if (match === null) return undefined;
  return {
    slug: match[1] as string,
    kind: match[2] as ReviewRoute['kind'],
    ...(match[3] === undefined ? {} : { thread: match[3] }),
    ...(match[4] === undefined ? {} : { sub: match[4] as NonNullable<ReviewRoute['sub']> }),
    ...(match[5] === undefined ? {} : { comment: match[5] }),
  };
}

export function isAgentRequest(req: IncomingMessage): boolean {
  return (
    req.headers[REVIEW_AGENT_HEADER] !== undefined ||
    req.headers[MCP_HOSTED_AGENT_HEADER] !== undefined
  );
}

function valid<T>(checked: Checked<T>, code: string): T {
  if (!checked.ok) throw new DraftError(400, code, checked.message);
  return checked.value;
}

function notAllowed(): never {
  throw new DraftError(405, 'method-not-allowed', 'This method is not allowed here.');
}

export async function handleReviewRequest(
  reviews: ReviewService,
  req: IncomingMessage,
  res: ServerResponse,
  route: ReviewRoute,
  user: SessionUser,
  readBody: () => Promise<Record<string, unknown>>,
): Promise<void> {
  const method = req.method ?? 'GET';
  const actor: ReviewActor = { user, agent: isAgentRequest(req) };
  const { slug } = route;

  if (route.kind === 'review-state') {
    if (method !== 'GET') notAllowed();
    sendJson(res, 200, reviews.state(slug, user));
    return;
  }
  if (route.kind === 'viewed') {
    if (method !== 'POST') notAllowed();
    const body = await readBody();
    if (typeof body.path !== 'string' || typeof body.viewed !== 'boolean') {
      throw new DraftError(400, 'invalid-viewed', 'Send the page and whether it was viewed.');
    }
    sendJson(res, 200, reviews.setViewed(slug, actor, body.path, body.viewed));
    return;
  }
  if (route.thread === undefined) {
    if (method !== 'POST') notAllowed();
    const body = await readBody();
    if (typeof body.path !== 'string') {
      throw new DraftError(400, 'invalid-path', 'Choose a page this draft changes.');
    }
    const suggestion = valid(checkSuggestion(body.suggestion), 'invalid-suggestion');
    const thread = reviews.createThread(slug, actor, {
      path: body.path,
      anchor: valid(checkAnchor(body.anchor), 'invalid-anchor'),
      body: valid(checkBody(body.body), 'invalid-body'),
      ...(suggestion === undefined ? {} : { suggestion }),
    });
    sendJson(res, 201, thread);
    return;
  }
  const id = route.thread;
  if (route.sub === 'resolve' && route.comment === undefined) {
    if (method !== 'POST') notAllowed();
    const body = await readBody();
    if (typeof body.resolved !== 'boolean') {
      throw new DraftError(400, 'invalid-resolved', 'Say whether the thread is resolved.');
    }
    sendJson(res, 200, reviews.resolve(slug, id, actor, body.resolved));
    return;
  }
  if (route.sub === 'suggestion' && route.comment === undefined) {
    if (method !== 'POST') notAllowed();
    const body = await readBody();
    if (!isSuggestionDecision(body.decision)) {
      throw new DraftError(400, 'invalid-decision', 'Choose "accept" or "reject".');
    }
    sendJson(res, 200, await reviews.decideSuggestion(slug, id, actor, body.decision));
    return;
  }
  if (route.sub === 'comments' && route.comment === undefined) {
    if (method !== 'POST') notAllowed();
    const body = await readBody();
    sendJson(res, 200, reviews.reply(slug, id, actor, valid(checkBody(body.body), 'invalid-body')));
    return;
  }
  if (route.sub === 'comments' && route.comment !== undefined) {
    if (method === 'PATCH') {
      const body = await readBody();
      const text = valid(checkBody(body.body), 'invalid-body');
      sendJson(res, 200, reviews.editComment(slug, id, route.comment, actor, text));
      return;
    }
    if (method === 'DELETE') {
      reviews.deleteComment(slug, id, route.comment, actor);
      sendJson(res, 200, { ok: true });
      return;
    }
    notAllowed();
  }
  throw new DraftError(404, 'not-found', 'Unknown review request.');
}
