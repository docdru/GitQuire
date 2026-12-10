import { describe, expect, it } from 'vitest';
import { createForgejoPullsClient } from './forgejo-pulls.ts';
import { forgejoThreadId, parseForgejoThreadId } from './forgejo-reviews.ts';
import type { HostReviewApi } from './reviews/host.ts';

const API = 'https://git.example.org/api/v1';

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
}

type Answer = { status: number; body?: unknown; text?: string };

function forgejo(answers: (call: Call) => Answer, calls: Call[] = []): HostReviewApi {
  const client = createForgejoPullsClient(
    { owner: 'team', name: 'notes' },
    {
      token: () => 'limited',
      apiUrl: API,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const call: Call = {
          method: init?.method ?? 'GET',
          path: String(input).replace(API, ''),
          body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
        };
        calls.push(call);
        const answer = answers(call);
        const text = answer.text ?? (answer.body === undefined ? '' : JSON.stringify(answer.body));
        return new Response(text === '' ? null : text, { status: answer.status });
      }) as typeof fetch,
      retry: { delaysMs: [] },
    },
  );
  if (client.reviews === undefined) throw new Error('no review api');
  return client.reviews;
}

const BOT_COMMENT = {
  id: 31,
  body: '**@anna** (via GitQuire):\n\nHi\n\n<!-- gq:r-aaaaaa --><!-- gq:rc-bbbbbb -->',
  user: { login: 'gitquire-bot' },
  path: 'a.md',
  position: 5,
  original_position: 0,
  commit_id: 'blame',
  html_url: 'https://git.example.org/team/notes/pulls/1#issuecomment-31',
  pull_request_review_id: 12,
  resolver: null,
  created_at: '2026-12-08T10:00:00Z',
  updated_at: '2026-12-08T10:00:00Z',
};

describe('Forgejo review mirror', () => {
  it('keeps (review, position, original position, path) as the thread id (RV6)', () => {
    const id = forgejoThreadId({
      review: 12,
      position: 0,
      originalPosition: 7,
      path: 'dir/a:b.md',
    });
    expect(id).toBe('12:0:7:dir/a:b.md');
    expect(parseForgejoThreadId(id)).toEqual({
      review: 12,
      position: 0,
      originalPosition: 7,
      path: 'dir/a:b.md',
    });
  });

  it('has no suggestion blocks, so suggestions go out as plain text (RV9)', () => {
    const api = forgejo(() => ({ status: 200, body: [] }), []);
    expect(api.suggestionBlocks).toBe(false);
  });

  it('posts each thread as its own COMMENT review with one new_position comment (RV1)', async () => {
    const calls: Call[] = [];
    const api = forgejo((call) => {
      if (call.method === 'POST') return { status: 200, body: { id: 12, state: 'COMMENT' } };
      return { status: 200, body: [BOT_COMMENT] };
    }, calls);
    const posted = await api.postThread(
      1,
      { path: 'a.md', side: 'new', lines: [5, 5], commitId: 'head1' },
      'text',
    );
    expect(calls[0]).toEqual({
      method: 'POST',
      path: '/repos/team/notes/pulls/1/reviews',
      body: {
        event: 'COMMENT',
        body: '',
        commit_id: 'head1',
        comments: [{ path: 'a.md', body: 'text', new_position: 5 }],
      },
    });
    expect(calls[1]?.path).toBe('/repos/team/notes/pulls/1/reviews/12/comments');
    expect(posted).toEqual({
      threadId: '12:5:0:a.md',
      comment: {
        id: 31,
        url: BOT_COMMENT.html_url,
        updatedAt: BOT_COMMENT.updated_at,
        login: 'gitquire-bot',
      },
    });
  });

  it('sends removed lines as old_position only and refuses whole-file comments (RV2, RV3)', async () => {
    const calls: Call[] = [];
    const api = forgejo((call) => {
      if (call.method === 'POST') return { status: 200, body: { id: 13 } };
      return { status: 200, body: [{ ...BOT_COMMENT, position: 0, original_position: 7 }] };
    }, calls);
    const posted = await api.postThread(
      1,
      { path: 'a.md', side: 'old', lines: [7, 7], commitId: 'h' },
      't',
    );
    expect(calls[0]?.body?.comments).toEqual([
      {
        path: 'a.md',
        body: 't',
        old_position: 7,
      },
    ]);
    expect(posted.threadId).toBe('13:0:7:a.md');
    await expect(
      api.postThread(1, { path: 'a.md', side: 'new', commitId: 'h' }, 't'),
    ).rejects.toMatchObject({
      status: 422,
    });
  });

  it('replies into the review repeating path and position, never body-only (RV6)', async () => {
    const calls: Call[] = [];
    const api = forgejo(() => ({ status: 200, body: { ...BOT_COMMENT, id: 32 } }), calls);
    await api.reply(1, { threadId: '12:5:0:a.md', path: 'a.md' }, 'more');
    await api.reply(1, { threadId: '13:0:7:a.md', path: 'a.md' }, 'old');
    expect(calls[0]).toEqual({
      method: 'POST',
      path: '/repos/team/notes/pulls/1/reviews/12/comments',
      body: { body: 'more', path: 'a.md', new_position: 5 },
    });
    expect(calls[1]?.body).toEqual({ body: 'old', path: 'a.md', old_position: 7 });
  });

  it('edits with write:issue, and without it deletes and re-posts once, then always (RV8, RV11)', async () => {
    const calls: Call[] = [];
    let scope = true;
    const api = forgejo((call) => {
      if (call.method === 'PATCH') {
        return scope
          ? { status: 200, body: { ...BOT_COMMENT, body: 'edited' } }
          : {
              status: 403,
              body: {
                message: 'token does not have at least one of required scope(s): [write:issue]',
              },
            };
      }
      if (call.method === 'DELETE') return { status: 204 };
      return { status: 201, body: { ...BOT_COMMENT, id: 40 } };
    }, calls);
    const ref = { threadId: '12:5:0:a.md', path: 'a.md' };
    expect((await api.edit(1, ref, 31, 'edited')).id).toBe(31);
    scope = false;
    expect((await api.edit(1, ref, 31, 'again')).id).toBe(40);
    expect((await api.edit(1, ref, 40, 'third')).id).toBe(40);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'PATCH /repos/team/notes/issues/comments/31',
      'PATCH /repos/team/notes/issues/comments/31',
      'DELETE /repos/team/notes/pulls/1/reviews/12/comments/31',
      'POST /repos/team/notes/pulls/1/reviews/12/comments',
      'DELETE /repos/team/notes/pulls/1/reviews/12/comments/40',
      'POST /repos/team/notes/pulls/1/reviews/12/comments',
    ]);
  });

  it('groups review comments into conversations with the resolver of the first comment (RV6, RV7)', async () => {
    const reply = {
      ...BOT_COMMENT,
      id: 33,
      body: 'Done.',
      user: { login: 'bob' },
      created_at: '2026-12-08T10:10:00Z',
    };
    const bobs = {
      ...BOT_COMMENT,
      id: 50,
      body: 'Same line, new review',
      user: { login: 'bob' },
      pull_request_review_id: 14,
      resolver: { login: 'bob' },
    };
    const api = forgejo((call) => {
      if (call.path.startsWith('/repos/team/notes/pulls/1/reviews?')) {
        return {
          status: 200,
          body: [
            { id: 12, state: 'COMMENT', comments_count: 2, updated_at: 'u1' },
            { id: 14, state: 'COMMENT', comments_count: 2, updated_at: 'u2' },
            { id: 15, state: 'APPROVED', comments_count: 0, body: 'ok', user: { login: 'bob' } },
          ],
        };
      }
      if (call.path.endsWith('/reviews/12/comments'))
        return { status: 200, body: [reply, BOT_COMMENT] };
      return { status: 200, body: [bobs, { ...bobs, id: 51, path: '', position: 0 }] };
    });
    const threads = await api.threads(1);
    expect(threads).toHaveLength(2);
    expect(threads[0]).toMatchObject({
      threadId: '12:5:0:a.md',
      side: 'new',
      lines: [5, 5],
      resolvedBy: null,
      complete: true,
    });
    expect(threads[0]?.outdated).toBeUndefined();
    expect(threads[0]?.comments.map((comment) => comment.id)).toEqual([31, 33]);
    expect(threads[1]).toMatchObject({ threadId: '14:5:0:a.md', resolvedBy: 'bob' });
  });

  it('caches review comments while the review is unchanged', async () => {
    const calls: Call[] = [];
    const api = forgejo((call) => {
      if (call.path.includes('/reviews?')) {
        return { status: 200, body: [{ id: 12, comments_count: 1, updated_at: 'u1' }] };
      }
      if (call.method === 'DELETE') return { status: 204 };
      return { status: 200, body: [BOT_COMMENT] };
    }, calls);
    expect((await api.threads(1))[0]?.complete).toBe(true);
    const cached = await api.threads(1);
    expect(cached[0]?.complete).toBe(false);
    expect(calls.filter((call) => call.path.endsWith('/comments'))).toHaveLength(1);
    await api.remove(1, { threadId: '12:5:0:a.md', path: 'a.md' }, 99);
    expect((await api.threads(1))[0]?.complete).toBe(true);
    expect(
      calls.filter((call) => call.method === 'GET' && call.path.endsWith('/comments')),
    ).toHaveLength(2);
  });

  it('imports approvals and change requests by people, not dismissed ones or GitQuire posts (RV4)', async () => {
    const api = forgejo(() => ({
      status: 200,
      body: [
        {
          id: 1,
          state: 'APPROVED',
          body: 'ok',
          user: { login: 'bob' },
          submitted_at: 't1',
          commit_id: 'h1',
        },
        { id: 2, state: 'REQUEST_CHANGES', body: 'no', user: { login: 'carol' }, dismissed: true },
        {
          id: 3,
          state: 'COMMENT',
          body: '**@anna** (via GitQuire): x <!-- gq:v -->',
          user: { login: 'bot' },
        },
        {
          id: 4,
          state: 'REQUEST_CHANGES',
          body: 'fix',
          user: { login: 'dave' },
          submitted_at: 't2',
        },
      ],
    }));
    expect(await api.verdicts(1)).toEqual([
      { id: 1, login: 'bob', verdict: 'approved', body: 'ok', at: 't1', commitId: 'h1' },
      { id: 4, login: 'dave', verdict: 'changes', body: 'fix', at: 't2' },
    ]);
    expect(await api.markedReviews(1)).toEqual([
      { login: 'bot', bot: false, body: '**@anna** (via GitQuire): x <!-- gq:v -->' },
    ]);
  });

  it('posts a verdict as a COMMENT review, never an approval, and reads the diff', async () => {
    const calls: Call[] = [];
    const api = forgejo((call) => {
      if (call.path.endsWith('.diff')) return { status: 200, text: 'diff --git a/a.md b/a.md\n' };
      return { status: 200, body: { id: 9 } };
    }, calls);
    await api.postVerdict(1, 'Approved', 'head1');
    expect(calls[0]?.body).toEqual({ event: 'COMMENT', body: 'Approved', commit_id: 'head1' });
    expect(await api.diff(1)).toBe('diff --git a/a.md b/a.md\n');
    expect(calls[1]?.path).toBe('/repos/team/notes/pulls/1.diff');
    expect(api.resolve).toBeUndefined();
  });
});
