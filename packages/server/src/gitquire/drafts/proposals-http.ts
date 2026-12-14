import type { IncomingMessage, ServerResponse } from 'node:http';
import type { SessionUser } from '../access-gate.ts';
import { sendJson } from '../http-util.ts';
import { handleReviewRequest, isAgentRequest, reviewRoute } from '../reviews/http.ts';
import { isVerdictKind } from '../reviews/model.ts';
import type { ReviewService } from '../reviews/service.ts';
import { proposalNumber } from './model.ts';
import type { Proposals } from './proposals.ts';
import { DraftError, type DraftService } from './service.ts';

const PROPOSAL_PATH_RE = /^\/api\/gitquire\/drafts\/(pr-[0-9]+)\/(.+)$/;
const MAX_NOTE = 2000;

export function proposalPathSlug(path: string): string | undefined {
  const match = PROPOSAL_PATH_RE.exec(path);
  const slug = match?.[1];
  return slug !== undefined && proposalNumber(slug) !== undefined ? slug : undefined;
}

export interface ProposalRequestDeps {
  proposals: Proposals;
  drafts: DraftService;
  reviews: ReviewService | undefined;
  user: SessionUser;
  readBody: () => Promise<Record<string, unknown>>;
}

function reviewOnly(): never {
  throw new DraftError(
    409,
    'review-only',
    'This change was proposed on the host. Open it as a draft before changing it.',
  );
}

function verdictNote(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > MAX_NOTE) {
    throw new DraftError(400, 'invalid-note', 'The note is too long.');
  }
  return value;
}

export async function handleProposalRequest(
  deps: ProposalRequestDeps,
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  slug: string,
): Promise<void> {
  const { proposals, user } = deps;
  const method = req.method ?? 'GET';
  const action = path.slice(`/api/gitquire/drafts/${slug}/`.length);

  await proposals.refresh();
  if (!proposals.has(slug)) {
    throw new DraftError(404, 'draft-not-found', 'This pull request is no longer open.');
  }
  if (/^threads\/r-[0-9a-f]{6}\/suggestion$/.test(action)) reviewOnly();
  const route = reviewRoute(path);
  if (route !== undefined) {
    if (deps.reviews === undefined) throw new DraftError(404, 'not-found', 'Reviews are off.');
    await proposals.prepare(slug);
    await handleReviewRequest(deps.reviews, req, res, route, user, deps.readBody);
    return;
  }
  if (action === 'changes') {
    if (method !== 'GET') throw new DraftError(405, 'method-not-allowed', 'Use GET.');
    await proposals.prepare(slug);
    sendJson(res, 200, { pages: proposals.changes(slug) });
    return;
  }
  if (method !== 'POST') throw new DraftError(405, 'method-not-allowed', 'Use POST.');
  if (action === 'review') {
    if (isAgentRequest(req)) {
      throw new DraftError(403, 'agents-not-allowed', 'Assistants cannot give a verdict.');
    }
    if (deps.reviews === undefined) throw new DraftError(404, 'not-found', 'Reviews are off.');
    const body = await deps.readBody();
    if (!isVerdictKind(body.verdict)) {
      throw new DraftError(400, 'invalid-verdict', 'Choose "approved", "changes" or "comment".');
    }
    await proposals.prepare(slug);
    const result = deps.reviews.verdict(
      slug,
      { user, agent: false },
      body.verdict,
      verdictNote(body.note),
    );
    sendJson(res, 200, { draft: proposals.summary(slug), verdicts: result.verdicts });
    return;
  }
  if (action === 'adopt') {
    if (isAgentRequest(req)) {
      throw new DraftError(403, 'agents-not-allowed', 'Assistants cannot open a draft.');
    }
    const input = await proposals.adoption(slug);
    const draft = await deps.drafts.adopt(input);
    proposals.forget(slug);
    sendJson(res, 200, { draft: deps.drafts.summary(draft) });
    return;
  }
  reviewOnly();
}
