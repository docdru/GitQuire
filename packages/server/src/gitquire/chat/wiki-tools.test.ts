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
import { runChatTurn } from './agent.ts';
import type { ChatRecord } from './history.ts';
import { createChatProviders, type Fetch } from './providers.ts';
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

async function openWiki(
  files: readonly string[] = FILES,
): Promise<{ tools: WikiTools; exists: (path: string) => boolean }> {
  const dir = mkdtempSync(join(tmpdir(), 'gq-chat-tools-'));
  cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
  for (const path of files) {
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

it.each([
  ['an array', (paths: string[]) => paths],
  ['{ path }', (paths: string[]) => ({ path: paths })],
  ['an array sent as JSON text', (paths: string[]) => JSON.stringify(paths)],
  ['{ path } sent as JSON text', (paths: string[]) => JSON.stringify({ path: paths })],
  ['{ path } holding JSON text', (paths: string[]) => ({ path: JSON.stringify(paths) })],
])('deletes many pages in one call given %s', async (_form, documentFor) => {
  const paths = Array.from({ length: 71 }, (_, day) => `Journal/Day ${day} Fri`);
  const { tools, exists } = await openWiki(['Keep.md', ...paths.map((path) => `${path}.md`)]);

  const result = await tools.call('delete', { document: documentFor(paths) });

  expect(result.output).toContain('71/71 deleted.');
  expect(result.isError).toBe(false);
  expect(paths.filter((path) => exists(`${path}.md`))).toEqual([]);
  expect(exists('Keep.md')).toBe(true);
});

it('deletes a page whose name only looks like JSON text', async () => {
  const { tools, exists } = await openWiki(['[draft] plan.md', '[1].md']);
  for (const document of ['[draft] plan', '[1]']) {
    expect(await tools.call('delete', { document })).toMatchObject({ isError: false });
    expect(exists(`${document}.md`)).toBe(false);
  }
});

function streamed(...chunks: unknown[]): Response {
  const text = [...chunks.map((chunk) => JSON.stringify(chunk)), '[DONE]']
    .map((data) => `data: ${data}\n\n`)
    .join('');
  return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
}

const delta = (value: unknown, finish: string | null = null) => ({
  choices: [{ index: 0, delta: value, finish_reason: finish }],
});

it('deletes a page when the server’s own AI streams the call, and nothing when the call is cut off', async () => {
  const { tools, exists } = await openWiki();
  const callPart = (args: string, name?: string) => ({
    tool_calls: [
      { index: 0, function: { ...(name === undefined ? {} : { name }), arguments: args } },
    ],
  });
  const answers = [
    streamed(delta(callPart('{"document":["no', 'delete')), delta({}, 'length')),
    streamed(
      delta(callPart('{"document":["Old",', 'delete')),
      delta(callPart('"notes/a"]}')),
      delta({}, 'tool_calls'),
    ),
    streamed(delta({ content: 'Deleted Old and a.' }, 'stop')),
  ];
  const sent: { messages: { role: string; content: string }[] }[] = [];
  const doFetch = (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return answers.shift();
  }) as unknown as Fetch;
  const at = '2027-01-01T09:00:00.000Z';
  const chat: ChatRecord = {
    id: 'abcdefghijklmnop',
    title: 'Clean up',
    provider: 'custom',
    model: 'small',
    createdAt: at,
    updatedAt: at,
    messages: [{ role: 'user', text: 'Delete Old and notes/a', at }],
    usage: { inputTokens: 0, outputTokens: 0 },
  };
  const existing: string[][] = [];
  const done = await runChatTurn({
    chat,
    apiKey: '',
    providers: createChatProviders({
      fetch: doFetch,
      aiServer: {
        baseUrl: 'http://ollama:11434/v1',
        label: 'AI',
        models: [{ id: 'small', label: 'Small' }],
      },
    }),
    tools,
    system: 'sys',
    persist: () => {},
    emit: (event) => {
      if (event.type === 'tool-result') existing.push(PAGES.filter(exists));
    },
  });
  expect(done.stopped).toBe('end');
  expect(existing).toEqual([PAGES, ['Keep.md', 'Node.js.md', 'notes/b.md']]);
  expect(sent[1]?.messages.at(-1)).toMatchObject({
    role: 'tool',
    content: expect.stringMatching(/^Error: /),
  });
});
