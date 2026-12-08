import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { DEFAULT_LINTER_CONFIG } from '@gitquire/core';
import { Hocuspocus } from '@hocuspocus/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { AgentSessionManager } from '../agent-sessions.ts';
import { makeCaptureRes } from '../composition-rig.test-helper.ts';
import { createTestConflictAuthority } from '../conflict-authority.test-helper.ts';
import { DocInConflictError } from '../conflict-errors.ts';
import { GQ_STORE_HELD } from '../document-durability-state.ts';
import { loggerFactory } from '../logger.ts';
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
  const hocuspocus = new Hocuspocus({ quiet: true });
  const deps = {
    conflicts: createTestConflictAuthority(contentDir),
    contentDir,
    projectDir: undefined,
    signalLintConfigChanged: notDispatched,
    getLinterBaseConfig: undefined,
    unmatchedGlobProblems: () => [],
    signalChannel: undefined,
    requireNonEmptyDocName: notDispatched,
    resolveAlias: (docName) => docName,
    getPrincipal: undefined,
    resolveDocFilePath: notDispatched,
    summaryResponseFields: () => ({ stored: undefined }),
    sessionManager: new AgentSessionManager(hocuspocus),
    options: {},
    agentPresenceBroadcaster: undefined,
    buildAgentActor: notDispatched,
    flushDiskAndDetectOutcome: notDispatched,
    markAgentWriteStore: notDispatched,
    respondPersistenceFailure: notDispatched,
    respondStaleExternalWrite: notDispatched,
    flushDocToDisk: notDispatched,
    followAgentHeadingRenames: notDispatched,
    log: loggerFactory.getLogger('test'),
    ...overrides,
  } satisfies Deps;
  return { contentDir, group: createLintWriteRoutes(deps), sessionManager: deps.sessionManager };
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

const PATHS = ['/api/lint/markdownlint-config', '/api/lint/frontmatter-schema', '/api/lint/fix'];

describe('createLintWriteRoutes table', () => {
  test('registers exactly the three lint write paths and classifies all three as mutating', async () => {
    const { group, sessionManager } = buildGroup();
    try {
      expect([...group.paths].sort()).toEqual([...PATHS].sort());
      for (const path of PATHS) expect(group.table.isMutating(path), path).toBe(true);
    } finally {
      await sessionManager.closeAll();
    }
  });
});

describe('createLintWriteRoutes config handlers', () => {
  test('persists a markdownlint rule before invalidating the shared config generation', async () => {
    const signals: string[] = [];
    const { contentDir, group, sessionManager } = buildGroup({
      signalLintConfigChanged: () => signals.push('lint-config'),
    });
    try {
      const response = await dispatch(group, '/api/lint/markdownlint-config', {
        ruleId: 'MD012',
        value: false,
      });
      expect(response.status).toBe(200);
      expect(readFileSync(join(contentDir, '.markdownlint.json'), 'utf8')).toContain(
        '"MD012": false',
      );
      expect(signals).toEqual(['lint-config']);
    } finally {
      await sessionManager.closeAll();
    }
  });

  test('creates a frontmatter schema and schedules files before lint invalidation', async () => {
    const signals: string[] = [];
    const { contentDir, group, sessionManager } = buildGroup({
      signalChannel: (channel) => signals.push(channel),
      signalLintConfigChanged: () => signals.push('lint-config'),
    });
    try {
      const response = await dispatch(group, '/api/lint/frontmatter-schema', {
        file: '.gitquire/schemas/native.schema.json',
      });
      expect(response.status).toBe(200);
      expect(
        JSON.parse(readFileSync(join(contentDir, '.gitquire/schemas/native.schema.json'), 'utf8')),
      ).toEqual({ $schema: 'http://json-schema.org/draft-07/schema#', type: 'object' });
      expect(signals).toEqual(['files', 'lint-config']);
    } finally {
      await sessionManager.closeAll();
    }
  });

  test('rejects __proto__ schema fields with a caller-facing validation detail', async () => {
    const { group, sessionManager } = buildGroup();
    try {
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
    } finally {
      await sessionManager.closeAll();
    }
  });
});

describe('createLintWriteRoutes lint-fix refusal responses', () => {
  test('returns authority metadata and allowed resolutions for a conflict', async () => {
    const { contentDir, group, sessionManager } = buildGroup({
      requireNonEmptyDocName: (docName) => docName ?? null,
      resolveDocFilePath: () => 'note.md',
      conflicts: {
        findByDocName: () => ({
          kind: 'reconcile',
          file: 'note.md',
          detectedAt: '2026-09-14T00:00:00.000Z',
          reason: 'disk-markers',
          stages: { base: 'base', ours: 'ours', theirs: 'theirs' },
        }),
      },
    });
    const getSession = vi
      .spyOn(sessionManager, 'getSession')
      .mockRejectedValue(new DocInConflictError({ file: 'note.md' }));
    try {
      writeFileSync(join(contentDir, 'note.md'), '# Heading\n');
      const response = await dispatch(group, '/api/lint/fix', { docName: 'note' });
      expect(response.status).toBe(409);
      expect(JSON.parse(response.body)).toMatchObject({
        file: 'note.md',
        conflict: { kind: 'reconcile', reason: 'disk-markers' },
        resolutionOptions: ['mine', 'content', 'delete'],
      });
    } finally {
      getSession.mockRestore();
      await sessionManager.closeAll();
    }
  });

  test('returns the retryable problem when the session limit is full', async () => {
    const hocuspocus = new Hocuspocus({ quiet: true });
    const sessionManager = new AgentSessionManager(hocuspocus, {
      maxSessions: 1,
      minEvictableIdleMs: Number.POSITIVE_INFINITY,
    });
    try {
      await sessionManager.getSession('occupied', 'agent-occupant');
      const { contentDir, group } = buildGroup({
        sessionManager,
        requireNonEmptyDocName: (docName) => docName ?? null,
        resolveDocFilePath: () => 'note.md',
      });
      writeFileSync(join(contentDir, 'note.md'), '# Heading  \n');
      const response = await dispatch(group, '/api/lint/fix', { docName: 'note' });
      expect(response.status).toBe(503);
      expect(response.headers['content-type']).toContain('application/problem+json');
      expect(response.headers['retry-after']).toBe('10');
      expect(JSON.parse(response.body)).toMatchObject({
        status: 503,
        type: 'urn:ok:error:too-many-agent-sessions',
        committed: false,
        retryAfterSeconds: 10,
      });
      expect(readFileSync(join(contentDir, 'note.md'), 'utf-8')).toBe('# Heading  \n');
    } finally {
      await sessionManager.closeAll();
    }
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
