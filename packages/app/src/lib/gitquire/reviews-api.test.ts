import { describe, expect, test } from 'vitest';
import { GitQuireApiError } from './branch-api';
import {
  createThread,
  decideSuggestion,
  deleteReviewComment,
  editReviewComment,
  fetchReviewState,
  markViewed,
  replyToThread,
  resolveThread,
  submitVerdict,
} from './reviews-api';

function recorder(answer: unknown = {}, status = 200) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      method: init.method ?? 'GET',
      body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    return new Response(JSON.stringify(answer), { status });
  }) as unknown as typeof globalThis.fetch;
  return { calls, deps: { fetch } };
}

describe('reviews api', () => {
  test('calls the contract endpoints with the contract bodies', async () => {
    const { calls, deps } = recorder({ ok: true });
    const anchor = { quote: 'q', prefix: 'p', suffix: 's', side: 'new' as const };
    await fetchReviewState('a b', deps);
    await createThread('plan', { path: 'x.md', anchor, body: 'Hi' }, deps);
    await replyToThread('plan', 'r-000001', 'Yes', deps);
    await editReviewComment('plan', 'r-000001', 'rc-000001', 'Fixed', deps);
    await deleteReviewComment('plan', 'r-000001', 'rc-000001', deps);
    await resolveThread('plan', 'r-000001', true, deps);
    await submitVerdict('plan', 'comment', 'Looks fine', deps);
    await markViewed('plan', 'x.md', false, deps);
    expect(calls).toEqual([
      { url: '/api/gitquire/drafts/a%20b/review-state', method: 'GET', body: undefined },
      {
        url: '/api/gitquire/drafts/plan/threads',
        method: 'POST',
        body: { path: 'x.md', anchor, body: 'Hi' },
      },
      {
        url: '/api/gitquire/drafts/plan/threads/r-000001/comments',
        method: 'POST',
        body: { body: 'Yes' },
      },
      {
        url: '/api/gitquire/drafts/plan/threads/r-000001/comments/rc-000001',
        method: 'PATCH',
        body: { body: 'Fixed' },
      },
      {
        url: '/api/gitquire/drafts/plan/threads/r-000001/comments/rc-000001',
        method: 'DELETE',
        body: undefined,
      },
      {
        url: '/api/gitquire/drafts/plan/threads/r-000001/resolve',
        method: 'POST',
        body: { resolved: true },
      },
      {
        url: '/api/gitquire/drafts/plan/review',
        method: 'POST',
        body: { verdict: 'comment', note: 'Looks fine' },
      },
      {
        url: '/api/gitquire/drafts/plan/viewed',
        method: 'POST',
        body: { path: 'x.md', viewed: false },
      },
    ]);
  });

  test('accepts and rejects suggestions, and reports an outdated one', async () => {
    const { calls, deps } = recorder({ ok: true });
    await decideSuggestion('plan', 'r-000001', 'accept', deps);
    await decideSuggestion('plan', 'r-000001', 'reject', deps);
    expect(calls).toEqual([
      {
        url: '/api/gitquire/drafts/plan/threads/r-000001/suggestion',
        method: 'POST',
        body: { decision: 'accept' },
      },
      {
        url: '/api/gitquire/drafts/plan/threads/r-000001/suggestion',
        method: 'POST',
        body: { decision: 'reject' },
      },
    ]);
    const outdated = recorder({ error: 'suggestion-outdated', message: 'Changed.' }, 409);
    const failure = await decideSuggestion('plan', 'r-000001', 'accept', outdated.deps).catch(
      (e: unknown) => e,
    );
    expect(failure).toMatchObject({ status: 409, code: 'suggestion-outdated' });
  });

  test('reports failures with the drafts error shape', async () => {
    const { deps } = recorder({ error: 'forbidden', message: 'Agents cannot resolve.' }, 403);
    const failure = await resolveThread('plan', 'r-000001', true, deps).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(GitQuireApiError);
    expect(failure).toMatchObject({ status: 403, code: 'forbidden' });
  });
});
