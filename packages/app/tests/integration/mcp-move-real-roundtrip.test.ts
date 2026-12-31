import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigSchema } from '@gitquire/server';
import { afterEach, describe, expect, test } from 'vitest';
import { register as registerEdit } from '../../../server/src/mcp/tools/edit';
import { register as registerMove } from '../../../server/src/mcp/tools/move';
import type { ServerInstance } from '../../../server/src/mcp/tools/shared';
import { awaitFileWatcherIndexed, createInspectableServer } from './test-harness';

interface ToolResult {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

interface RegisteredTool {
  name: string;
  description: string;
  handler: (args: Record<string, unknown>) => Promise<ToolResult>;
}

function createCapturingServer() {
  const registrations: RegisteredTool[] = [];
  const server = {
    registerTool(
      name: string,
      config: { description?: string },
      handler: RegisteredTool['handler'],
    ) {
      registrations.push({ name, description: config.description ?? '', handler });
    },
  } as unknown as ServerInstance;
  return { server, registrations };
}

function getTool(registrations: RegisteredTool[], name: string): RegisteredTool {
  const tool = registrations.find((r) => r.name === name);
  if (!tool) throw new Error(`Tool ${name} not registered`);
  return tool;
}

const cleanups: Array<() => Promise<void> | void> = [];
const BASE_CONFIG = ConfigSchema.parse({});

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

describe('MCP move tool — real roundtrip against live OK server (QA-004 / QA-005)', () => {
  test('QA-004: move (folder) posts to live /api/rename-path → folder + backlinks rewrite on disk', async () => {
    const server = await createInspectableServer();
    cleanups.push(() => server.shutdown());

    mkdirSync(join(server.contentDir, 'articles'), { recursive: true });
    writeFileSync(join(server.contentDir, 'articles', 'a.md'), '# A\n', 'utf-8');
    writeFileSync(join(server.contentDir, 'articles', 'b.md'), '# B\n', 'utf-8');
    writeFileSync(join(server.contentDir, 'articles', 'c.md'), '# C\n', 'utf-8');
    writeFileSync(
      join(server.contentDir, 'index.md'),
      '# Index\n\nLink: [[articles/a]]\n',
      'utf-8',
    );
    await Promise.all([
      awaitFileWatcherIndexed(server, 'articles/a'),
      awaitFileWatcherIndexed(server, 'articles/b'),
      awaitFileWatcherIndexed(server, 'articles/c'),
      awaitFileWatcherIndexed(server, 'index'),
    ]);

    const { server: mcp, registrations } = createCapturingServer();
    registerMove(mcp, {
      serverUrl: `http://127.0.0.1:${server.port}`,
      config: BASE_CONFIG,
      resolveCwd: async () => server.contentDir,
    });
    const tool = getTool(registrations, 'move');

    const result = await tool.handler({
      from: 'articles',
      to: 'essays',
    });

    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toContain('Renamed folder articles/ → essays/');
    const structured = result.structuredContent as {
      ok: boolean;
      renamed: Array<{ fromDocName: string; toDocName: string }>;
      rewrittenDocs: Array<{ docName: string; rewrites: number }>;
      previewUrls?: Record<string, string>;
    };
    expect(structured.ok).toBe(true);
    expect(structured.renamed).toHaveLength(3);
    const fromPaths = structured.renamed.map((r) => r.fromDocName).sort();
    expect(fromPaths).toEqual(['articles/a', 'articles/b', 'articles/c']);
    const toPaths = structured.renamed.map((r) => r.toDocName).sort();
    expect(toPaths).toEqual(['essays/a', 'essays/b', 'essays/c']);
    const rewrittenNames = structured.rewrittenDocs.map((d) => d.docName);
    expect(rewrittenNames).toContain('index');

    expect(existsSync(join(server.contentDir, 'essays', 'a.md'))).toBe(true);
    expect(existsSync(join(server.contentDir, 'essays', 'b.md'))).toBe(true);
    expect(existsSync(join(server.contentDir, 'essays', 'c.md'))).toBe(true);
    expect(existsSync(join(server.contentDir, 'articles', 'a.md'))).toBe(false);
    expect(existsSync(join(server.contentDir, 'articles'))).toBe(false);
    const indexBody = readFileSync(join(server.contentDir, 'index.md'), 'utf-8');
    expect(indexBody).toBe('# Index\n\nLink: [[essays/a|articles/a]]\n');
  }, 60_000);

  test('a page whose name ends in dots can be edited and renamed, and paths stay inside the wiki', async () => {
    const server = await createInspectableServer();
    cleanups.push(() => server.shutdown());
    writeFileSync(join(server.contentDir, 'Some Title....md'), '# Some Title\n', 'utf-8');
    writeFileSync(join(server.contentDir, 'index.md'), 'Link: [[Some Title...]]\n', 'utf-8');
    await Promise.all([
      awaitFileWatcherIndexed(server, 'Some Title...'),
      awaitFileWatcherIndexed(server, 'index'),
    ]);
    const { server: mcp, registrations } = createCapturingServer();
    const deps = {
      serverUrl: `http://127.0.0.1:${server.port}`,
      config: BASE_CONFIG,
      resolveCwd: async () => server.contentDir,
    };
    registerMove(mcp, deps);
    registerEdit(mcp, deps);

    const edited = await getTool(registrations, 'edit').handler({
      document: { path: 'Some Title....md', frontmatter: { type: 'book' } },
    });
    expect(edited.isError, edited.content[0]?.text).toBeUndefined();

    const move = getTool(registrations, 'move');
    for (const to of ['../outside', 'notes/../../outside']) {
      expect((await move.handler({ from: 'Some Title...', to })).isError).toBe(true);
    }
    expect(existsSync(join(server.contentDir, '..', 'outside.md'))).toBe(false);

    const moved = await move.handler({ from: 'Some Title....md', to: 'Renamed.md' });
    expect(moved.isError, moved.content[0]?.text).toBeUndefined();
    expect(existsSync(join(server.contentDir, 'Some Title....md'))).toBe(false);
    expect(readFileSync(join(server.contentDir, 'Renamed.md'), 'utf-8')).toBe(
      '---\ntype: book\n---\n\n# Renamed\n',
    );
    expect(readFileSync(join(server.contentDir, 'index.md'), 'utf-8')).toBe('Link: [[Renamed]]\n');
  }, 60_000);

  test('QA-005: move (document) posts to live /api/rename-path with kind:file → backlinks rewrite', async () => {
    const server = await createInspectableServer();
    cleanups.push(() => server.shutdown());

    writeFileSync(join(server.contentDir, 'auth.md'), '# Auth\n', 'utf-8');
    writeFileSync(join(server.contentDir, 'index.md'), '# Index\n\nLink: [[auth]]\n', 'utf-8');
    await Promise.all([
      awaitFileWatcherIndexed(server, 'auth'),
      awaitFileWatcherIndexed(server, 'index'),
    ]);

    const { server: mcp, registrations } = createCapturingServer();
    registerMove(mcp, {
      serverUrl: `http://127.0.0.1:${server.port}`,
      config: BASE_CONFIG,
      resolveCwd: async () => server.contentDir,
    });
    const tool = getTool(registrations, 'move');

    const result = await tool.handler({
      from: 'auth',
      to: 'sso',
    });

    expect(result.isError).toBeUndefined();
    const structured = result.structuredContent as {
      ok: boolean;
      renamed: Array<{
        fromDocName: string;
        toDocName: string;
      }>;
      rewrittenDocs: Array<{ docName: string; rewrites: number }>;
    };
    expect(structured.ok).toBe(true);
    expect(structured.renamed).toEqual([
      {
        fromDocName: 'auth',
        toDocName: 'sso',
      },
    ]);
    const rewrittenNames = structured.rewrittenDocs.map((d) => d.docName);
    expect(rewrittenNames).toContain('index');

    expect(existsSync(join(server.contentDir, 'sso.md'))).toBe(true);
    expect(existsSync(join(server.contentDir, 'auth.md'))).toBe(false);
    const indexBody = readFileSync(join(server.contentDir, 'index.md'), 'utf-8');
    expect(indexBody).toBe('# Index\n\nLink: [[sso]]\n');
  }, 60_000);
});
