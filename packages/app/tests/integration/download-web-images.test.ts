import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createInspectableServer, createMultiClientContext, pollUntil } from './test-harness';

const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');

vi.mock('../../../server/src/gitquire/web-image-download.ts', () => ({
  downloadWebImage: async (url: string) =>
    url.includes('missing')
      ? { ok: false, reason: 'not-found' }
      : { ok: true, image: { bytes: SVG, sha: 'a'.repeat(64), extension: 'svg' } },
}));

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const BEFORE =
  '# Trip\n\n![cat](https://example.org/My%20Cat.svg)\n\n![gone](https://example.org/missing.svg)\n';

async function startServer() {
  const server = await createInspectableServer();
  cleanups.push(() => server.shutdown());
  const res = await fetch(`http://127.0.0.1:${server.port}/api/agent-write-md`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ docName: 'trip', markdown: BEFORE, position: 'replace' }),
  });
  expect(res.status).toBe(200);
  return server;
}

async function downloadImages(port: number) {
  const res = await fetch(`http://127.0.0.1:${port}/api/download-images`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ docName: 'trip' }),
  });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    found: 2,
    downloaded: 1,
    failed: [{ url: 'https://example.org/missing.svg', reason: 'not-found' }],
  });
}

function savedReference(markdown: string): string {
  return decodeURIComponent(/!\[cat\]\(\/([^)]+)\)/.exec(markdown)?.[1] ?? '');
}

describe('downloading the web images of a page', () => {
  test('changes the page in an open editor and on disk', async () => {
    const server = await startServer();
    const ctx = await createMultiClientContext({ server, docName: 'trip', clientCount: 1 });
    cleanups.push(() => ctx.cleanup());
    const source = () =>
      ctx.pools[0].getActive()?.provider.document.getText('source').toString() ?? '';
    await pollUntil(() => source() === BEFORE, 8000, 50);

    await downloadImages(server.port);

    await pollUntil(() => source().includes('![cat](/'), 5000, 25);
    const reference = savedReference(source());
    expect(reference.endsWith('My Cat.svg')).toBe(true);
    expect(source()).toContain('![gone](https://example.org/missing.svg)');
    expect(existsSync(join(server.contentDir, reference))).toBe(true);
    expect(readFileSync(join(server.contentDir, 'trip.md'), 'utf-8')).toBe(source());
    const fragment = ctx.pools[0].getActive()?.provider.document.getXmlFragment('default');
    await pollUntil(() => fragment?.toString().includes('Cat.svg') === true, 5000, 25);
    expect(fragment?.toString()).not.toContain('example.org/My');
  }, 30_000);

  test('changes a page nobody has open', async () => {
    const server = await startServer();
    await downloadImages(server.port);
    const markdown = readFileSync(join(server.contentDir, 'trip.md'), 'utf-8');
    expect(existsSync(join(server.contentDir, savedReference(markdown)))).toBe(true);
    expect(markdown).toContain('![gone](https://example.org/missing.svg)');
  }, 30_000);
});
