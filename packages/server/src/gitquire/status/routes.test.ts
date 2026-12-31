import { afterEach, describe, expect, test } from 'vitest';
import { cleanUpRigs, twoHostRig } from '../front-door/two-hosts.test-helper.ts';
import { ADMIN_STATUS_API, ADMIN_STATUS_PAGE, StatusReportSchema } from './report.ts';
import { statusReportFixture } from './report-fixture.ts';

afterEach(cleanUpRigs);

const HTML = { accept: 'text/html' };

function collect() {
  return Promise.resolve(statusReportFixture());
}

describe('admin status routes', () => {
  test('an admin of GitHub sees the page and the JSON of GitHub wikis only, with safe headers', async () => {
    const rig = await twoHostRig({ collectStatus: collect });
    const alice = await rig.signIn('github', 'alice');
    const page = await rig.get(ADMIN_STATUS_PAGE, alice, HTML);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('<h1>Server status</h1>');
    expect(html).toContain('handbook');
    expect(html).not.toContain('docdru/');
    expect(html).toContain('alice (GitHub)');
    expect(html).not.toContain('carol');
    const json = await rig.get(ADMIN_STATUS_API, alice);
    expect(json.status).toBe(200);
    const report = StatusReportSchema.parse(await json.json());
    expect(report.wikis.map((wiki) => wiki.key)).toEqual(['github-101']);
    expect(report.attention).toEqual([]);
    for (const answer of [page, json]) {
      expect(answer.headers.get('cache-control')).toBe('no-store');
      expect(answer.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(answer.headers.get('x-frame-options')).toBe('DENY');
    }
  });

  test('an admin signed in on both hosts sees the wikis of both', async () => {
    const rig = await twoHostRig({ collectStatus: collect });
    const alice = await rig.signIn('github', 'alice');
    const both = await rig.signIn('forgejo', 'carol', alice);
    const json = await rig.get(ADMIN_STATUS_API, both);
    const report = StatusReportSchema.parse(await json.json());
    expect(report).toEqual(statusReportFixture());
  });

  test('HEAD answers like GET without a body', async () => {
    const rig = await twoHostRig({ collectStatus: collect });
    const carol = await rig.signIn('forgejo', 'carol');
    const { httpFetch } = await import('../front-door/two-hosts.test-helper.ts');
    const head = await httpFetch(`${rig.base}${ADMIN_STATUS_PAGE}`, {
      method: 'HEAD',
      headers: { cookie: carol, ...HTML },
    });
    expect(head.status).toBe(200);
    expect(head.headers.get('x-frame-options')).toBe('DENY');
    expect(await head.text()).toBe('');
  });

  test('a non-admin and a signed-out person get what an unknown address gives', async () => {
    const rig = await twoHostRig({ collectStatus: collect });
    const bob = await rig.signIn('github', 'bob');
    for (const cookie of [bob, '']) {
      const page = await rig.get(ADMIN_STATUS_PAGE, cookie, HTML);
      const unknownPage = await rig.get('/admin/nothing-here', cookie, HTML);
      expect(page.status).toBe(unknownPage.status);
      expect(await page.text()).toBe(await unknownPage.text());
      const json = await rig.get(ADMIN_STATUS_API, cookie);
      const unknownJson = await rig.get('/api/front-door/nothing-here', cookie);
      expect(json.status).toBe(unknownJson.status);
      expect(await json.text()).toBe(await unknownJson.text());
    }
    expect((await rig.get(ADMIN_STATUS_PAGE, bob, HTML)).status).toBe(404);
    expect((await rig.get(ADMIN_STATUS_API, bob)).status).toBe(404);
  });

  test('without a collector the admin gets a 404 too', async () => {
    const rig = await twoHostRig();
    const alice = await rig.signIn('github', 'alice');
    expect((await rig.get(ADMIN_STATUS_PAGE, alice, HTML)).status).toBe(404);
    expect((await rig.get(ADMIN_STATUS_API, alice)).status).toBe(404);
  });

  test('the home page links to the status page for admins only', async () => {
    const rig = await twoHostRig({ collectStatus: collect });
    const alice = await rig.signIn('github', 'alice');
    const bob = await rig.signIn('github', 'bob');
    const forAlice = await (await rig.get('/?all', alice, HTML)).text();
    const forBob = await (await rig.get('/?all', bob, HTML)).text();
    expect(forAlice).toContain(`<a href="${ADMIN_STATUS_PAGE}">Server status</a>`);
    expect(forBob).not.toContain('Server status');
  });
});
