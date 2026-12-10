import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { DraftSummary } from '@/lib/gitquire/drafts-api';
import type { ReviewComment, ReviewState } from '@/lib/gitquire/reviews-api';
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
import { closeReview, openReview, reviewSlugSnapshot } from './review-view-store';

interface Call {
  method: string;
  path: string;
  body: unknown;
}

const calls: Call[] = [];
let review: ReviewState;
let draft: DraftSummary;
let reviewFails: boolean;
let verdictRefused: boolean;
let suggestionOutdated: boolean;

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function setCompact(compact: boolean): void {
  const stub = (query: string) =>
    ({
      matches: compact,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
  vi.stubGlobal('matchMedia', stub);
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: stub });
}

beforeEach(() => {
  calls.length = 0;
  draft = draftFixture();
  reviewFails = false;
  verdictRefused = false;
  suggestionOutdated = false;
  review = stateFixture({
    threads: [
      threadFixture({
        comments: [
          {
            id: 'rc-000001',
            login: 'lena',
            at: '2026-12-08T08:00:00Z',
            body: 'Could you add the source of the rates?',
            host: { id: 991, url: 'https://github.com/acme/handbook/pull/7#r991' },
            origin: 'host',
            mine: false,
          },
        ],
        host: { threadId: 'PRRT_1', pull: 7, synced: 'yes' },
      }),
      threadFixture({
        id: 'r-0000b2',
        anchor: { quote: 'six', prefix: 'under ', suffix: ' hours', side: 'new', atSha: 'head1' },
        comments: [
          {
            id: 'rc-000002',
            login: 'dora',
            at: '2026-12-08T09:00:00Z',
            body: 'Why six?',
            origin: 'gitquire',
            mine: true,
          },
        ],
        host: { threadId: '', pull: 7, synced: 'pending' },
      }),
      threadFixture({
        id: 'r-0000c3',
        resolved: { by: 'anna', at: '2026-12-08T09:30:00Z' },
        comments: [
          {
            id: 'rc-000003',
            login: 'ben',
            at: '2026-12-08T07:00:00Z',
            body: 'Done.',
            origin: 'gitquire',
            mine: false,
          },
        ],
      }),
    ],
    verdicts: [
      verdictFixture({ login: 'ben', stale: true }),
      verdictFixture({ login: 'chris', verdict: 'changes' }),
    ],
    viewed: { [RATES.path]: 'head1', [EXPENSES.path]: 'head0' },
    changedSinceViewed: [EXPENSES.path],
  });
  setCompact(false);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'https://wiki.example.com');
      const method = init.method ?? 'GET';
      const body = init.body === undefined ? undefined : JSON.parse(String(init.body));
      calls.push({ method, path: url.pathname, body });
      const base = '/api/gitquire/drafts/q4-travel';
      if (url.pathname === '/api/gitquire/drafts') {
        return json({ enabled: true, me: 'dora', viewing: null, drafts: [draft] });
      }
      if (url.pathname === '/api/gitquire/drafts/current') {
        return json({ viewing: null, drift: null, closed: null });
      }
      if (url.pathname === '/api/gitquire/repository') {
        return json({
          repository: { owner: 'acme', name: 'handbook', url: 'https://github.com/acme/handbook' },
        });
      }
      if (url.pathname === '/api/gitquire/people') return json({ people: [], me: 'dora' });
      if (url.pathname === `${base}/changes`) return json({ pages: [TRAVEL, RATES, EXPENSES] });
      if (url.pathname === `${base}/review-state`) {
        return reviewFails ? json({ error: 'not-found', message: 'Unknown.' }, 404) : json(review);
      }
      if (url.pathname === `${base}/review`) {
        if (verdictRefused) {
          return json({ error: 'own-draft', message: 'You cannot review your own draft.' }, 403);
        }
        review = {
          ...review,
          verdicts: [...review.verdicts, verdictFixture({ login: 'dora', verdict: body.verdict })],
        };
        return json({ draft });
      }
      if (url.pathname === `${base}/viewed`) {
        return json({ viewed: { ...review.viewed, [body.path]: 'head1' }, changedSinceViewed: [] });
      }
      const decided = /\/threads\/(r-[0-9a-f]{6})\/suggestion$/.exec(url.pathname);
      if (decided !== null) {
        if (suggestionOutdated) {
          return json({ error: 'suggestion-outdated', message: 'The passage changed.' }, 409);
        }
        const thread = review.threads.find((entry) => entry.id === decided[1]);
        if (thread?.suggestion === undefined) return json({}, 404);
        return json({
          ...thread,
          suggestion: {
            ...thread.suggestion,
            status: body.decision === 'accept' ? 'accepted' : 'rejected',
            decidedBy: 'dora',
            decidedAt: '2026-12-08T11:00:00Z',
          },
          resolved: { by: 'dora', at: '2026-12-08T11:00:00Z' },
        });
      }
      if (url.pathname === `${base}/threads`) {
        return json(
          threadFixture({
            id: 'r-0000d4',
            anchor: { ...body.anchor, atSha: 'head1' },
            comments: [
              {
                id: 'rc-000004',
                login: 'dora',
                at: '2026-12-08T10:00:00Z',
                body: body.body,
                origin: 'gitquire',
                mine: true,
              },
            ],
          }),
        );
      }
      return json({}, 404);
    }),
  );
});

afterEach(() => {
  act(() => closeReview());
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

describe('review view', () => {
  test('opens from the ?review= address', async () => {
    window.history.replaceState(null, '', '/?review=q4-travel#notes');
    render(<ReviewView />);
    expect(await screen.findByRole('heading', { name: 'Review “Q4 travel policy”' })).toBeTruthy();
    expect(reviewSlugSnapshot()).toBe('q4-travel');
    act(() => closeReview());
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#notes');
  });

  test('shows verdict chips with stale approvals and requested reviewers', async () => {
    await openTravelReview();
    const chips = within(screen.getByRole('list', { name: 'Reviewers' }));
    expect(chips.getByText('approved an earlier version')).toBeTruthy();
    expect(chips.getByText('asked for changes')).toBeTruthy();
    expect(chips.getByText('you')).toBeTruthy();
    expect(chips.getByText('requested')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Finish review' })).toBeTruthy();
  });

  test('lists changed pages with viewed ticks and pages changed since the last look', async () => {
    await openTravelReview();
    const list = within(screen.getByTestId('review-page-list'));
    expect(list.getByRole('checkbox', { name: 'Viewed: Per-diem rates 2027' })).toHaveProperty(
      'dataset.reviewViewed',
      'viewed',
    );
    expect(list.getByRole('checkbox', { name: 'Viewed: Expenses 2023' }).dataset.reviewViewed).toBe(
      'changed',
    );
    expect(list.getByText('1 of 3 pages viewed')).toBeTruthy();
    expect(list.getAllByText(/Changed since your last look/).length).toBeGreaterThan(0);

    await userEvent.click(list.getByRole('checkbox', { name: 'Viewed: Travel policy' }));
    await waitFor(() =>
      expect(
        list.getByRole('checkbox', { name: 'Viewed: Travel policy' }).dataset.reviewViewed,
      ).toBe('viewed'),
    );
    expect(calls.find((call) => call.path.endsWith('/viewed'))?.body).toEqual({
      path: TRAVEL.path,
      viewed: true,
    });
  });

  test('finishes a review and reloads the verdicts when the answer has none', async () => {
    await openTravelReview();
    await userEvent.click(screen.getByRole('button', { name: 'Finish review' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Finish your review' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Finish review' }));
    expect(calls.find((call) => call.path.endsWith('/review'))?.body).toEqual({
      verdict: 'comment',
      note: '',
    });
    const chips = within(screen.getByRole('list', { name: 'Reviewers' }));
    expect(await chips.findByText('commented')).toBeTruthy();
  });

  test('keeps a closed draft read-only', async () => {
    draft = draftFixture({ status: 'published' });
    await openTravelReview();
    const list = within(screen.getByTestId('review-page-list'));
    const tick = list.getByRole('checkbox', { name: 'Viewed: Travel policy' });
    expect(tick).toHaveProperty('disabled', true);
    await userEvent.click(tick);
    expect(calls.some((call) => call.path.endsWith('/viewed'))).toBe(false);
    expect(screen.queryByRole('button', { name: 'Finish review' })).toBeNull();
  });

  test('shows host tags, waiting sync and collapses resolved threads', async () => {
    await openTravelReview();
    const threads = within(screen.getByRole('complementary', { name: 'Review threads' }));
    expect(threads.getByText('Review threads · 2 open')).toBeTruthy();
    expect(threads.getByTestId('review-host-tag').textContent).toContain('on GitHub');
    expect(threads.getByTestId('review-host-tag').getAttribute('href')).toBe(
      'https://github.com/acme/handbook/pull/7#r991',
    );
    expect(threads.getByText('Also on the pull request')).toBeTruthy();
    expect(threads.getByTestId('review-sync-waiting').textContent).toBe('Not yet on GitHub');
    expect(threads.getAllByPlaceholderText('Reply, also posted on GitHub')).toHaveLength(2);
    expect(threads.queryByText('Done.')).toBeNull();
    await userEvent.click(threads.getByRole('button', { name: /1 resolved/ }));
    expect(threads.getByText('Done.')).toBeTruthy();
  });

  test('offers Edit and Delete only on comments the server marks as mine', async () => {
    review = stateFixture({
      threads: [
        threadFixture({
          host: { threadId: 'PRRT_1', pull: 7, synced: 'yes' },
          comments: [
            {
              id: 'rc-000011',
              login: 'dora',
              at: '2026-12-08T08:00:00Z',
              body: 'Written on GitHub by the same login.',
              host: { id: 11, url: 'https://github.com/acme/handbook/pull/7#r11' },
              origin: 'host',
              mine: false,
            },
            {
              id: 'rc-000012',
              login: 'dora',
              at: '2026-12-08T08:10:00Z',
              body: 'Written here and mirrored.',
              host: { id: 12, url: 'https://github.com/acme/handbook/pull/7#r12' },
              origin: 'gitquire',
              mine: true,
            },
            {
              id: 'rc-000013',
              login: 'dora',
              name: 'Dora',
              at: '2026-12-08T08:20:00Z',
              body: 'Written by an assistant for Dora.',
              origin: 'gitquire',
              agent: true,
              mine: false,
            },
          ],
        }),
      ],
    });
    await openTravelReview();
    const fromHost = within(
      (await screen.findByText('Written on GitHub by the same login.')).closest(
        '[data-review-comment]',
      ) as HTMLElement,
    );
    expect(fromHost.getByTestId('review-host-tag').textContent).toContain('on GitHub');
    expect(fromHost.queryByRole('button', { name: 'Edit this comment' })).toBeNull();
    expect(fromHost.queryByRole('button', { name: 'Delete comment' })).toBeNull();
    expect(fromHost.queryByTestId('review-agent-label')).toBeNull();

    const mirrored = within(
      screen
        .getByText('Written here and mirrored.')
        .closest('[data-review-comment]') as HTMLElement,
    );
    expect(mirrored.queryByTestId('review-host-tag')).toBeNull();
    expect(mirrored.getByTestId('review-mirror-link').textContent).toBe('also on GitHub');
    expect(mirrored.getByTestId('review-mirror-link').getAttribute('href')).toBe(
      'https://github.com/acme/handbook/pull/7#r12',
    );
    expect(mirrored.getByRole('button', { name: 'Edit this comment' })).toBeTruthy();
    expect(mirrored.getByRole('button', { name: 'Delete comment' })).toBeTruthy();

    const byAgent = within(
      screen
        .getByText('Written by an assistant for Dora.')
        .closest('[data-review-comment]') as HTMLElement,
    );
    expect(byAgent.getByTestId('review-agent-label').textContent).toBe('assistant');
    expect(byAgent.getByText('Dora')).toBeTruthy();
    expect(byAgent.queryByRole('button', { name: 'Edit this comment' })).toBeNull();
  });

  test('falls back to the login and treats comments as GitQuire ones from an older server', async () => {
    review = stateFixture({
      threads: [
        threadFixture({
          comments: [
            {
              id: 'rc-000021',
              login: 'Dora',
              at: '2026-12-08T08:00:00Z',
              body: 'Old server, my comment.',
              host: { id: 21, url: 'https://github.com/acme/handbook/pull/7#r21' },
            },
            {
              id: 'rc-000022',
              login: 'ben',
              at: '2026-12-08T08:10:00Z',
              body: 'Old server, Ben’s comment.',
            },
          ] as unknown as ReviewComment[],
        }),
      ],
    });
    await openTravelReview();
    const mine = within(
      (await screen.findByText('Old server, my comment.')).closest(
        '[data-review-comment]',
      ) as HTMLElement,
    );
    expect(mine.getByRole('button', { name: 'Edit this comment' })).toBeTruthy();
    expect(mine.queryByTestId('review-host-tag')).toBeNull();
    expect(mine.getByTestId('review-mirror-link')).toBeTruthy();
    const bens = within(
      screen
        .getByText('Old server, Ben’s comment.')
        .closest('[data-review-comment]') as HTMLElement,
    );
    expect(bens.queryByRole('button', { name: 'Edit this comment' })).toBeNull();
  });

  test('explains a verdict the server refuses because the draft is your own', async () => {
    verdictRefused = true;
    const failed = vi.spyOn(toast, 'error');
    await openTravelReview();
    await userEvent.click(screen.getByRole('button', { name: 'Finish review' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Finish your review' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Finish review' }));
    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith("Couldn't save your review.", {
        description:
          "You wrote this draft, so you can't give it a review. Ask someone else to review it.",
      }),
    );
    expect(screen.getByRole('dialog', { name: 'Finish your review' })).toBeTruthy();
  });

  test('highlights thread anchors in the diff', async () => {
    const diff = await openTravelReview();
    const marks = Array.from(diff.querySelectorAll('[data-review-mark]')).map(
      (mark) => mark.textContent,
    );
    expect(marks).toEqual(['six', '30 € a day']);
  });

  test('comments on a whole changed paragraph with its new text as the anchor', async () => {
    await openTravelReview();
    const plus = screen.getAllByRole('button', { name: 'Comment on this paragraph' });
    await userEvent.click(plus[plus.length - 1] as HTMLElement);
    const composer = within(screen.getByTestId('review-composer'));
    await userEvent.type(composer.getByRole('combobox', { name: 'Comment' }), 'Check the rates');
    await userEvent.click(composer.getByRole('button', { name: 'Comment' }));
    await waitFor(() => expect(screen.queryByTestId('review-composer')).toBeNull());
    const created = calls.find((call) => call.method === 'POST' && call.path.endsWith('/threads'));
    expect(created?.body).toEqual({
      path: TRAVEL.path,
      body: 'Check the rates',
      anchor: {
        quote: 'Hotels may cost up to 150 € a night. The meal allowance is 30 € a day.',
        prefix: 'ins for trips under six hours.\n\n',
        suffix: '\n',
        side: 'new',
        lines: [5, 5],
      },
    });
    expect(screen.getByText('Check the rates')).toBeTruthy();
  });

  test('still shows the changes when review comments cannot be loaded', async () => {
    reviewFails = true;
    const diff = await openTravelReview();
    expect(diff.textContent).toContain('The meal allowance is 30 € a day.');
    expect(
      screen.getByText(
        "Review comments can't be loaded right now. You can still read the changes.",
      ),
    ).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: 'Comment on this paragraph' })).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Finish review' })).toBeNull();
  });

  test('asks before leaving with an unsaved comment', async () => {
    await openTravelReview();
    const plus = screen.getAllByRole('button', { name: 'Comment on this paragraph' });
    await userEvent.click(plus[0] as HTMLElement);
    const composer = within(screen.getByTestId('review-composer'));
    await userEvent.type(composer.getByRole('combobox', { name: 'Comment' }), 'Half a thought');
    await userEvent.click(screen.getByRole('button', { name: 'Back to the draft' }));
    const confirm = within(await screen.findByRole('alertdialog'));
    await userEvent.click(confirm.getByRole('button', { name: 'Keep writing' }));
    expect(reviewSlugSnapshot()).toBe('q4-travel');
    expect(screen.getByDisplayValue('Half a thought')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Back to the draft' }));
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Discard' }),
    );
    expect(reviewSlugSnapshot()).toBeNull();
  });

  test('selecting removed words offers Comment, and Suggest a change only on new text', async () => {
    const diff = await openTravelReview();
    const piece = Array.from(diff.querySelectorAll('del')).find(
      (element) => element.textContent === 'five',
    );
    const text = piece?.firstChild;
    if (text === null || text === undefined) throw new Error('no removed word');
    act(() => {
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, 4);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    const toolbar = within(await screen.findByTestId('review-selection-toolbar'));
    expect(toolbar.getByRole('button', { name: 'Suggest a change' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(toolbar.getByRole('button', { name: 'Comment' }));
    const composer = within(screen.getByTestId('review-composer'));
    expect(composer.getByText('“five”')).toBeTruthy();
  });
});

function selectWord(diff: HTMLElement, tag: 'ins' | 'del' | 'span', word: string) {
  const piece = Array.from(diff.querySelectorAll(tag)).find(
    (element) => element.textContent === word,
  );
  const text = piece?.firstChild;
  if (text === null || text === undefined) throw new Error(`no ${word}`);
  act(() => {
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, word.length);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
}

function withSuggestion() {
  review = {
    ...review,
    threads: [
      threadFixture({
        id: 'r-0000e5',
        suggestion: { replace: '28 € a day', status: 'open' },
        comments: [
          {
            id: 'rc-000005',
            login: 'chris',
            at: '2026-12-08T08:30:00Z',
            body: 'Finance said 28 €.',
            origin: 'gitquire',
            mine: false,
          },
        ],
      }),
    ],
  };
}

function changeLoads(): number {
  return calls.filter((call) => call.path.endsWith('/changes')).length;
}

describe('suggested changes', () => {
  test('suggests new wording for selected words, with the selection to edit and a note', async () => {
    const diff = await openTravelReview();
    selectWord(diff, 'ins', 'six');
    const toolbar = within(await screen.findByTestId('review-selection-toolbar'));
    fireEvent.click(toolbar.getByRole('button', { name: 'Suggest a change' }));
    const composer = within(screen.getByRole('region', { name: 'New suggested change' }));
    const wording = composer.getByRole('textbox', { name: 'Suggested wording' });
    expect(wording).toHaveProperty('value', 'six');
    const send = composer.getByRole('button', { name: 'Suggest' });
    expect(send).toHaveProperty('disabled', true);
    await userEvent.clear(wording);
    await userEvent.type(wording, 'seven');
    await userEvent.type(composer.getByRole('combobox', { name: 'Note' }), 'Matches the rail rule');
    await userEvent.click(send);
    await waitFor(() => expect(screen.queryByTestId('review-composer')).toBeNull());
    const created = calls.find((call) => call.method === 'POST' && call.path.endsWith('/threads'));
    expect(created?.body).toMatchObject({
      path: TRAVEL.path,
      body: 'Matches the rail rule',
      suggestion: { replace: 'seven' },
      anchor: { quote: 'six', side: 'new' },
    });
  });

  test('a suggestion without a note gets a plain body', async () => {
    const diff = await openTravelReview();
    selectWord(diff, 'ins', 'six');
    fireEvent.click(
      within(await screen.findByTestId('review-selection-toolbar')).getByRole('button', {
        name: 'Suggest a change',
      }),
    );
    const composer = within(screen.getByTestId('review-composer'));
    const wording = composer.getByRole('textbox', { name: 'Suggested wording' });
    await userEvent.clear(wording);
    await userEvent.type(wording, 'eight');
    await userEvent.click(composer.getByRole('button', { name: 'Suggest' }));
    await waitFor(() => expect(screen.queryByTestId('review-composer')).toBeNull());
    const created = calls.find((call) => call.method === 'POST' && call.path.endsWith('/threads'));
    expect(created?.body).toMatchObject({
      body: 'Suggested change.',
      suggestion: { replace: 'eight' },
    });
  });

  test('shows old and new wording, and accepting applies it and reloads the diff', async () => {
    withSuggestion();
    await openTravelReview();
    const card = within(screen.getByRole('region', { name: 'Review thread' }));
    const block = card.getByTestId('review-suggestion');
    expect(block.querySelector('del')?.textContent).toBe('30 € a day');
    expect(block.querySelector('ins')?.textContent).toBe('28 € a day');
    expect(card.getByText(/suggested a change/)).toBeTruthy();
    const before = changeLoads();
    await userEvent.click(card.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(changeLoads()).toBe(before + 1));
    expect(calls.find((call) => call.path.endsWith('/threads/r-0000e5/suggestion'))?.body).toEqual({
      decision: 'accept',
    });
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.getByText('Review threads · 0 open')).toBeTruthy();
  });

  test('rejecting records the decision without reloading the diff', async () => {
    withSuggestion();
    await openTravelReview();
    const card = within(screen.getByRole('region', { name: 'Review thread' }));
    const before = changeLoads();
    await userEvent.click(card.getByRole('button', { name: 'Reject' }));
    await userEvent.click(await screen.findByRole('button', { name: '1 resolved' }));
    expect(
      await within(screen.getByTestId('review-resolved-threads')).findByText('Rejected by dora'),
    ).toBeTruthy();
    expect(calls.find((call) => call.path.endsWith('/threads/r-0000e5/suggestion'))?.body).toEqual({
      decision: 'reject',
    });
    expect(changeLoads()).toBe(before);
  });

  test('marks a suggestion outdated when the passage changed, without an error toast', async () => {
    withSuggestion();
    suggestionOutdated = true;
    const failed = vi.spyOn(toast, 'error');
    await openTravelReview();
    const card = within(screen.getByRole('region', { name: 'Review thread' }));
    await userEvent.click(card.getByRole('button', { name: 'Accept' }));
    expect(await card.findByTestId('review-suggestion-outdated')).toBeTruthy();
    expect(card.getByRole('button', { name: 'Accept' })).toHaveProperty('disabled', true);
    expect(card.getByRole('button', { name: 'Reject' })).toHaveProperty('disabled', false);
    expect(failed).not.toHaveBeenCalled();
  });

  test('keeps decisions away from closed drafts', async () => {
    withSuggestion();
    draft = draftFixture({ status: 'published' });
    await openTravelReview();
    expect(screen.getByTestId('review-suggestion')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });
});

describe('review view on a phone', () => {
  test('accepts a suggestion from the bottom sheet', async () => {
    setCompact(true);
    withSuggestion();
    await openTravelReview();
    await userEvent.click(screen.getByRole('button', { name: '1 open thread' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Travel policy' }));
    await userEvent.click(sheet.getByRole('button', { name: 'Accept' }));
    await waitFor(() =>
      expect(calls.some((call) => call.path.endsWith('/threads/r-0000e5/suggestion'))).toBe(true),
    );
  });

  test('suggests a change from a selection in the bottom sheet', async () => {
    setCompact(true);
    const diff = await openTravelReview();
    selectWord(diff, 'ins', 'six');
    fireEvent.click(
      within(await screen.findByTestId('review-selection-toolbar')).getByRole('button', {
        name: 'Suggest a change',
      }),
    );
    const sheet = within(await screen.findByRole('dialog', { name: 'Travel policy' }));
    expect(sheet.getByRole('textbox', { name: 'Suggested wording' })).toHaveProperty(
      'value',
      'six',
    );
  });

  test('shows one page at a time and threads in a bottom sheet', async () => {
    setCompact(true);
    await openTravelReview();
    expect(screen.queryByTestId('review-page-list')).toBeNull();
    expect(screen.getByText('· page 1 of 3')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: '2 open threads' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Travel policy' }));
    expect(sheet.getByText('Why six?')).toBeTruthy();
    expect(sheet.getByRole('button', { name: 'Finish review' })).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.getByText('· page 2 of 3')).toBeTruthy();
  });
});
