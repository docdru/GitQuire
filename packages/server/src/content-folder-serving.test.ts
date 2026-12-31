import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { BootedServer } from './boot.ts';
import { bootCompositionRig } from './composition-rig.test-helper.ts';

let root: string;
let wiki: string;
let docs: string;
let server: BootedServer;

const get = (path: string) => fetch(`http://127.0.0.1:${server.port}${path}`);

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'gq-content-folder-'));
  wiki = join(root, 'wiki');
  docs = join(wiki, 'docs');
  for (const [folder, text] of [
    [docs, 'inside'],
    [join(wiki, 'other'), 'other'],
    [join(root, 'elsewhere'), 'outside'],
  ] as const) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'page.md'), text);
    writeFileSync(join(folder, 'data.json'), JSON.stringify(text));
  }
  mkdirSync(join(wiki, '.gitquire'));
  writeFileSync(join(wiki, '.gitquire', 'config.yml'), '');
  server = await bootCompositionRig(docs, { projectDir: wiki, serveContentAssets: true });
  await server.ready;
}, 60_000);

afterAll(async () => {
  await server?.destroy();
  rmSync(root, { recursive: true, force: true });
});

test('files are served while the content folder lies inside the wiki', async () => {
  expect(await (await get('/page.md')).text()).toBe('inside');
  expect(await (await get('/data.json')).json()).toBe('inside');
});

test('nothing is served while the content folder is missing, a file or outside the wiki', async () => {
  renameSync(docs, join(wiki, 'docs-before'));
  expect((await get('/page.md')).status).toBe(503);
  expect((await get('/api/documents')).status).toBe(503);
  writeFileSync(docs, 'a file');
  expect((await get('/page.md')).status).toBe(503);
  expect((await get('/api/documents')).status).toBe(503);
  rmSync(docs);
  for (const target of [join(root, 'elsewhere'), join(wiki, '.gitquire')]) {
    symlinkSync(target, docs);
    for (const path of ['/page.md', '/data.json', '/config.yml', '/api/documents', '/']) {
      expect((await get(path)).status, path).toBe(503);
    }
    expect((await get('/healthz')).status).toBe(200);
    await expect(
      new Promise((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${server.port}/collab`);
        socket.onopen = resolve;
        socket.onerror = () => reject(new Error('refused'));
      }),
    ).rejects.toThrow('refused');
    rmSync(docs);
  }
  symlinkSync('other', docs);
  expect(await (await get('/page.md')).text()).toBe('other');
  rmSync(docs);
  renameSync(join(wiki, 'docs-before'), docs);
  expect(await (await get('/page.md')).text()).toBe('inside');
});
