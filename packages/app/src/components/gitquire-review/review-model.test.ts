import { describe, expect, test } from 'vitest';
import {
  draftFixture,
  stateFixture,
  threadFixture,
  verdictFixture,
} from './review-fixtures.test-helper';
import {
  canAskAgain,
  changedSinceLook,
  commentOrigin,
  openThreadCount,
  ownsComment,
  pageViewState,
  reviewerChips,
  syncWaiting,
  viewedCount,
  webLink,
  withoutComment,
  withThread,
} from './review-model';

describe('viewed ticks', () => {
  const marks = {
    viewed: { 'a.md': 'head0', 'b.md': 'head1' },
    changedSinceViewed: ['a.md'],
  };

  test('a page ticked at an older head that changed since is not counted as viewed', () => {
    expect(pageViewState(marks, 'a.md')).toBe('changed');
    expect(pageViewState(marks, 'b.md')).toBe('viewed');
    expect(pageViewState(marks, 'c.md')).toBe('unviewed');
    expect(viewedCount(marks, ['a.md', 'b.md', 'c.md'])).toBe(1);
    expect(changedSinceLook(marks, ['a.md', 'b.md', 'c.md'])).toEqual(['a.md']);
  });
});

describe('threads in the state', () => {
  test('counts only open threads of a page', () => {
    const threads = [
      threadFixture({ id: 'r-000001' }),
      threadFixture({ id: 'r-000002', resolved: { by: 'anna', at: '' } }),
      threadFixture({ id: 'r-000003', path: 'other.md' }),
    ];
    expect(openThreadCount(threads, threadFixture().path)).toBe(1);
  });

  test('replaces a known thread and appends a new one', () => {
    const state = stateFixture();
    const changed = withThread(state, threadFixture({ resolved: { by: 'anna', at: '' } }));
    expect(changed.threads).toHaveLength(1);
    expect(changed.threads[0]?.resolved?.by).toBe('anna');
    expect(withThread(state, threadFixture({ id: 'r-ffffff' })).threads).toHaveLength(2);
  });

  test('deleting the last comment removes the thread', () => {
    const state = stateFixture();
    expect(withoutComment(state, 'r-a1b2c3', 'rc-000001').threads).toEqual([]);
  });

  test('a thread waits for the host while its sync is pending or failed', () => {
    expect(syncWaiting(threadFixture())).toBe(false);
    expect(
      syncWaiting(threadFixture({ host: { threadId: 'x', pull: 7, synced: 'pending' } })),
    ).toBe(true);
    expect(syncWaiting(threadFixture({ host: { threadId: 'x', pull: 7, synced: 'failed' } }))).toBe(
      true,
    );
    expect(syncWaiting(threadFixture({ host: { threadId: 'x', pull: 7, synced: 'yes' } }))).toBe(
      false,
    );
  });
});

describe('reviewer chips', () => {
  test('shows verdicts, keeps stale ones apart and adds requested reviewers without one', () => {
    const chips = reviewerChips(
      [
        verdictFixture({ login: 'ben', stale: true }),
        verdictFixture({ login: 'chris', verdict: 'changes' }),
      ],
      draftFixture(),
      'Dora',
    );
    expect(chips).toEqual([
      { login: 'ben', kind: 'approved', stale: true, me: false, askedAgain: false },
      { login: 'chris', kind: 'changes', stale: false, me: false, askedAgain: false },
      { login: 'dora', kind: 'requested', stale: false, me: true, askedAgain: false },
    ]);
    expect(chips.map(canAskAgain)).toEqual([true, true, false]);
  });

  test('remembers when the author asked a reviewer to look again after their verdict', () => {
    const draft = draftFixture({
      requests: [
        {
          id: 'q2',
          by: { id: 1, login: 'anna' },
          logins: ['ben'],
          note: '',
          at: '2026-12-08T10:00:00Z',
          again: true,
        },
      ],
    });
    const chips = reviewerChips(
      [
        verdictFixture({ login: 'ben', stale: true }),
        verdictFixture({ login: 'chris', stale: true, at: '2026-12-08T11:00:00Z' }),
        verdictFixture({ login: 'dora', stale: false }),
      ],
      draft,
      'anna',
    );
    expect(chips.map((chip) => [chip.login, chip.askedAgain, canAskAgain(chip)])).toEqual([
      ['ben', true, false],
      ['chris', false, true],
      ['dora', false, false],
    ]);
  });
});

describe('host links', () => {
  test('only web addresses become links', () => {
    expect(webLink('https://github.com/acme/handbook/pull/7#r1')).toBe(
      'https://github.com/acme/handbook/pull/7#r1',
    );
    expect(webLink('javascript:alert(1)')).toBeNull();
    expect(webLink('not a url')).toBeNull();
  });
});

describe('comment ownership and origin', () => {
  test('the server flag decides who may edit, even against the login', () => {
    expect(ownsComment({ login: 'dora', mine: false }, 'dora')).toBe(false);
    expect(ownsComment({ login: 'ben', mine: true }, 'dora')).toBe(true);
  });

  test('without the flag the login decides, ignoring case, and an unknown person owns nothing', () => {
    expect(ownsComment({ login: 'Dora' }, 'dora')).toBe(true);
    expect(ownsComment({ login: 'ben' }, 'dora')).toBe(false);
    expect(ownsComment({ login: '' }, '')).toBe(false);
  });

  test('only comments marked host come from the host', () => {
    expect(commentOrigin({ login: 'a', origin: 'host' })).toBe('host');
    expect(commentOrigin({ login: 'a', origin: 'gitquire' })).toBe('gitquire');
    expect(commentOrigin({ login: 'a' })).toBe('gitquire');
  });
});
