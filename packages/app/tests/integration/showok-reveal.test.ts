import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DocumentListSuccessSchema, PagesSuccessSchema, SearchSuccessSchema } from '@gitquire/core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createTestServer, type TestServer } from './test-harness';

const VISIBLE_TOKEN = 'zzcontroltoken';
const GQ_TOKEN = 'zzoktemplatetoken';
const SHARED_TOKEN = 'zzsharedranktoken';
let server: TestServer;

function documentsUrl(params: string): string {
  return `http://127.0.0.1:${server.port}/api/documents${params}`;
}

type ListedEntry = { kind: string; docName?: string; path?: string };

function entryPath(e: ListedEntry): string {
  return e.kind === 'folder' ? (e.path ?? '') : (e.docName ?? e.path ?? '');
}

function hasOkSegment(p: string): boolean {
  return p.split('/').includes('.gitquire');
}

beforeAll(async () => {
  const contentDir = realpathSync(mkdtempSync(join(tmpdir(), 'ok-showok-reveal-')));
  writeFileSync(
    join(contentDir, `${VISIBLE_TOKEN}.md`),
    `---\ntitle: ${SHARED_TOKEN}\n---\n\n${VISIBLE_TOKEN} body\n`,
  );
  mkdirSync(join(contentDir, '.gitquire', 'templates'), { recursive: true });
  writeFileSync(join(contentDir, '.gitquire', 'config.yml'), 'content:\n  dir: .\n');
  writeFileSync(
    join(contentDir, '.gitquire', 'templates', `${GQ_TOKEN}.md`),
    `---\ntitle: ${SHARED_TOKEN}\n---\n\n${GQ_TOKEN} body\n`,
  );
  mkdirSync(join(contentDir, '.gitquire', 'worktrees', 'checkout'), { recursive: true });
  writeFileSync(
    join(contentDir, '.gitquire', 'worktrees', 'checkout', 'README.md'),
    '# checkout\n',
  );
  server = await createTestServer({ contentDir, keepContentDir: false });
}, 60_000);

afterAll(async () => {
  await server.cleanup();
});

describe('showOk reveal on GET /api/documents', () => {
  test('showAll+showOk buffered listing reveals .gitquire rows minus worktrees/local', async () => {
    const res = await fetch(documentsUrl('?showAll=true&showOk=true'));
    expect(res.ok).toBe(true);
    const body = DocumentListSuccessSchema.parse(await res.json());
    const paths = body.documents.map(entryPath);
    expect(paths).toContain('.gitquire');
    expect(paths).toContain('.gitquire/config.yml');
    expect(paths).toContain('.gitquire/templates');
    expect(paths).toContain(`.gitquire/templates/${GQ_TOKEN}`);
    expect(paths.some((p) => p.startsWith('.gitquire/worktrees'))).toBe(false);
    expect(paths.some((p) => p.startsWith('.gitquire/local'))).toBe(false);
  }, 30_000);

  test('showAll without showOk stays .ok-free (default listing unchanged)', async () => {
    const res = await fetch(documentsUrl('?showAll=true'));
    expect(res.ok).toBe(true);
    const body = DocumentListSuccessSchema.parse(await res.json());
    const paths = body.documents.map(entryPath);
    expect(paths.some(hasOkSegment)).toBe(false);
    expect(paths).toContain(VISIBLE_TOKEN);
  }, 30_000);

  test('the NDJSON streaming path honors showOk', async () => {
    const res = await fetch(documentsUrl('?showAll=true&showOk=true'), {
      headers: { Accept: 'application/x-ndjson' },
    });
    expect(res.ok).toBe(true);
    expect(res.headers.get('content-type')).toContain('application/x-ndjson');
    const rows = (await res.text())
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as ListedEntry & { type?: string });
    const entries = rows.filter((row) => row.type === undefined);
    const paths = entries.map(entryPath);
    expect(paths).toContain(`.gitquire/templates/${GQ_TOKEN}`);
    expect(paths.some((p) => p.startsWith('.gitquire/worktrees'))).toBe(false);
    expect(paths.some((p) => p.startsWith('.gitquire/local'))).toBe(false);
  }, 30_000);

  test('lazy .gitquire expansion composes showOk with dir + depth', async () => {
    const res = await fetch(
      documentsUrl(`?showAll=true&showOk=true&dir=${encodeURIComponent('.gitquire')}&depth=1`),
    );
    expect(res.ok).toBe(true);
    const body = DocumentListSuccessSchema.parse(await res.json());
    const paths = body.documents.map(entryPath);
    expect(paths).toContain('.gitquire/config.yml');
    expect(paths).toContain('.gitquire/templates');
    expect(paths.some((p) => p.startsWith('.gitquire/worktrees'))).toBe(false);
    expect(paths.some((p) => p.startsWith('.gitquire/local'))).toBe(false);
    const templates = body.documents.find(
      (d) => d.kind === 'folder' && d.path === '.gitquire/templates',
    );
    expect(templates?.kind === 'folder' && templates.hasChildren).toBe(true);
  }, 30_000);
});

describe('showOk is a tree-only reveal; template content docs are searchable and link-target-able', () => {
  test('with showOk in use, the watcher index keeps non-skill/template .gitquire content out', async () => {
    await (await fetch(documentsUrl('?showAll=true&showOk=true'))).json();
    const res = await fetch(documentsUrl(''));
    expect(res.ok).toBe(true);
    const body = DocumentListSuccessSchema.parse(await res.json());
    const paths = body.documents.map(entryPath);
    const nonCarveOutOkPaths = paths.filter(
      (p) =>
        hasOkSegment(p) &&
        p !== '.gitquire' &&
        !p.startsWith('.gitquire/skills/') &&
        p !== '.gitquire/templates' &&
        !p.startsWith('.gitquire/templates/'),
    );
    expect(nonCarveOutOkPaths).toEqual([]);
    expect(paths).toContain(VISIBLE_TOKEN);
  }, 30_000);

  test('a template body token is searchable but ranks below an ordinary doc (rank penalty)', async () => {
    await (await fetch(documentsUrl('?showAll=true&showOk=true'))).json();
    const controlRes = await fetch(
      `http://127.0.0.1:${server.port}/api/search?query=${VISIBLE_TOKEN}`,
    );
    expect(controlRes.ok).toBe(true);
    const control = SearchSuccessSchema.parse(await controlRes.json());
    expect(control.results.length).toBeGreaterThan(0);

    const okRes = await fetch(`http://127.0.0.1:${server.port}/api/search?query=${GQ_TOKEN}`);
    expect(okRes.ok).toBe(true);
    const okBody = SearchSuccessSchema.parse(await okRes.json());
    expect(okBody.results.some((r) => r.path === `.gitquire/templates/${GQ_TOKEN}`)).toBe(true);

    const sharedRes = await fetch(
      `http://127.0.0.1:${server.port}/api/search?query=${SHARED_TOKEN}&intent=omnibar`,
    );
    expect(sharedRes.ok).toBe(true);
    const shared = SearchSuccessSchema.parse(await sharedRes.json());
    const paths = shared.results.map((r) => r.path);
    const visibleRank = paths.indexOf(VISIBLE_TOKEN);
    const templateRank = paths.indexOf(`.gitquire/templates/${GQ_TOKEN}`);
    expect(visibleRank).toBeGreaterThanOrEqual(0);
    expect(templateRank).toBeGreaterThanOrEqual(0);
    expect(templateRank).toBeGreaterThan(visibleRank);
  }, 30_000);

  test('the `[[` link-target list (/api/pages) offers a template content doc', async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/pages`);
    expect(res.ok).toBe(true);
    const body = PagesSuccessSchema.parse(await res.json());
    const docNames = body.pages.map((p) => p.docName);
    expect(docNames).toContain(VISIBLE_TOKEN);
    expect(docNames).toContain(`.gitquire/templates/${GQ_TOKEN}`);
  }, 30_000);
});
