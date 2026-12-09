import { mkdtempSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, test } from 'vitest';
import { makeCaptureRes } from '../composition-rig.test-helper.ts';
import { createLintWriteRoutes } from './lint-write-routes.ts';

type Deps = Parameters<typeof createLintWriteRoutes>[0];

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function notDispatched(): never {
  throw new Error('Dependency is not used by this test');
}

function buildGroup(overrides: Partial<Deps> = {}) {
  const contentDir = mkdtempSync(join(tmpdir(), 'ok-lint-write-routes-'));
  roots.push(contentDir);
  const deps = {
    contentDir,
    projectDir: undefined,
    signalLintConfigChanged: notDispatched,
    getLinterBaseConfig: undefined,
    unmatchedGlobProblems: () => [],
    signalChannel: undefined,
    ...overrides,
  } satisfies Deps;
  return { contentDir, group: createLintWriteRoutes(deps) };
}

function makeReq(path: string, body: unknown): IncomingMessage {
  const req = Readable.from(Buffer.from(JSON.stringify(body))) as unknown as IncomingMessage;
  req.method = 'POST';
  req.url = path;
  req.headers = { host: 'localhost', 'content-type': 'application/json' };
  return req;
}

async function dispatch(
  group: ReturnType<typeof createLintWriteRoutes>,
  path: string,
  body: unknown,
) {
  const route = group.table.resolve(path);
  if (!route?.dispatch) throw new Error(`${path} did not resolve to a dispatch handler`);
  const { res, captured } = makeCaptureRes();
  await route.dispatch(makeReq(path, body), res);
  return captured;
}

describe('createLintWriteRoutes table', () => {
  test('registers only the frontmatter schema write path and classifies it as mutating', () => {
    const { group } = buildGroup();
    expect([...group.paths]).toEqual(['/api/lint/frontmatter-schema']);
    expect(group.table.isMutating('/api/lint/frontmatter-schema')).toBe(true);
  });
});

describe('createLintWriteRoutes config handlers', () => {
  test('creates a frontmatter schema and schedules files before lint invalidation', async () => {
    const signals: string[] = [];
    const { contentDir, group } = buildGroup({
      signalChannel: (channel) => signals.push(channel),
      signalLintConfigChanged: () => signals.push('lint-config'),
    });
    const response = await dispatch(group, '/api/lint/frontmatter-schema', {
      file: '.gitquire/schemas/native.schema.json',
    });
    expect(response.status).toBe(200);
    expect(
      JSON.parse(readFileSync(join(contentDir, '.gitquire/schemas/native.schema.json'), 'utf8')),
    ).toEqual({ $schema: 'http://json-schema.org/draft-07/schema#', type: 'object' });
    expect(signals).toEqual(['files', 'lint-config']);
  });

  test('rejects __proto__ schema fields with a caller-facing validation detail', async () => {
    const { group } = buildGroup();
    const response = await dispatch(group, '/api/lint/frontmatter-schema', {
      file: '.gitquire/schemas/native.schema.json',
      field: '__proto__',
      constraint: { type: 'string' },
    });
    expect(response.status).toBe(400);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(JSON.parse(response.body)).toMatchObject({
      type: 'urn:ok:error:invalid-request',
      detail: 'field: schema property name cannot be __proto__',
    });
  });
});

describe('createLintWriteRoutes lint-fix heading links', () => {
  test('hands the fixed page, without later edits, to the heading follower and reports its warnings', async () => {
    const before = '# Guide\n\n## Setup:\n\nText.\n';
    let editDuringFlush = (): void => {};
    const followed: Parameters<Deps['followAgentHeadingRenames']>[0][] = [];
    const { group, sessionManager } = buildGroup({
      requireNonEmptyDocName: (docName) => docName ?? null,
      resolveDocFilePath: () => 'guide.md',
      getLinterBaseConfig: () => ({
        ...DEFAULT_LINTER_CONFIG,
        plugins: {
          ...DEFAULT_LINTER_CONFIG.plugins,
          markdownlint: { ...DEFAULT_LINTER_CONFIG.plugins.markdownlint, enabled: true },
        },
      }),
      markAgentWriteStore: () => {},
      flushDiskAndDetectOutcome: async () => {
        editDuringFlush();
        return null;
      },
      flushDocToDisk: () => {},
      followAgentHeadingRenames: async (write) => {
        followed.push(write);
        return [
          {
            kind: 'heading-links-updated',
            docNames: ['plan'],
            message: 'Updated links to renamed headings in: plan.md',
          },
        ];
      },
    });
    try {
      const seeded = await sessionManager.getSession('guide', 'seed');
      const text = seeded.dc.document.getText('source');
      text.insert(0, before);
      editDuringFlush = () => text.insert(text.length, '\n## Person\n');
      const response = await dispatch(group, '/api/lint/fix', { docName: 'guide' });
      expect(response.status).toBe(200);
      expect(followed).toHaveLength(1);
      expect(followed[0]).toMatchObject({
        docName: 'guide',
        before,
        after: '# Guide\n\n## Setup\n\nText.\n',
        actor: { kind: 'anonymous' },
      });
      expect(JSON.parse(response.body).warnings).toContain(
        'Updated links to renamed headings in: plan.md',
      );
    } finally {
      await sessionManager.closeAll();
    }
  });
  test('a held save answered as success leaves the heading links alone', async () => {
    const followed: Parameters<Deps['followAgentHeadingRenames']>[0][] = [];
    const { group, sessionManager } = buildGroup({
      requireNonEmptyDocName: (docName) => docName ?? null,
      resolveDocFilePath: () => 'guide.md',
      getLinterBaseConfig: () => ({
        ...DEFAULT_LINTER_CONFIG,
        plugins: {
          ...DEFAULT_LINTER_CONFIG.plugins,
          markdownlint: { ...DEFAULT_LINTER_CONFIG.plugins.markdownlint, enabled: true },
        },
      }),
      markAgentWriteStore: () => {},
      flushDiskAndDetectOutcome: async () => ({
        kind: 'failure',
        failure: {
          code: GQ_STORE_HELD,
          message: 'guide was not saved',
          held: { reason: 'pending-unsettled' },
        },
      }),
      flushDocToDisk: () => {},
      followAgentHeadingRenames: async (write) => {
        followed.push(write);
        return [];
      },
    });
    try {
      const seeded = await sessionManager.getSession('guide', 'seed');
      seeded.dc.document.getText('source').insert(0, '# Guide\n\n## Setup:\n\nText.\n');
      const response = await dispatch(group, '/api/lint/fix', { docName: 'guide' });
      expect(response.status).toBe(200);
      expect(followed).toEqual([]);
    } finally {
      await sessionManager.closeAll();
    }
  });
});
