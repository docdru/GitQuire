import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { closeReview, reviewSlugSnapshot } from '@/components/gitquire-review/review-view-store';
import type { InboxMention } from '@/lib/gitquire/mentions-api';
import { MentionInbox } from './MentionInbox';

function item(overrides: Partial<InboxMention>): InboxMention {
  return {
    id: 'review:plan:r-aaaaaa:rc-000001',
    path: 'travel.md',
    docName: 'travel',
    threadId: 'r-aaaaaa',
    commentId: 'rc-000001',
    author: { id: 'github-43', login: 'bob', name: 'Bob B' },
    at: '2026-12-02T10:00:00Z',
    body: 'Why trains?',
    quote: 'Book trains',
    resolved: false,
    read: false,
    ...overrides,
  };
}

const MENTIONS: InboxMention[] = [
  item({
    review: {
      slug: 'plan',
      title: 'Q4 plan',
      thread: 'r-aaaaaa',
      event: 'thread',
      mentioned: [],
    },
  }),
  item({
    id: 'review:plan:r-aaaaaa:rc-000002',
    body: 'Summary so far.',
    review: {
      slug: 'plan',
      title: 'Q4 plan',
      thread: 'r-aaaaaa',
      event: 'reply',
      mentioned: ['alice'],
      agent: true,
    },
  }),
  item({
    id: 'verdict:plan:bob:2026-12-02T12:00:00Z',
    body: '',
    threadId: '',
    review: {
      slug: 'plan',
      title: 'Q4 plan',
      event: 'verdict',
      verdict: 'changes',
      mentioned: [],
    },
  }),
  item({
    id: 'draft:plan:q2',
    body: '',
    draft: { slug: 'plan', title: 'Q4 plan', again: true },
  }),
];

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = new URL(input, 'https://wiki.example.com');
      if (url.pathname === '/api/gitquire/mentions') {
        return new Response(
          JSON.stringify({ enabled: true, login: 'alice', unread: 4, mentions: MENTIONS }),
          { headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ unread: 0 }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
});

afterEach(() => {
  act(() => closeReview());
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('review notifications in the inbox', () => {
  test('say what happened in the review and open the review at the thread', async () => {
    render(<MentionInbox />);
    const toggle = await screen.findByTestId('mention-inbox-toggle');
    await waitFor(() => expect(toggle.getAttribute('aria-label')).toBe('Mentions, 4 unread'));
    await userEvent.click(toggle);
    expect(await screen.findByText('commented on "Q4 plan"')).toBeTruthy();
    expect(screen.getByText('assistant for Bob B')).toBeTruthy();
    expect(screen.getByText('mentioned you in the review of "Q4 plan"')).toBeTruthy();
    expect(screen.getByText('asked for changes on "Q4 plan"')).toBeTruthy();
    expect(screen.getByText('Open the review.')).toBeTruthy();
    expect(screen.getByText('asks you to look again at "Q4 plan"')).toBeTruthy();
    const row = document.querySelector(
      '[data-mention-id="review:plan:r-aaaaaa:rc-000001"]',
    ) as HTMLElement;
    await userEvent.click(row);
    expect(reviewSlugSnapshot()).toBe('plan');
    expect(window.location.search).toBe('?review=plan&thread=r-aaaaaa');
  });
});
