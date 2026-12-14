import { describe, expect, test } from 'vitest';
import type { DraftSummary } from './drafts-api';
import { draftWaitingForMe, isProposalSlug, proposalAsDraft } from './proposals-api';

function draft(overrides: Partial<DraftSummary>): DraftSummary {
  return {
    slug: 'plan',
    branch: 'draft/plan',
    title: 'Plan',
    status: 'review',
    author: { id: 1, login: 'anna' },
    createdAt: '',
    updatedAt: '',
    base: 'main',
    pullUrl: null,
    reviews: [],
    requests: [],
    pages: [],
    agent: false,
    closedAt: null,
    closedBy: null,
    ...overrides,
  };
}

const asked = {
  id: 'r',
  by: { id: 1, login: 'anna' },
  logins: ['Dora'],
  note: '',
  at: '2026-12-02',
};

describe('waiting for me', () => {
  test('a draft in review that asked me, until I give a verdict after the request', () => {
    expect(draftWaitingForMe(draft({ requests: [asked] }), 'dora')).toBe(true);
    const later = { login: 'dora', verdict: 'approved' as const, note: '', at: '2026-12-03' };
    expect(draftWaitingForMe(draft({ requests: [asked], reviews: [later] }), 'dora')).toBe(false);
    const earlier = { ...later, at: '2026-12-01' };
    expect(draftWaitingForMe(draft({ requests: [asked], reviews: [earlier] }), 'dora')).toBe(true);
    expect(draftWaitingForMe(draft({}), 'dora')).toBe(false);
  });

  test('uses the server review summary when it is there', () => {
    expect(draftWaitingForMe({ ...draft({}), review: { requested: true } }, 'dora')).toBe(true);
    expect(
      draftWaitingForMe({ ...draft({ requests: [asked] }), review: { requested: false } }, 'dora'),
    ).toBe(false);
  });

  test('an assistant draft made for me waits for me, my own draft in review does not', () => {
    const agent = draft({ status: 'draft', agent: true, author: { id: 2, login: 'dora' } });
    expect(draftWaitingForMe(agent, 'dora')).toBe(true);
    expect(
      draftWaitingForMe(draft({ author: { id: 2, login: 'dora' }, requests: [asked] }), 'dora'),
    ).toBe(false);
  });
});

describe('proposal helpers', () => {
  test('recognises proposal slugs and turns a proposal into a draft for the review view', () => {
    expect(isProposalSlug('pr-12')).toBe(true);
    expect(isProposalSlug('pr-12-2')).toBe(false);
    expect(isProposalSlug('plan')).toBe(false);
    const shown = proposalAsDraft({
      slug: 'pr-12',
      number: 12,
      title: 'Typos',
      url: 'https://github.com/o/r/pull/12',
      branch: 'docs/typos',
      headRepo: 'o/r',
      fork: false,
      hostDraft: false,
      author: { id: 9, login: 'lena' },
      requested: [],
      waiting: false,
      pages: [{ path: 'a.md', change: 'modified' }],
      reviews: [],
      updatedAt: '2026-12-08',
    });
    expect(shown).toMatchObject({
      slug: 'pr-12',
      status: 'review',
      pullUrl: 'https://github.com/o/r/pull/12',
      author: { login: 'lena' },
    });
  });
});
