import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveServerRuntimeConfig } from '@gitquire/core';
import { afterEach, expect, it } from 'vitest';
import { ConfigSchema } from '../../config/schema.ts';
import { _resetDocExtensionsForTests } from '../../doc-extensions.ts';
import { buildIngressPolicy } from '../../ingress-policy.ts';
import { listenOnLoopback } from '../../loopback-rig-test-helpers.ts';
import { createMcpHttpHandler } from '../../mcp-http.ts';
import { mountMcpAndApi } from '../../mcp-mount.ts';
import { createServer } from '../../server-factory.ts';
import type { SessionUser } from '../access-gate.ts';
import { createLoopbackWikiTools, type WikiTools } from './wiki-tools.ts';

const USER: SessionUser = { id: 7, login: 'alice', name: 'Alice', avatarUrl: '' };
const PAGES = ['Keep.md', 'Old.md', 'Node.js.md', 'notes/a.md', 'notes/b.md'];
const OTHER_FILES = [
  'notes/todo.txt',
  'notes/data.csv',
  'notes/logo.svg',
  'notes/flow.mmd',
  'notes/sketch.excalidraw',
  'notes/photo.png',
  '.gitquire/templates/t.md',
];
const FILES = [...PAGES, ...OTHER_FILES];

const log = {
  error: () => {},
  warn: () => {},
  info: () => {},
  debug: () => {},
  child: () => log,
} as never;

let cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
  _resetDocExtensionsForTests();
});

async function openWiki(): Promise<{ tools: WikiTools; exists: (path: string) => boolean }> {
  const dir = mkdtempSync(join(tmpdir(), 'gq-chat-tools-'));
  cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
  for (const path of FILES) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), `# ${path}\n`);
  }
  const wiki = createServer({
    contentDir: dir,
    projectDir: dir,
    quiet: true,
    debounce: 20,
    maxDebounce: 100,
    gitEnabled: false,
  });
  cleanups.push(() => wiki.destroy());
  await wiki.ready;
  const config = ConfigSchema.parse({});
  let port = 0;
  const handler = createMcpHttpHandler({
    contentDir: dir,
    projectDir: dir,
    config,
    getServerUrl: () => `http://127.0.0.1:${port}`,
  });
  const http: HttpServer = createHttpServer();
  const mount = mountMcpAndApi({
    httpServer: http,
    nativeApi: wiki.nativeApi,
    hocuspocus: wiki.hocuspocus,
    mcpHttpHandler: handler,
    ingressPolicy: buildIngressPolicy({ serverRuntime: resolveServerRuntimeConfig(config) }),
    log,
  });
  ({ port } = await listenOnLoopback(http));
  cleanups.push(async () => {
    await handler.close();
    await mount.shutdown();
    await new Promise<void>((done) => http.close(() => done()));
  });
  const tools = await createLoopbackWikiTools({ clientName: 'test', version: '0' })(USER, port);
  cleanups.push(() => tools.close());
  return { tools, exists: (path) => existsSync(join(dir, path)) };
}

it('deletes pages through the wiki tools, and nothing but pages', async () => {
  const { tools, exists } = await openWiki();

  const spec = tools.specs.find((tool) => tool.name === 'delete');
  expect(Object.keys((spec?.inputSchema.properties ?? {}) as object)).toEqual(['document']);
  expect(spec?.inputSchema.required).toEqual(['document']);
  expect(spec?.description).not.toMatch(/folder|template|asset/);

  expect(await tools.call('delete', { document: 'Old' })).toMatchObject({ isError: false });
  expect(await tools.call('delete', { document: 'Node.js' })).toMatchObject({ isError: false });
  expect(await tools.call('delete', { document: ['notes/a', 'notes/b.md'] })).toMatchObject({
    isError: false,
  });
  expect(FILES.filter(exists)).toEqual(['Keep.md', ...OTHER_FILES]);

  for (const input of [
    ...OTHER_FILES.flatMap((path) => [{ document: path }, { document: `${path}.md` }]),
    { document: 'Keep', pagesOnly: false },
    { document: ['Keep', '.gitquire/templates/t'] },
    { folder: '.gitquire' },
    { template: { path: 't' } },
    { document: 'Missing' },
    {},
  ]) {
    expect(await tools.call('delete', input), JSON.stringify(input)).toMatchObject({
      isError: true,
    });
  }
  expect(FILES.filter(exists)).toEqual(['Keep.md', ...OTHER_FILES]);
});
