import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createApiExtension } from './api-extension.test-helper.ts';
import type { BootedServer } from './boot.ts';
import {
  bootCompositionRig,
  makeCaptureRes,
  makeSyntheticReq,
} from './composition-rig.test-helper.ts';

let root: string;
let server: BootedServer;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'ok-lint-config-preservation-'));
  const contentDir = join(root, 'composition');
  mkdirSync(contentDir);
  server = await bootCompositionRig(contentDir);
  await server.ready;
}, 60_000);

afterAll(async () => {
  await server?.destroy();
  await rm(root, { recursive: true, force: true });
});

function createRig(
  overrides: { getLinterBaseConfig?: () => never; signalChannel?: (channel: string) => void } = {},
) {
  const contentDir = mkdtempSync(join(root, 'content-'));
  const homeDirOverride = mkdtempSync(join(root, 'home-'));
  const extension = createApiExtension({
    contentDir,
    projectDir: contentDir,
    homeDirOverride,
    hocuspocus: server.serverInstance.hocuspocus,
    sessionManager: server.serverInstance.sessionManager,
    ...overrides,
  });
  return { contentDir, extension };
}

async function post(
  extension: ReturnType<typeof createApiExtension>,
  path: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const base = makeSyntheticReq({ method: 'POST', url: path });
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: 'POST',
    url: path,
    headers: { ...base.headers, 'content-type': 'application/json' },
    socket: base.socket,
  }) as IncomingMessage;
  const { res, captured } = makeCaptureRes();
  await extension.onRequest({ request: req, response: res });
  return {
    status: captured.status,
    body: JSON.parse(captured.body) as Record<string, unknown>,
  };
}

test('accepted config actions preserve their synchronous invalidation schedule', async () => {
  const signals: string[] = [];
  const { extension } = createRig({
    signalChannel: (channel) => signals.push(channel),
  });

  const file = '.gitquire/schemas/signals.schema.json';
  const created = await post(extension, '/api/lint/frontmatter-schema', { file });
  expect(created.status).toBe(200);
  expect(signals.splice(0)).toEqual(['files', 'lint-config']);

  const noop = await post(extension, '/api/lint/frontmatter-schema', { file });
  expect(noop.status).toBe(200);
  expect(signals.splice(0)).toEqual(['lint-config']);

  const written = await post(extension, '/api/lint/frontmatter-schema', {
    file,
    field: 'status',
    constraint: { type: 'string' },
  });
  expect(written.status).toBe(200);
  expect(signals.splice(0)).toEqual(['lint-config']);

  const deleted = await post(extension, '/api/lint/frontmatter-schema', {
    file,
    delete: true,
  });
  expect(deleted.status).toBe(200);
  expect(signals.splice(0)).toEqual(['files', 'lint-config']);

  const idempotentDelete = await post(extension, '/api/lint/frontmatter-schema', {
    file,
    delete: true,
  });
  expect(idempotentDelete.status).toBe(200);
  expect(signals).toEqual(['files', 'lint-config']);
});

test('refused and failed config writes leave accepted-write invalidation silent', async () => {
  const frontmatterSignals: string[] = [];
  const frontmatterRig = createRig({
    signalChannel: (channel) => frontmatterSignals.push(channel),
  });
  const refused = await post(frontmatterRig.extension, '/api/lint/frontmatter-schema', {
    file: '../escape.schema.json',
  });
  expect(refused.status).toBe(409);
  expect(refused.body.type).toBe('urn:ok:error:config-not-writable');
  expect(frontmatterSignals).toEqual([]);

  const frontmatterFailureSignals: string[] = [];
  const frontmatterFailureRig = createRig({
    signalChannel: (channel) => frontmatterFailureSignals.push(channel),
  });
  writeFileSync(join(frontmatterFailureRig.contentDir, '.gitquire'), 'not a directory');
  const frontmatterFailure = await post(
    frontmatterFailureRig.extension,
    '/api/lint/frontmatter-schema',
    { file: '.gitquire/schemas/failure.schema.json' },
  );
  expect(frontmatterFailure.status).toBe(500);
  expect(frontmatterFailure.body.title).toBe('Failed to write the frontmatter schema.');
  expect(frontmatterFailureSignals).toEqual([]);
});

test('saved config changes and invalidation survive an effective-config reread failure', async () => {
  const frontmatterSignals: string[] = [];
  const frontmatterRig = createRig({
    getLinterBaseConfig: () => {
      throw new Error('controlled reread failure');
    },
    signalChannel: (channel) => frontmatterSignals.push(channel),
  });
  const file = '.gitquire/schemas/saved.schema.json';
  const frontmatter = await post(frontmatterRig.extension, '/api/lint/frontmatter-schema', {
    file,
  });
  expect(frontmatter.status).toBe(500);
  expect(frontmatter.body.title).toBe(
    'The schema was saved, but the effective config could not be re-read.',
  );
  expect(existsSync(join(frontmatterRig.contentDir, file))).toBe(true);
  expect(frontmatterSignals).toEqual(['files', 'lint-config']);
});
