import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { DraftSummary } from '@/lib/gitquire/drafts-api';
import type { ReviewState } from '@/lib/gitquire/reviews-api';
import { DraftDialogs } from '../gitquire-drafts/DraftDialogs';
import { closeDraftDialog, openDraftDialog } from '../gitquire-drafts/draft-dialogs-store';
import { ReviewSummary } from '../gitquire-drafts/ReviewSummary';
import { ReviewView } from './ReviewView';
import {
  draftFixture,
  EXPENSES,
  RATES,
  stateFixture,
  TRAVEL,
  threadFixture,
  verdictFixture,
} from './review-fixtures.test-helper';
import { closeReview, openReview } from './review-view-store';

interface Call {
  method: string;
  path: string;
  body: unknown;
}

const calls: Call[] = [];
let me: string;
let draft: DraftSummary;
let review: ReviewState;

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mineComment(id: string, body: string) {
  return { id, login: 'dora', at: '2026-12-08T09:00:00Z', body, origin: 'gitquire' as const };
}

beforeEach(() => {
  calls.length = 0;
  me = 'dora';
  draft = draftFixture();
  review = stateFixture({
    threads: [
      threadFixture({ comments: [{ ...mineComment('rc-000001', 'One'), mine: true }] }),
      threadFixture({
        id: 'r-0000b2',
        path: RATES.path,
        suggestion: { replace: '28 €', status: 'open' },
        comments: [{ ...mineComment('rc-000002', 'Two'), mine: true }],
      }),
      threadFixture({
        id: 'r-0000c3',
        comments: [
          { ...mineComment('rc-000003', 'Three'), login: 'ben', mine: false },
          { ...mineComment('rc-000004', 'Four'), mine: true },
        ],
      }),
    ],
    verdicts: [
      verdictFixture({ login: 'ben', stale: true }),
      verdictFixture({ login: 'chris', verdict: 'changes' }),
      verdictFixture({ login: 'erik' }),
    ],
  });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'https://wiki.example.com');
      const method = init.method ?? 'GET';
      const body = init.body === undefined ? undefined : JSON.parse(String(init.body));
      calls.push({ method, path: url.pathname, body });
      const base = '/api/gitquire/drafts/q4-travel';
      if (url.pathname === '/api/gitquire/drafts') {
        return json({ enabled: true, me, viewing: null, drafts: [draft] });
      }
      if (url.pathname === '/api/gitquire/drafts/current') {
        return json({ viewing: null, drift: null, closed: null });
      }
      if (url.pathname === '/api/gitquire/repository') {
        return json({
          repository: { owner: 'acme', name: 'handbook', url: 'https://github.com/acme/handbook' },
        });
      }
      if (url.pathname === '/api/gitquire/people') return json({ people: [], me });
      if (url.pathname === `${base}/changes`) return json({ pages: [TRAVEL, RATES, EXPENSES] });
      if (url.pathname === `${base}/review-state`) return json(review);
      if (url.pathname === `${base}/review`) {
        return json({ draft, verdicts: review.verdicts });
      }
      if (url.pathname === `${base}/again`) {
        draft = {
          ...draft,
          requests: [
            ...draft.requests,
            {
              id: 'q2',
              by: { id: 1, login: 'anna' },
              logins: body.logins,
              note: '',
              at: '2026-12-09T10:00:00Z',
              again: true,
            },
          ],
        };
        return json({ draft });
      }
      return json({}, 404);
    }),
  );
});

afterEach(() => {
  act(() => {
    closeReview();
    closeDraftDialog();
  });
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

async function openTravelReview() {
  act(() => openReview('q4-travel'));
  render(<ReviewView />);
  return screen.findByTestId('review-diff');
}

describe('finish review', () => {
  test('counts my comments and suggestions and says the note also goes to the pull request', async () => {
    await openTravelReview();
    await userEvent.click(screen.getByRole('button', { name: 'Finish review' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Finish your review' }));
    expect(
      dialog.getByText(
        'You left 2 comments and 1 suggested change. They are already visible to Anna.',
      ),
    ).toBeTruthy();
    expect(dialog.getByText('No verdict. Anna sees your comments.')).toBeTruthy();
    expect(
      dialog.getByText(
        'Also added to the pull request on GitHub, as a comment from GitQuire that names you.',
      ),
    ).toBeTruthy();
    await userEvent.click(dialog.getByRole('radio', { name: /Approve/ }));
    await userEvent.type(dialog.getByRole('textbox'), 'Looks good');
    await userEvent.click(dialog.getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(calls.find((call) => call.path.endsWith('/review'))?.body).toEqual({
        verdict: 'approved',
        note: 'Looks good',
      }),
    );
  });

  test('opens from the draft bar entry point with the chosen verdict and needs a note for changes', async () => {
    draft = draftFixture({ pullUrl: null });
    review = stateFixture({ threads: [] });
    render(<DraftDialogs />);
    act(() => openDraftDialog({ kind: 'review', draft, verdict: 'changes' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Finish your review' }));
    expect(
      await dialog.findByText('You left no comments. Anna sees your verdict and note.'),
    ).toBeTruthy();
    expect(dialog.queryByText(/Also added to the pull request/)).toBeNull();
    const send = dialog.getByRole('button', { name: 'Ask for changes' });
    expect(send).toHaveProperty('disabled', true);
    await userEvent.type(dialog.getByRole('textbox'), 'Fix the rates');
    await userEvent.click(send);
    await waitFor(() =>
      expect(calls.find((call) => call.path.endsWith('/review'))?.body).toEqual({
        verdict: 'changes',
        note: 'Fix the rates',
      }),
    );
  });
});

describe('stale verdicts', () => {
  test('lets the author ask stale and changes-requesting reviewers to look again', async () => {
    me = 'anna';
    await openTravelReview();
    const chips = within(screen.getByRole('list', { name: 'Reviewers' }));
    expect(chips.getByText('approved an earlier version')).toBeTruthy();
    const buttons = chips.getAllByRole('button', { name: 'Ask to look again' });
    expect(buttons).toHaveLength(2);
    await userEvent.click(buttons[0] as HTMLElement);
    await waitFor(() =>
      expect(calls.find((call) => call.path.endsWith('/again'))?.body).toEqual({
        logins: ['ben'],
        note: '',
      }),
    );
    expect(await chips.findByText('asked to look again')).toBeTruthy();
    expect(chips.getAllByRole('button', { name: 'Ask to look again' })).toHaveLength(1);
  });

  test('offers no look-again action to reviewers', async () => {
    await openTravelReview();
    const chips = within(screen.getByRole('list', { name: 'Reviewers' }));
    expect(chips.queryByRole('button', { name: 'Ask to look again' })).toBeNull();
  });

  test('focuses the thread named in the address', async () => {
    window.history.replaceState(null, '', '/?review=q4-travel&thread=r-0000b2');
    render(<ReviewView />);
    await waitFor(() => {
      const thread = document.querySelector('[data-review-thread="r-0000b2"]');
      expect(thread?.className).toContain('border-primary');
    });
    expect(window.location.search).toBe('?review=q4-travel');
  });

  test('still shows the changes when the focused thread is on a page that no longer changed', async () => {
    review = {
      ...review,
      threads: [...review.threads, threadFixture({ id: 'r-0000d4', path: 'travel/old.md' })],
    };
    window.history.replaceState(null, '', '/?review=q4-travel&thread=r-0000d4');
    render(<ReviewView />);
    await waitFor(() => expect(window.location.search).toBe('?review=q4-travel'));
    expect(await screen.findByTestId('review-diff')).toBeTruthy();
    expect(screen.queryByText('Nothing has changed in this draft yet.')).toBeNull();
  });
});

describe('review summary', () => {
  test('shows approvals, stale approvals, changes, open threads and a request', () => {
    render(
      <ReviewSummary
        draft={{
          status: 'review',
          reviews: [],
          review: { approvals: 1, staleApprovals: 1, changes: 1, openThreads: 3, requested: true },
        }}
      />,
    );
    const summary = within(screen.getByTestId('review-summary'));
    expect(summary.getByText('1 approval')).toBeTruthy();
    expect(summary.getByText('1 approved an earlier version')).toBeTruthy();
    expect(summary.getByText('1 asked for changes')).toBeTruthy();
    expect(summary.getByText('3 open')).toBeTruthy();
    expect(summary.getByText('your review is requested')).toBeTruthy();
  });

  test('sums up old verdicts on a closed draft from its record', () => {
    render(
      <ReviewSummary
        draft={{
          status: 'published',
          reviews: [
            { login: 'bob', verdict: 'approved', note: '', at: '2026-01-01T00:00:00Z' },
            { login: 'carol', verdict: 'changes', note: 'Fix it', at: '2026-01-02T00:00:00Z' },
          ],
        }}
      />,
    );
    const summary = within(screen.getByTestId('review-summary'));
    expect(summary.getByText('1 approval')).toBeTruthy();
    expect(summary.getByText('1 asked for changes')).toBeTruthy();
    expect(summary.queryByText('your review is requested')).toBeNull();
  });

  test('shows nothing for a draft without review activity', () => {
    const { container } = render(<ReviewSummary draft={{ status: 'draft', reviews: [] }} />);
    expect(container.textContent).toBe('');
  });
});
