import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { DraftSummary } from '@/lib/gitquire/drafts-api';
import { refreshDrafts } from '@/lib/gitquire/drafts-store';
import type { ReviewState } from '@/lib/gitquire/reviews-api';
import {
  draftFixture,
  stateFixture,
  threadFixture,
  verdictFixture,
} from '../gitquire-review/review-fixtures.test-helper';
import { closeReview, reviewSlugSnapshot } from '../gitquire-review/review-view-store';
import { DraftDialogs } from './DraftDialogs';
import { closeDraftDialog, openDraftDialog } from './draft-dialogs-store';
import { publishChecks, threadPreview } from './publish-checks';

interface Call {
  method: string;
  path: string;
  body: unknown;
}

const calls: Call[] = [];
let me: string;
let required: number;
let draft: DraftSummary;
let review: ReviewState;
let publishAnswer: { status: number; body: unknown } | null;

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  calls.length = 0;
  me = 'dora';
  required = 0;
  publishAnswer = null;
  draft = draftFixture();
  review = stateFixture({
    threads: [
      threadFixture(),
      threadFixture({ id: 'r-0000b2', outdated: true }),
      threadFixture({ id: 'r-0000c3', resolved: { by: 'ben', at: '2026-12-08T10:00:00Z' } }),
    ],
    verdicts: [
      verdictFixture({ login: 'ben' }),
      verdictFixture({ login: 'dani' }),
      verdictFixture({ login: 'erik', stale: true }),
      verdictFixture({ login: 'chris', verdict: 'changes', stale: true }),
    ],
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
        return json({
          enabled: true,
          me,
          viewing: null,
          requiredApprovals: required,
          drafts: [draft],
        });
      }
      if (url.pathname === '/api/gitquire/drafts/current') {
        return json({ viewing: null, drift: null, closed: null });
      }
      if (url.pathname === `${base}/review-state`) return json(review);
      if (url.pathname === `${base}/again`) return json({ draft });
      if (url.pathname === `${base}/publish`) {
        if (publishAnswer !== null) return json(publishAnswer.body, publishAnswer.status);
        return json({ draft: { ...draft, status: 'published' } });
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

async function openPublish() {
  await refreshDrafts();
  render(<DraftDialogs />);
  act(() => openDraftDialog({ kind: 'publish', draft }));
  const dialog = within(await screen.findByRole('alertdialog'));
  await dialog.findByRole('list', { name: 'Review checks' });
  return dialog;
}

function publishBody(): unknown {
  return calls.find((call) => call.path.endsWith('/publish'))?.body;
}

describe('publish checks', () => {
  test('show approvals, requested changes and open threads, and publish anyway', async () => {
    required = 1;
    const dialog = await openPublish();
    const approvals = dialog.getByTestId('publish-check-approvals');
    expect(approvals.getAttribute('data-tone')).toBe('ok');
    expect(approvals.textContent).toContain('Approved by ben and dani');
    expect(approvals.textContent).toContain('erik approved an earlier version.');
    expect(approvals.textContent).toContain(
      'This wiki needs 1 approval of the current version before publishing.',
    );
    const changes = dialog.getByTestId('publish-check-changes');
    expect(changes.textContent).toContain('chris asked for changes');
    expect(changes.textContent).toContain('The draft changed since then.');
    expect(within(changes).queryByRole('button', { name: 'Ask chris to look again' })).toBeNull();
    const threads = dialog.getByTestId('publish-check-threads');
    expect(threads.textContent).toContain('1 open review thread');
    expect(threads.textContent).toContain('“30 € a day”, ben: Is 30 € still right?');
    expect(threads.textContent).toContain('1 more thread is on a passage that has changed since.');
    expect(dialog.getByText(/stay on the closed pull request/)).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Go to the open thread' })).toBeTruthy();
    await userEvent.click(dialog.getByRole('button', { name: 'Publish anyway' }));
    await waitFor(() => expect(publishBody()).toEqual({ force: true }));
  });

  test('warn when the wiki needs more approvals than the current version has', async () => {
    required = 3;
    review = stateFixture({
      threads: [],
      verdicts: [verdictFixture({ login: 'ben' }), verdictFixture({ login: 'erik', stale: true })],
    });
    const dialog = await openPublish();
    const approvals = dialog.getByTestId('publish-check-approvals');
    expect(approvals.getAttribute('data-tone')).toBe('warn');
    expect(approvals.textContent).toContain(
      'This wiki needs 3 approvals of the current version before publishing.',
    );
    expect(dialog.queryByTestId('publish-check-threads')).toBeNull();
    await userEvent.click(dialog.getByRole('button', { name: 'Publish anyway' }));
    await waitFor(() => expect(publishBody()).toEqual({ force: true }));
  });

  test('publish plainly when every check passes', async () => {
    required = 1;
    review = stateFixture({ threads: [], verdicts: [verdictFixture({ login: 'ben' })] });
    const dialog = await openPublish();
    expect(dialog.queryByRole('button', { name: 'Go to the open thread' })).toBeNull();
    await userEvent.click(dialog.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(publishBody()).toEqual({}));
  });

  test('look as before for a draft without review activity when no approvals are needed', async () => {
    draft = draftFixture({ status: 'draft' });
    review = stateFixture({ threads: [], verdicts: [] });
    await refreshDrafts();
    render(<DraftDialogs />);
    act(() => openDraftDialog({ kind: 'publish', draft }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await dialog.findByText(/Nobody has reviewed it yet\./);
    expect(dialog.queryByRole('list', { name: 'Review checks' })).toBeNull();
    await userEvent.click(dialog.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(publishBody()).toEqual({}));
  });

  test('let the author ask a reviewer to look again', async () => {
    me = 'anna';
    const dialog = await openPublish();
    await userEvent.click(dialog.getByRole('button', { name: 'Ask chris to look again' }));
    await waitFor(() =>
      expect(calls.find((call) => call.path.endsWith('/again'))?.body).toEqual({
        logins: ['chris'],
        note: '',
      }),
    );
    expect(await dialog.findByText('Asked to look again.')).toBeTruthy();
  });

  test('open the review view on the open thread', async () => {
    const dialog = await openPublish();
    await userEvent.click(dialog.getByRole('button', { name: 'Go to the open thread' }));
    expect(reviewSlugSnapshot()).toBe('q4-travel');
    expect(new URL(window.location.href).searchParams.get('thread')).toBe('r-a1b2c3');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  test('offer publish anyway when the server says approvals are missing', async () => {
    required = 1;
    review = stateFixture({ threads: [], verdicts: [verdictFixture({ login: 'ben' })] });
    publishAnswer = {
      status: 409,
      body: { error: 'approvals-needed', message: 'This wiki needs 1 approval.' },
    };
    const dialog = await openPublish();
    await userEvent.click(dialog.getByRole('button', { name: 'Publish' }));
    expect((await dialog.findByTestId('publish-refused')).textContent).toBe(
      'This wiki needs 1 approval.',
    );
    publishAnswer = null;
    await userEvent.click(dialog.getByRole('button', { name: 'Publish anyway' }));
    await waitFor(() =>
      expect(calls.filter((call) => call.path.endsWith('/publish')).at(-1)?.body).toEqual({
        force: true,
      }),
    );
  });
});

describe('publishChecks', () => {
  test('counts only current approvals and leaves outdated threads out of the open ones', () => {
    const checks = publishChecks(
      {
        verdicts: [
          verdictFixture({ login: 'ben' }),
          verdictFixture({ login: 'erik', stale: true }),
          verdictFixture({ login: 'chris', verdict: 'comment' }),
        ],
        threads: [threadFixture(), threadFixture({ id: 'r-0000b2', outdated: true })],
      },
      2,
    );
    expect(checks.approvals.map((verdict) => verdict.login)).toEqual(['ben']);
    expect(checks.staleApprovals.map((verdict) => verdict.login)).toEqual(['erik']);
    expect(checks.missing).toBe(1);
    expect(checks.openThreads.map((thread) => thread.id)).toEqual(['r-a1b2c3']);
    expect(checks.outdatedThreads).toBe(1);
    expect(checks.warnings).toBe(true);
  });

  test('has no warnings without review activity and no rule', () => {
    const checks = publishChecks({ verdicts: [], threads: [] }, 0);
    expect(checks).toMatchObject({ activity: false, missing: 0, warnings: false });
  });

  test('shortens long quotes in the thread preview', () => {
    const preview = threadPreview(
      threadFixture({ anchor: { ...threadFixture().anchor, quote: 'x'.repeat(100) } }),
    );
    expect(preview.quote).toBe(`${'x'.repeat(60)}…`);
  });
});
