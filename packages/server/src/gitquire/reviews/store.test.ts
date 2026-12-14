import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StoredReviewThread } from './model.ts';
import { createReviewStore, reviewsStatePath } from './store.ts';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gq-reviews-'));
  file = join(dir, 'reviews.json');
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function thread(id: string, draft = 'plan'): StoredReviewThread {
  return {
    id,
    draft,
    path: 'hello.md',
    anchor: { quote: 'Hello', prefix: '', suffix: '', side: 'new', atSha: 'abc' },
    comments: [
      {
        id: 'rc-000001',
        login: 'alice',
        at: '2026-12-08T00:00:00.000Z',
        body: 'Hi',
        origin: 'gitquire',
      },
    ],
  };
}

describe('review store', () => {
  it('lives next to drafts.json', () => {
    expect(reviewsStatePath('/data/wiki')).toBe('/data/wiki/.gitquire/local/gitquire/reviews.json');
  });

  it('keeps threads, viewed marks and heads across a restart, in a versioned file', () => {
    const store = createReviewStore(file);
    store.putThread(thread('r-000001'));
    store.putThread(thread('r-000002', 'other'));
    store.setViewed('plan', '42', 'hello.md', 'abc');
    store.rememberHead('plan', 'def');
    expect(existsSync(`${file}.tmp`)).toBe(false);
    expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe(1);

    const again = createReviewStore(file);
    expect(again.threadsOf('plan').map((entry) => entry.id)).toEqual(['r-000001']);
    expect(again.hasThreadId('r-000002')).toBe(true);
    expect(again.hasCommentId('rc-000001')).toBe(true);
    expect(again.viewedBy('plan', '42')).toEqual({ 'hello.md': 'abc' });
    expect(again.lastHead('plan')).toBe('def');
  });

  it('hands out copies, so callers cannot change the store by accident', () => {
    const store = createReviewStore(file);
    store.putThread(thread('r-000001'));
    const copy = store.thread('plan', 'r-000001') as StoredReviewThread;
    copy.comments.push({ id: 'rc-000002', login: 'bob', at: '', body: 'x', origin: 'gitquire' });
    expect(store.thread('plan', 'r-000001')?.comments).toHaveLength(1);
  });

  it('deletes a thread and removes a viewed mark', () => {
    const store = createReviewStore(file);
    store.putThread(thread('r-000001'));
    store.deleteThread('plan', 'r-000001');
    store.setViewed('plan', '42', 'hello.md', 'abc');
    store.setViewed('plan', '42', 'hello.md', undefined);
    const again = createReviewStore(file);
    expect(again.threadsOf('plan')).toEqual([]);
    expect(again.viewedBy('plan', '42')).toEqual({});
  });

  it('starts empty from a broken file and drops entries it cannot read', () => {
    writeFileSync(file, '{not json');
    expect(createReviewStore(file).threadsOf('plan')).toEqual([]);
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        threads: [thread('r-000001'), { id: 'bad' }, null, { ...thread('r-000003'), comments: 3 }],
        viewed: { plan: { '42': { 'hello.md': 'abc', 'x.md': 5 } }, other: 'no' },
        heads: { plan: 'abc', other: 7 },
      }),
    );
    const store = createReviewStore(file);
    expect(store.threadsOf('plan').map((entry) => entry.id)).toEqual(['r-000001']);
    expect(store.viewedBy('plan', '42')).toEqual({ 'hello.md': 'abc' });
    expect(store.lastHead('other')).toBeUndefined();
  });

  it('reads comments stored without an origin as written in GitQuire, and never stores mine', () => {
    const old = thread('r-000001');
    const [first] = old.comments;
    const { origin: _origin, ...withoutOrigin } = first as NonNullable<typeof first>;
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        threads: [
          { ...old, comments: [withoutOrigin] },
          { ...thread('r-000002'), comments: [{ ...withoutOrigin, id: 'rc-000002', origin: 'x' }] },
        ],
      }),
    );
    const store = createReviewStore(file);
    expect(store.threadsOf('plan').map((entry) => entry.id)).toEqual(['r-000001']);
    expect(store.thread('plan', 'r-000001')?.comments[0]?.origin).toBe('gitquire');

    const shown = { ...old, comments: [{ ...withoutOrigin, origin: 'host' as const, mine: true }] };
    store.putThread(shown);
    const saved = JSON.parse(readFileSync(file, 'utf8')).threads[0].comments[0];
    expect(saved).toMatchObject({ origin: 'host' });
    expect(saved).not.toHaveProperty('mine');
  });
});
