import { afterEach, describe, expect, it } from 'vitest';
import { cleanUpRigs, twoHostRig } from './two-hosts.test-helper.ts';

afterEach(cleanUpRigs);

describe('wiki routes kept for the front door', () => {
  it.each([
    '/api/gitquire/stop-state',
    '/api/gitquire/status',
    '/api/gitquire/sync-now',
    '/api//gitquire/status',
    '/api/gitquire/x/../status',
    '/api/gitquire/%73tatus',
    '/api/gitquire%2Fsync-now',
    '/api/gitquire/stop-state/',
  ])('are not forwarded from a browser: %s', async (path) => {
    const rig = await twoHostRig();
    const alice = await rig.signIn('github', 'alice');
    const answer = await rig.get(`/w/github/team/g${path}`, alice);
    expect(answer.status).toBe(404);
    expect(await answer.json()).toEqual({ error: 'not-found' });
  });

  it('still forwards ordinary wiki API paths', async () => {
    const rig = await twoHostRig();
    const alice = await rig.signIn('github', 'alice');
    const answer = await rig.get('/w/github/team/g/api/gitquire/people', alice);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ url: '/api/gitquire/people' });
  });
});
