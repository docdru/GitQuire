import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { ConfigSchema } from '../config/schema.ts';
import { _resetDocExtensionsForTests } from '../doc-extensions.ts';
import { listenOnLoopback } from '../loopback-rig-test-helpers.ts';
import { register as registerEdit } from '../mcp/tools/edit.ts';
import { register as registerMove } from '../mcp/tools/move.ts';
import type { ServerInstance } from '../mcp/tools/shared.ts';
import { register as registerWrite } from '../mcp/tools/write.ts';
import { createServer } from '../server-factory.ts';

interface ToolResult {
  content: Array<{ text: string }>;
  structuredContent?: Record<string, unknown> & { document?: { path?: string } };
  isError?: boolean;
}
type Tool = (args: Record<string, unknown>) => Promise<ToolResult>;

let dir: string;
let wiki: ReturnType<typeof createServer> | undefined;
let http: HttpServer | undefined;

async function openWiki(style: string, pages: Record<string, string> = {}) {
  dir = mkdtempSync(join(tmpdir(), 'gq-agent-names-'));
  for (const [path, content] of Object.entries({
    ...pages,
    '.gitquire/config.yml': `naming:\n  style: ${style}\n`,
  })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const server = createServer({
    contentDir: dir,
    projectDir: dir,
    quiet: true,
    debounce: 20,
    maxDebounce: 100,
    gitEnabled: false,
  });
  wiki = server;
  await server.ready;
  http = createHttpServer((req, res) => {
    void server.nativeApi.dispatch(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end('{}');
    });
  });
  const { port } = await listenOnLoopback(http);
  const tools = new Map<string, Tool>();
  const registry = {
    registerTool: (name: string, _config: unknown, tool: Tool) => tools.set(name, tool),
  } as unknown as ServerInstance;
  const deps = {
    serverUrl: `http://127.0.0.1:${port}`,
    config: ConfigSchema.parse({}),
    resolveCwd: async () => dir,
  };
  registerWrite(registry, deps);
  registerEdit(registry, deps);
  registerMove(registry, deps);
  return async (name: string, args: Record<string, unknown>) => {
    const result = await tools.get(name)?.(args);
    if (result === undefined) throw new Error(`no tool ${name}`);
    return {
      failed: result.isError === true,
      text: result.content[0]?.text ?? '',
      path: result.structuredContent?.document?.path,
      structured: result.structuredContent,
    };
  };
}

const read = (path: string) => readFileSync(join(dir, path), 'utf8');
const exists = (path: string) => existsSync(join(dir, path));

afterEach(async () => {
  await new Promise<void>((done) => (http ? http.close(() => done()) : done()));
  await wiki?.destroy();
  http = undefined;
  wiki = undefined;
  _resetDocExtensionsForTests();
  rmSync(dir, { recursive: true, force: true });
});

describe('pages written by an agent', () => {
  test('a new page keeps its name with "natural", unsafe characters aside', async () => {
    const call = await openWiki('natural', { 'Team Notes/a.md': '# A\n' });
    const written = await call('write', {
      document: { path: 'team-notes/Q1: Plan?', content: '# Q1: Plan?\n' },
    });
    expect(written.text).toContain('Saved as "Team Notes/Q1 - Plan"');
    expect(written.path).toBe('Team Notes/Q1 - Plan');
    expect(read('Team Notes/Q1 - Plan.md')).toBe('# Q1: Plan?\n');

    const plain = await call('write', { document: { path: 'Kick Off', content: '# Kick Off\n' } });
    expect(plain.path).toBeUndefined();
    expect(exists('Kick Off.md')).toBe(true);
  });

  test('a new page gets the hyphenated name with "slug", fixed names excepted', async () => {
    const call = await openWiki('slug');
    const batch = await call('write', {
      documents: [
        { path: 'Kick Off', content: '# Kick Off\n' },
        { path: 'README', content: '# Hello\n' },
      ],
    });
    expect(batch.failed).toBe(false);
    expect(batch.text).toContain('Saved as "kick-off"');
    expect(batch.structured?.documents).toMatchObject([
      { docName: 'kick-off', ok: true },
      { docName: 'README', ok: true },
    ]);
    expect(exists('kick-off.md') && exists('README.md')).toBe(true);
  });

  test('a look-alike or an existing saved name is refused, nothing is written', async () => {
    const call = await openWiki('natural', { 'Kick Off.md': '# Kick Off\n' });
    const alike = await call('write', { document: { path: 'kick off', content: 'x\n' } });
    expect(alike.failed).toBe(true);
    expect(alike.text).toContain('too close to the existing "Kick Off"');
    const saved = await call('write', {
      document: { path: 'Kick Off?', content: 'x\n', position: 'replace' },
    });
    expect(saved.failed).toBe(true);
    expect(saved.text).toContain('saves "Kick Off?" as "Kick Off"');
    expect(read('Kick Off.md')).toBe('# Kick Off\n');
  });

  test('a new folder reports its saved name', async () => {
    const call = await openWiki('slug');
    const made = await call('write', { folder: { path: 'Team Notes' } });
    expect(made.structured?.folder).toMatchObject({ ok: true, path: 'team-notes' });
    expect(made.text).toContain('saved name of "Team Notes"');
  });
});

describe('a title changed by an agent', () => {
  test('renames the file and reports the new path, with body, metadata and full writes', async () => {
    const call = await openWiki('natural', {
      'notes/Plan.md': '# Plan\n\ntext\n',
      'Other.md': 'See [[Plan]].\n',
    });
    const edited = await call('edit', {
      document: { path: 'notes/Plan', find: '# Plan', replace: '# Plan B' },
    });
    expect(edited.path).toBe('notes/Plan B');
    expect(edited.text).toContain('"notes/Plan" is now "notes/Plan B"');
    expect(read('notes/Plan B.md')).toBe('# Plan B\n\ntext\n');
    expect(exists('notes/Plan.md')).toBe(false);
    expect(read('Other.md')).toBe('See [[Plan B]].\n');

    const replaced = await call('write', {
      document: { path: 'notes/Plan B', content: '# Plan C\n', position: 'replace' },
    });
    expect(replaced.path).toBe('notes/Plan C');

    await call('edit', { document: { path: 'notes/Plan C', frontmatter: { title: 'Plan C' } } });
    const titled = await call('edit', {
      document: { path: 'notes/Plan C', frontmatter: { title: 'Plan D' } },
    });
    expect(titled.text).not.toContain('is now');
    expect(exists('notes/Plan C.md')).toBe(true);
  });

  test('leaves the file alone when a heading that is not its name changes', async () => {
    const call = await openWiki('natural', {
      'Books/Some Book.md': '---\nTitle: Some Book\n---\nnotes\n\n# [[Quotes]]\n',
      'Daily.md': '# Tasks\n\ntext\n',
      'Empty.md': 'text\n',
    });
    const quotes = await call('edit', {
      document: { path: 'Books/Some Book', find: '# [[Quotes]]', replace: '# Citations' },
    });
    expect(quotes.text).not.toContain('is now');
    const tasks = await call('edit', {
      document: { path: 'Daily', find: '# Tasks', replace: '# Chores' },
    });
    expect(tasks.text).not.toContain('is now');
    const added = await call('write', {
      document: { path: 'Empty', content: '# Agenda\n\ntext\n', position: 'replace' },
    });
    expect(added.text).not.toContain('is now');
    expect(read('Daily.md')).toBe('# Chores\n\ntext\n');
    expect(exists('Books/Some Book.md') && exists('Daily.md') && exists('Empty.md')).toBe(true);
  });

  test('keeps the file name when it is taken, fixed, or the title stays', async () => {
    const call = await openWiki('natural', {
      'Plan.md': '# Plan\n\ntext\n',
      'Taken.md': '# Taken\n',
      'README.md': '# Hello\n',
    });
    const taken = await call('edit', {
      document: { path: 'Plan', find: '# Plan', replace: '# Taken' },
    });
    expect(taken.failed).toBe(false);
    expect(taken.text).toContain('The title changed, but the file keeps its path "Plan"');
    expect(read('Plan.md')).toBe('# Taken\n\ntext\n');

    const fixed = await call('edit', {
      document: { path: 'README', find: 'Hello', replace: 'Welcome' },
    });
    expect(fixed.text).not.toContain('renamed');
    const body = await call('edit', { document: { path: 'Plan', find: 'text', replace: 'more' } });
    expect(body.path).toBeUndefined();
    expect(exists('README.md') && exists('Plan.md')).toBe(true);
  });
});

test('a move reports the name that was saved', async () => {
  const call = await openWiki('natural', { 'Plan.md': '# Plan\n' });
  const moved = await call('move', { from: 'Plan', to: 'Plan: B' });
  expect(moved.structured?.renamed).toEqual([{ fromDocName: 'Plan', toDocName: 'Plan - B' }]);
  expect(moved.text).toContain('Plan - B');
});
