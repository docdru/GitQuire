import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ValidationAuditResponseSchema } from '@gitquire/core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { type AuditBarrier, pauseAuditAtDocument } from './audit-barrier.test-helper.ts';
import { HARNESS_BOOT_TIMEOUT_MS } from './harness-boot-timeout';
import { createTestServer, type TestServer } from './test-harness.ts';

let server: TestServer;

const STATUS_SCHEMA = { type: 'object', properties: { status: { enum: ['ok'] } } };

const SEED_CONFIG = [
  'contentRules:',
  '  frontmatter:',
  '    enabled: true',
  '    schemas:',
  '      - file: ".gitquire/schemas/status.schema.json"',
  '',
].join('\n');

beforeAll(async () => {
  server = await createTestServer({ seedProjectConfigYml: SEED_CONFIG });
  mkdirSync(join(server.contentDir, '.gitquire', 'schemas'), { recursive: true });
  writeFileSync(
    join(server.contentDir, '.gitquire', 'schemas', 'status.schema.json'),
    JSON.stringify(STATUS_SCHEMA),
    'utf-8',
  );
}, HARNESS_BOOT_TIMEOUT_MS);

afterAll(async () => {
  await server.cleanup();
});

const SCOPE = 'audit-branch';

const DOC_COUNT = 60;
const LINE_COUNT = 800;

const TEST_TIMEOUT_MS = 120_000;

function api(pathAndQuery: string): string {
  return `http://127.0.0.1:${server.port}${pathAndQuery}`;
}

function writeCorpus(folder: string, status: 'bad' | 'ok'): void {
  const lines = ['---', `status: ${status}`, '---', '', '# Title', ''];
  for (let i = 0; i < LINE_COUNT; i += 1) {
    lines.push(`Paragraph ${i} with some filler text.`, '');
  }
  const text = lines.join('\n');
  mkdirSync(folder, { recursive: true });
  for (let i = 0; i < DOC_COUNT; i += 1) {
    writeFileSync(join(folder, `doc-${i}.md`), text, 'utf-8');
  }
}

async function auditScope(): Promise<Response> {
  return fetch(api(`/api/audit?path=${SCOPE}`));
}

function parseAudit(body: unknown): { invalid: number; fileCount: number } {
  const parsed = ValidationAuditResponseSchema.parse(body);
  return {
    invalid: parsed.files.flatMap((f) => f.diagnostics).filter((d) => d.code === 'enum').length,
    fileCount: parsed.fileCount,
  };
}

describe('GET /api/audit across a branch switch', () => {
  test(
    'an audit issued after a branch switch is never served the pre-switch plane',
    async () => {
      const folder = join(server.contentDir, SCOPE);
      writeCorpus(folder, 'bad');
      let auditBarrier: AuditBarrier | undefined;
      try {
        const before = await fetch(api(`/api/audit?path=${SCOPE}%2Fdoc-0.md`));
        expect(before.status).toBe(200);
        expect(parseAudit(await before.json()).invalid).toBeGreaterThan(0);

        auditBarrier = pauseAuditAtDocument(`${SCOPE}/doc-1.md`);
        const first = auditScope();
        await auditBarrier.waitUntilStarted();

        expect((await fetch(api('/api/lint/config'))).status).toBe(200);

        const { durabilityState } = server.instance;
        expect(durabilityState.getActiveBranch()).not.toBe('audit-branch-target');
        durabilityState.switchReconciledBaseScope('audit-branch-target');

        auditBarrier.release();

        writeCorpus(folder, 'ok');

        const after = await auditScope();
        expect(after.status).toBe(200);
        const afterPlane = parseAudit(await after.json());
        expect(afterPlane.fileCount).toBe(DOC_COUNT);
        expect(afterPlane.invalid).toBe(0);

        const firstRes = await first;
        expect(firstRes.status).toBe(409);
        const problem = (await firstRes.json()) as { type?: string };
        expect(problem.type).toBe('urn:ok:error:audit-superseded');
      } finally {
        auditBarrier?.dispose();
        rmSync(folder, { recursive: true, force: true });
      }
    },
    TEST_TIMEOUT_MS,
  );
});
