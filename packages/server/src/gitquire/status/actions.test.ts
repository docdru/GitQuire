import { afterEach, describe, expect, it } from 'vitest';
import {
  cleanUpRigs,
  httpFetch,
  type TwoHostRig,
  twoHostRig,
} from '../front-door/two-hosts.test-helper.ts';
import { ACTION_BODY_LIMIT_BYTES } from './actions.ts';
import {
  ADMIN_STATUS_PAGE,
  ADMIN_STATUS_SLEEP_FORM,
  ADMIN_STATUS_SYNC_FORM,
  type StatusEventKind,
} from './report.ts';

afterEach(cleanUpRigs);

interface Recorded {
  kind: StatusEventKind;
  text: string;
  wiki: string | undefined;
}

async function rig(): Promise<{ r: TwoHostRig; recorded: Recorded[] }> {
  const recorded: Recorded[] = [];
  const r = await twoHostRig({
    recordStatusEvent: (kind, text, wiki) => recorded.push({ kind, text, wiki }),
  });
  return { r, recorded };
}

function post(
  r: TwoHostRig,
  path: string,
  cookie: string,
  body: string,
  headers: Record<string, string> = { origin: r.base },
) {
  return httpFetch(`${r.base}${path}`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body,
  });
}

async function wake(r: TwoHostRig, cookie: string): Promise<void> {
  expect((await r.get('/w/github/team/a/x', cookie)).status).toBe(200);
  expect(r.processes.isRunning('github-1')).toBe(true);
}

describe('admin status actions', () => {
  it('puts a wiki to sleep for an admin of its host and goes back to the status page', async () => {
    const { r, recorded } = await rig();
    const alice = await r.signIn('github', 'alice');
    await wake(r, alice);
    const answer = await post(r, ADMIN_STATUS_SLEEP_FORM, alice, 'wiki=github-1');
    expect(answer.status).toBe(303);
    expect(answer.headers.get('location')).toBe(`${ADMIN_STATUS_PAGE}?done=slept`);
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(r.processes.isRunning('github-1')).toBe(false);
    expect(recorded).toEqual([
      { kind: 'action', text: 'alice put the wiki to sleep', wiki: 'github-1' },
    ]);
  });

  it('refuses to put a wiki to sleep while people are connected', async () => {
    const { r, recorded } = await rig();
    const alice = await r.signIn('github', 'alice');
    await wake(r, alice);
    const release = r.processes.hold('github-1');
    const answer = await post(r, ADMIN_STATUS_SLEEP_FORM, alice, 'wiki=github-1');
    expect(answer.headers.get('location')).toBe(`${ADMIN_STATUS_PAGE}?done=refused`);
    expect(r.processes.isRunning('github-1')).toBe(true);
    expect(recorded[0]?.text).toContain('refused');
    release();
  });

  it('starts a sync of a running wiki and leaves an asleep wiki asleep', async () => {
    const { r, recorded } = await rig();
    const alice = await r.signIn('github', 'alice');
    const asleep = await post(r, ADMIN_STATUS_SYNC_FORM, alice, 'wiki=github-2');
    expect(asleep.status).toBe(303);
    expect(asleep.headers.get('location')).toBe(`${ADMIN_STATUS_PAGE}?done=asleep`);
    expect(r.processes.isRunning('github-2')).toBe(false);
    await wake(r, alice);
    const synced = await post(r, ADMIN_STATUS_SYNC_FORM, alice, 'wiki=github-1');
    expect(synced.headers.get('location')).toBe(`${ADMIN_STATUS_PAGE}?done=synced`);
    expect(recorded.map((event) => [event.wiki, event.text])).toEqual([
      ['github-2', 'alice asked for a sync; the wiki is asleep, so it was not woken'],
      ['github-1', 'alice started a sync'],
    ]);
  });

  it('refuses a cross-origin POST', async () => {
    const { r, recorded } = await rig();
    const alice = await r.signIn('github', 'alice');
    await wake(r, alice);
    for (const headers of [
      { origin: 'https://evil.example' },
      { referer: 'https://evil.example/page' },
      { origin: 'null' },
    ]) {
      const answer = await post(r, ADMIN_STATUS_SLEEP_FORM, alice, 'wiki=github-1', headers);
      expect(answer.status).toBe(403);
    }
    expect(r.processes.isRunning('github-1')).toBe(true);
    expect(recorded).toEqual([]);
  });

  it('answers a non-admin, a signed-out person and an admin of another host like an unknown address', async () => {
    const { r, recorded } = await rig();
    const alice = await r.signIn('github', 'alice');
    await wake(r, alice);
    const bob = await r.signIn('github', 'bob');
    const carol = await r.signIn('forgejo', 'carol');
    const unknown = await post(r, '/admin/status/nothing', bob, 'wiki=github-1');
    const expected = [unknown.status, await unknown.text()];
    expect(expected[0]).toBe(404);
    for (const cookie of [bob, '', carol]) {
      for (const path of [ADMIN_STATUS_SLEEP_FORM, ADMIN_STATUS_SYNC_FORM]) {
        const answer = await post(r, path, cookie, 'wiki=github-1');
        expect([answer.status, await answer.text()]).toEqual(expected);
      }
    }
    const missing = await post(r, ADMIN_STATUS_SLEEP_FORM, alice, 'wiki=forgejo-3');
    expect([missing.status, await missing.text()]).toEqual(expected);
    const none = await post(r, ADMIN_STATUS_SLEEP_FORM, alice, 'wiki=github-99');
    expect([none.status, await none.text()]).toEqual(expected);
    expect(r.processes.isRunning('github-1')).toBe(true);
    expect(recorded).toEqual([]);
  });

  it('accepts only POST and only a small body', async () => {
    const { r } = await rig();
    const alice = await r.signIn('github', 'alice');
    await wake(r, alice);
    expect((await r.get(ADMIN_STATUS_SLEEP_FORM, alice)).status).toBe(405);
    const big = await post(
      r,
      ADMIN_STATUS_SLEEP_FORM,
      alice,
      `wiki=github-1&pad=${'x'.repeat(ACTION_BODY_LIMIT_BYTES)}`,
    );
    expect(big.status).toBe(413);
    expect(r.processes.isRunning('github-1')).toBe(true);
  });
});
