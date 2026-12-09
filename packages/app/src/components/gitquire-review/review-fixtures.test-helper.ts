import type { DraftSummary, PageChange } from '@/lib/gitquire/drafts-api';
import type { ReviewState, ReviewThread, Verdict } from '@/lib/gitquire/reviews-api';

const DRAFT_TITLE = 'Q4 travel policy';

export const TRAVEL: PageChange = {
  path: 'policies/Travel policy.md',
  change: 'modified',
  before:
    '# Travel policy\n\nBook trains for trips under five hours.\n\nHotels may cost up to 130 € a night.\n',
  after:
    '# Travel policy\n\nBook trains for trips under six hours.\n\nHotels may cost up to 150 € a night. The meal allowance is 30 € a day.\n',
};

export const RATES: PageChange = {
  path: 'policies/Per-diem rates 2027.md',
  change: 'added',
  before: null,
  after: '# Per-diem rates 2027\n\nGermany: 28 €.\n',
};

export const EXPENSES: PageChange = {
  path: 'policies/Expenses 2023.md',
  change: 'deleted',
  before: '# Expenses 2023\n\nOld rules.\n',
  after: null,
};

export function draftFixture(overrides: Partial<DraftSummary> = {}): DraftSummary {
  return {
    slug: 'q4-travel',
    branch: 'draft/q4-travel',
    title: DRAFT_TITLE,
    status: 'review',
    author: { id: 1, login: 'anna', name: 'Anna' },
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-08T10:00:00Z',
    base: 'main',
    pullUrl: 'https://github.com/acme/handbook/pull/7',
    reviews: [],
    requests: [
      {
        id: 'q1',
        by: { id: 1, login: 'anna' },
        logins: ['ben', 'chris', 'dora'],
        note: '',
        at: '',
      },
    ],
    pages: [TRAVEL, RATES, EXPENSES].map(({ path, change }) => ({ path, change })),
    agent: false,
    closedAt: null,
    closedBy: null,
    ...overrides,
  };
}

export function threadFixture(overrides: Partial<ReviewThread> = {}): ReviewThread {
  return {
    id: 'r-a1b2c3',
    draft: 'q4-travel',
    path: TRAVEL.path,
    anchor: {
      quote: '30 € a day',
      prefix: 'The meal allowance is ',
      suffix: '.\n',
      side: 'new',
      atSha: 'head1',
    },
    comments: [
      {
        id: 'rc-000001',
        login: 'ben',
        at: '2026-12-08T08:00:00Z',
        body: 'Is 30 € still right? Finance said 28 € for 2027.',
        origin: 'gitquire',
        mine: false,
      },
    ],
    ...overrides,
  };
}

export function verdictFixture(overrides: Partial<Verdict> = {}): Verdict {
  return {
    login: 'ben',
    verdict: 'approved',
    note: '',
    at: '2026-12-08T09:00:00Z',
    atSha: 'head1',
    source: 'gitquire',
    stale: false,
    ...overrides,
  };
}

export function stateFixture(overrides: Partial<ReviewState> = {}): ReviewState {
  return {
    slug: 'q4-travel',
    headSha: 'head1',
    threads: [threadFixture()],
    verdicts: [verdictFixture()],
    viewed: {},
    changedSinceViewed: [],
    ...overrides,
  };
}
