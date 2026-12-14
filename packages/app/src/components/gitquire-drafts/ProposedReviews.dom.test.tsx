import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { DraftSummary } from '@/lib/gitquire/drafts-api';
import type { ProposalSummary } from '@/lib/gitquire/proposals-api';
import { refreshProposals } from '@/lib/gitquire/proposals-store';
import { ReviewView } from '../gitquire-review/ReviewView';
import { draftFixture, stateFixture, TRAVEL } from '../gitquire-review/review-fixtures.test-helper';
import { closeReview, openReview, reviewSlugSnapshot } from '../gitquire-review/review-view-store';
import { DraftsOverviewDialog } from './DraftsOverviewDialog';

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function proposal(overrides: Partial<ProposalSummary>): ProposalSummary {
  return {
    slug: 'pr-412',
    number: 412,
    title: 'Fix typos in API guide',
    url: 'https://github.com/acme/handbook/pull/412',
    branch: 'docs/typos',
    headRepo: 'acme/handbook',
    fork: false,
    hostDraft: false,
    author: { id: 9, login: 'lena' },
    requested: [],
    waiting: false,
    pages: [TRAVEL],
    reviews: [],
    updatedAt: '2026-12-08T10:00:00Z',
    ...overrides,
  };
}

let drafts: DraftSummary[];
let proposals: ProposalSummary[];
const paths: string[] = [];

beforeEach(() => {
  paths.length = 0;
  drafts = [
    draftFixture({
      requests: [
        { id: 'q1', by: { id: 1, login: 'anna' }, logins: ['dora'], note: '', at: '2026-12-08' },
      ],
    }),
    draftFixture({
      slug: 'mine',
      title: 'My notes',
      status: 'draft',
      author: { id: 2, login: 'dora' },
    }),
  ];
  proposals = [
    proposal({}),
    proposal({
      slug: 'pr-415',
      number: 415,
      title: 'Add Spanish glossary',
      fork: true,
      branch: 'main',
      headRepo: 'mvidal/handbook',
      author: { id: 10, login: 'mvidal' },
      requested: ['dora'],
      waiting: true,
    }),
  ];
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = new URL(input, 'https://wiki.example.com');
      paths.push(url.pathname);
      if (url.pathname === '/api/gitquire/drafts') {
        return json({ enabled: true, me: 'dora', viewing: null, drafts });
      }
      if (url.pathname === '/api/gitquire/drafts/current') {
        return json({ viewing: null, drift: null, closed: null });
      }
      if (url.pathname === '/api/gitquire/drafts/proposals') {
        return json({ host: 'github', proposals });
      }
      if (url.pathname === '/api/gitquire/drafts/pr-415/changes') return json({ pages: [TRAVEL] });
      if (url.pathname === '/api/gitquire/drafts/pr-415/review-state') {
        return json(stateFixture({ slug: 'pr-415', threads: [], verdicts: [] }));
      }
      return json({}, 404);
    }),
  );
});

afterEach(() => {
  act(() => closeReview());
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('drafts and reviews overview', () => {
  test('starts on Waiting for me with the requested draft and the requested proposal', async () => {
    render(<DraftsOverviewDialog />);
    const column = await screen.findByTestId('proposed-column');
    expect(within(column).getByText(/Proposed on GitHub/)).toBeTruthy();
    await waitFor(() => expect(within(column).getAllByTestId('proposal-card')).toHaveLength(1));
    expect(within(column).getByText('Add Spanish glossary')).toBeTruthy();
    expect(within(column).getByText(/review only/)).toBeTruthy();
    expect(within(column).queryByRole('button', { name: 'Open as draft' })).toBeNull();
    expect(screen.getByText('Q4 travel policy')).toBeTruthy();
    expect(screen.queryByText('My notes')).toBeNull();
  });

  test('All open shows every proposal, and only same-repository ones can be opened as drafts', async () => {
    render(<DraftsOverviewDialog />);
    await screen.findByTestId('proposed-column');
    await userEvent.click(screen.getByRole('tab', { name: /All open/ }));
    const column = screen.getByTestId('proposed-column');
    await waitFor(() => expect(within(column).getAllByTestId('proposal-card')).toHaveLength(2));
    expect(within(column).getAllByRole('button', { name: 'Open as draft' })).toHaveLength(1);
    expect(screen.getByText('My notes')).toBeTruthy();
    const fork = within(column).getAllByTestId('proposal-card')[1] as HTMLElement;
    await userEvent.click(within(fork).getByRole('button', { name: 'Review' }));
    expect(reviewSlugSnapshot()).toBe('pr-415');
  });
});

describe('reviewing a proposed pull request', () => {
  test('opens the review view with the changes and a review-only notice', async () => {
    await refreshProposals();
    act(() => openReview('pr-415'));
    render(<ReviewView />);
    expect(await screen.findByTestId('proposal-notice')).toBeTruthy();
    expect(screen.getByTestId('proposal-notice').textContent).toMatch(/another repository/);
    await waitFor(() => expect(paths).toContain('/api/gitquire/drafts/pr-415/changes'));
    expect(screen.getByRole('dialog', { name: /Add Spanish glossary/ })).toBeTruthy();
  });
});
