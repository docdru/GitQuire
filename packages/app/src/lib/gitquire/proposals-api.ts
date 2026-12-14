import { type ApiDeps, GitQuireApiError, gitquireRequest } from './branch-api';
import type { ChangedPage, DraftReview, DraftSummary } from './drafts-api';

export type ProposalHost = 'github' | 'forgejo';

export interface ProposalSummary {
  slug: string;
  number: number;
  title: string;
  url: string;
  branch: string;
  headRepo: string;
  fork: boolean;
  hostDraft: boolean;
  author: { id: number; login: string };
  requested: string[];
  waiting: boolean;
  pages: ChangedPage[];
  reviews: DraftReview[];
  updatedAt: string;
}

export interface ProposalList {
  host: ProposalHost | null;
  proposals: ProposalSummary[];
}

const NONE: ProposalList = { host: null, proposals: [] };
const PROPOSAL_SLUG = /^pr-[1-9][0-9]{0,8}$/;

export function isProposalSlug(slug: string): boolean {
  return PROPOSAL_SLUG.test(slug);
}

export async function fetchProposals(deps: ApiDeps = {}): Promise<ProposalList> {
  try {
    return await gitquireRequest<ProposalList>('/api/gitquire/drafts/proposals', {}, deps);
  } catch (err) {
    if (err instanceof GitQuireApiError && (err.status === 404 || err.status === 401)) {
      return NONE;
    }
    throw err;
  }
}

export async function adoptProposal(slug: string, deps: ApiDeps = {}): Promise<DraftSummary> {
  const result = await gitquireRequest<{ draft: DraftSummary }>(
    `/api/gitquire/drafts/${encodeURIComponent(slug)}/adopt`,
    { method: 'POST', body: {} },
    deps,
  );
  return result.draft;
}

export function proposalAsDraft(proposal: ProposalSummary): DraftSummary {
  return {
    slug: proposal.slug,
    branch: proposal.branch,
    title: proposal.title,
    status: 'review',
    author: proposal.author,
    createdAt: proposal.updatedAt,
    updatedAt: proposal.updatedAt,
    base: '',
    pullUrl: proposal.url,
    reviews: proposal.reviews,
    requests: [],
    pages: proposal.pages,
    agent: false,
    closedAt: null,
    closedBy: null,
  };
}

export function draftWaitingForMe(
  draft: Pick<DraftSummary, 'status' | 'author' | 'agent' | 'requests' | 'reviews'> & {
    review?: { requested?: boolean };
  },
  me: string,
): boolean {
  const login = me.toLowerCase();
  if (login === '') return false;
  const mine = draft.author.login.toLowerCase() === login;
  if (draft.status === 'draft') return draft.agent && mine;
  if (draft.status !== 'review' || mine) return false;
  if (draft.review?.requested !== undefined) return draft.review.requested;
  const asked = draft.requests
    .filter((request) => request.logins.some((entry) => entry.toLowerCase() === login))
    .map((request) => request.at)
    .sort()
    .at(-1);
  if (asked === undefined) return false;
  const given = draft.reviews.find((review) => review.login.toLowerCase() === login);
  return given === undefined || given.at < asked;
}
