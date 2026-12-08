import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ProblemDetailsSchema, ValidationAuditResponseSchema } from '@gitquire/core';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  AUDIT_EMPTY_SCOPE_WARNING,
  auditScopeNotFoundTitle,
} from '../../../server/src/lint/audit-scope.ts';
import * as singleFlight from '../../../server/src/single-flight.ts';
import {
  awaitBacklinkIndexed,
  createTestServer,
  HARNESS_BOOT_TIMEOUT_MS,
  type TestServer,
} from './test-harness.ts';

let server: TestServer;
let outsideDir: string;
let auditGate: Promise<void> | undefined;
const observedFlights: boolean[] = [];
let executedFlights = 0;
const createSingleFlight = singleFlight.createSingleFlight;
const flightObserver = vi.spyOn(singleFlight, 'createSingleFlight').mockImplementation(<T>() => {
  const flight = createSingleFlight<T>();
  const run = flight.run;
  flight.run = (key, fn) => {
    const gate = auditGate;
    const result = run(key, () => {
      if (gate !== undefined) executedFlights++;
      return gate === undefined ? fn() : gate.then(fn);
    });
    if (gate !== undefined) observedFlights.push(result.coalesced);
    return result;
  };
  return flight;
});

beforeAll(async () => {
  const contentDir = realpathSync(mkdtempSync(join(tmpdir(), 'ok-audit-scope-http-')));
  const seeds = {
    '.gitquire/config.yml':
      'contentRules:\n  frontmatter:\n    enabled: true\n    schemas:\n      - file: ".gitquire/schemas/owner.schema.json"\n  okf:\n    enabled: true\n',
    '.gitquire/schemas/owner.schema.json': '{"type":"object","required":["owner"]}\n',
    '.gitignore': 'ignored/\nparity/ignored.txt\n',
    'guides/solo.md': '# Solo\n\nA\ttab.\n\nSee [[scope-solo-ghost]].\n',
    'guides/second.mdx': '# Second\n\nA\ttab.\n\nSee [[scope-second-ghost]].\n',
    'guides/dual.md': '# MD\n\nA\ttab.\n\nSee [[scope-md-ghost]].\n',
    'guides/dual.mdx': '# MDX\n\nA\ttab.\n\nSee [[scope-mdx-ghost]].\n',
    'folder.md/child.md': '# Child\n\nA\ttab.\n\nSee [[scope-child-ghost]].\n',
    'folder.md.mdx': '# Sibling\n\n\tA sibling.\n',
    'choice/child.md': '# Child\n\n\tA child.\n',
    'choice.mdx': '# Sibling\n\n\tA sibling.\n',
    plain: '# Plain\n\n\tA plain file.\n',
    'plain.mdx': '# Sibling\n\n\tA sibling.\n',
    'ignored/document.md': '# Ignored\n\n\tA tab.\n',
    '.hidden.md': '# Hidden\n\n\tA tab.\n',
    'live/dual.md': '# MD\n\nDisk\ttab.\n',
    'live/dual.mdx': '# MDX\n\nCanonical\tdisk tab.\n',
    'clean.md': '---\ntype: article\nowner: me\n---\n\n# Clean\n\nA clean paragraph.\n',
  };
  for (const [path, body] of Object.entries(seeds)) {
    mkdirSync(dirname(join(contentDir, path)), { recursive: true });
    writeFileSync(join(contentDir, path), body);
  }
  mkdirSync(join(contentDir, 'empty'));
  outsideDir = realpathSync(mkdtempSync(join(tmpdir(), 'ok-audit-scope-outside-')));
  writeFileSync(join(outsideDir, 'secret.txt'), 'Private fixture.\n');
  symlinkSync(outsideDir, join(contentDir, 'escape'));
  symlinkSync(join(contentDir, 'loop'), join(contentDir, 'loop'));
  const parityBody = [
    '# Parity',
    '',
    '[[target]] [[parity-ghost]]',
    '[doc](./target.md) [missing doc](./missing.md)',
    '[file](./exists.txt) [missing file](./missing.txt)',
    '[ignored file](./ignored.txt) [ignored directory](../ignored/)',
    '[outside](./outside.txt) [folder](./folder/) [anchor](#parity)',
    '[escape](../../outside.txt)',
    '',
  ].join('\n');
  const paritySeeds = {
    'parity/plain.md': parityBody,
    'parity/dual.md': parityBody,
    'parity/dual.mdx': '# Canonical sibling\n',
    'parity/target.md': '# Target\n',
    'parity/exists.txt': 'Existing file.\n',
    'parity/ignored.txt': 'Ignored file.\n',
    'parity/folder/child.md': '# Child\n',
  };
  for (const [path, body] of Object.entries(paritySeeds)) {
    mkdirSync(dirname(join(contentDir, path)), { recursive: true });
    writeFileSync(join(contentDir, path), body);
  }
  symlinkSync(join(outsideDir, 'secret.txt'), join(contentDir, 'parity/outside.txt'));
  symlinkSync(join(contentDir, 'missing'), join(contentDir, 'dangling'));
  server = await createTestServer({ contentDir, debounce: 60_000, maxDebounce: 60_000 });
  await awaitBacklinkIndexed(server, 'scope-solo-ghost', 'guides/solo', 5_000);
  await awaitBacklinkIndexed(server, 'scope-second-ghost', 'guides/second', 5_000);
  await awaitBacklinkIndexed(server, 'scope-child-ghost', 'folder.md/child', 5_000);
}, HARNESS_BOOT_TIMEOUT_MS);

afterAll(async () => {
  await server?.cleanup();
  flightObserver.mockRestore();
  if (outsideDir) rmSync(outsideDir, { recursive: true, force: true });
});

async function httpAudit(path: string) {
  const response = await fetch(`${server.baseUrl}/api/audit?path=${encodeURIComponent(path)}`);
  expect(response.status).toBe(200);
  return ValidationAuditResponseSchema.parse(await response.json());
}

function hasMissingOwner(body: Awaited<ReturnType<typeof httpAudit>>, file?: string): boolean {
  return body.files
    .filter((entry) => file === undefined || entry.file === file)
    .flatMap((entry) => entry.diagnostics)
    .some((diagnostic) => diagnostic.source === 'frontmatter' && diagnostic.code === 'required');
}

describe('scope parity through HTTP', () => {
  test('concurrent physical and extensionless paths share one real audit flight', async () => {
    let release: () => void = () => {};
    ({ promise: auditGate, resolve: release } = Promise.withResolvers<void>());
    observedFlights.length = 0;
    executedFlights = 0;
    const requests = [httpAudit('guides/second.mdx'), httpAudit('guides/second')];
    try {
      await expect.poll(() => observedFlights.length).toBe(2);
      expect(executedFlights).toBe(1);
      expect(observedFlights).toEqual([false, true]);
    } finally {
      auditGate = undefined;
      release();
      const [explicit, extensionless] = await Promise.all(requests);
      expect(explicit).toEqual(extensionless);
      expect(explicit.files.map((file) => file.file)).toEqual(['guides/second.mdx']);
    }
  });

  test.each([
    ['guides/solo', 'guides/solo.md'],
    ['guides/second', 'guides/second.mdx'],
    ['guides/dual', 'guides/dual.mdx'],
  ])('resolves %s to %s across all selected validators', async (extensionless, explicit) => {
    const [short, full] = await Promise.all([httpAudit(extensionless), httpAudit(explicit)]);
    expect(short).toEqual(full);
    expect(full.fileCount).toBe(1);
    if (explicit === 'guides/dual.mdx')
      expect(
        full.files[0]?.diagnostics.filter((d) => d.source === 'links').map((d) => d.linkTarget),
      ).toContain('scope-mdx-ghost');
    expect(full.files.map((file) => file.file)).toEqual([explicit]);
    expect(full.ran).toEqual(['frontmatter', 'okf', 'links']);
    expect(hasMissingOwner(full)).toBe(true);
    expect(full.files[0]?.diagnostics.some((diagnostic) => diagnostic.source === 'links')).toBe(
      true,
    );
    if (explicit === 'guides/dual.mdx') {
      const md = await httpAudit('guides/dual.md');
      expect(md.files.map((file) => file.file)).toEqual(['guides/dual.md']);
      expect(
        md.files[0]?.diagnostics.filter((d) => d.source === 'links').map((d) => d.linkTarget),
      ).toEqual(['scope-md-ghost']);
    }
  });

  test.each(['folder.md', 'choice', 'plain'])(
    'keeps the existing scope %s ahead of suffix candidates',
    async (path) => {
      const result = await httpAudit(path);
      expect(result.fileCount).toBe(1);
      expect(result.files.map((file) => file.file)).toEqual([
        path === 'plain' ? path : `${path}/child.md`,
      ]);
      if (path === 'folder.md') {
        expect(
          result.files[0]?.diagnostics.some((diagnostic) => diagnostic.source === 'links'),
        ).toBe(true);
      }
    },
  );

  test.each(['missing', 'guides/second.md', 'dangling', 'plain/child'])(
    'returns a teaching not-found problem for %s',
    async (path) => {
      const response = await fetch(`${server.baseUrl}/api/audit?path=${encodeURIComponent(path)}`);
      expect(response.status).toBe(404);
      expect(ProblemDetailsSchema.parse(await response.json())).toMatchObject({
        type: 'urn:ok:error:not-found',
        status: 404,
        title: auditScopeNotFoundTitle(path),
      });
    },
  );

  test.each(['empty', 'ignored'])('reports informational zero coverage for %s', async (path) => {
    const body = await httpAudit(path);
    expect(body).toMatchObject({
      files: [],
      fileCount: 0,
      errorCount: 0,
      warningCount: 0,
      warnings: [AUDIT_EMPTY_SCOPE_WARNING],
    });
  });

  test('preserves hidden, escape, invalid-path admission and the app doc fallback', async () => {
    for (const [path, warning] of [
      ['.hidden', 'hidden path segment'],
      ['.missing', 'hidden path segment'],
      ['.missing/leaf', 'hidden path segment'],
      ['escape', 'symlink-escape'],
      ['escape/secret.txt', 'symlink-escape'],
      ['escape/missing.txt', 'symlink-escape'],
      ['escape/missing/descendant.txt', 'symlink-escape'],
    ]) {
      const body = await httpAudit(path);
      expect(body.fileCount).toBe(0);
      expect(body.files).toEqual([]);
      expect(body.errorCount).toBe(0);
      expect(body.warningCount).toBe(0);
      expect(body.ran).toEqual(['links', 'okf']);
      expect(body.warnings).toEqual([expect.stringContaining(warning)]);
    }
    const response = await fetch(`${server.baseUrl}/api/audit?path=..%2Foutside`);
    expect(response.status).toBe(400);
    const fallback = await fetch(`${server.baseUrl}/api/audit?doc=missing-app-document`);
    expect(fallback.status).toBe(200);
    expect(
      ValidationAuditResponseSchema.parse(await fallback.json()).warnings.length,
    ).toBeGreaterThan(0);
  });

  test.each(['overlong segment', 'symlink loop'])(
    'returns a teaching not-found problem for a %s',
    async (kind) => {
      const path = kind === 'overlong segment' ? 'x'.repeat(300) : 'loop';
      const response = await fetch(`${server.baseUrl}/api/audit?path=${encodeURIComponent(path)}`);
      expect(response.status).toBe(404);
      expect(ProblemDetailsSchema.parse(await response.json())).toMatchObject({
        type: 'urn:ok:error:not-found',
        status: 404,
        title: auditScopeNotFoundTitle(path),
      });
    },
  );

  test('checks an explicitly requested ignored file', async () => {
    const body = await httpAudit('ignored/document.md');
    expect(body.fileCount).toBe(1);
    expect(hasMissingOwner(body)).toBe(true);
    expect(body.warnings).toEqual([]);
  });

  test('physical sibling and indexed sources agree on link target admission', async () => {
    await awaitBacklinkIndexed(server, 'parity-ghost', 'parity/plain', 5_000);
    const indexed = await httpAudit('parity/plain.md');
    const physical = await httpAudit('parity/dual.md');
    const links = (body: typeof indexed) =>
      body.files.flatMap((file) =>
        file.diagnostics.filter((diagnostic) => diagnostic.source === 'links'),
      );
    expect(links(physical)).toEqual(links(indexed));
    const findings = JSON.stringify(links(physical));
    for (const target of ['parity-ghost', 'missing', 'ignored.txt', 'ignored/', 'outside.txt']) {
      expect(findings).toContain(target);
    }
    expect(findings).not.toContain('exists.txt');
    expect(findings).not.toContain('target.md');
    expect(findings).not.toContain('folder/');
  });

  test('audit keeps canonical live text separate from the alternate disk sibling', async () => {
    const connection = await server.instance.hocuspocus.openDirectConnection('live/dual');
    const live = '---\nowner: me\n---\n\n# Live\n\nClean unsaved text.\n';
    const mdPath = join(server.contentDir, 'live/dual.md');
    const mdxPath = join(server.contentDir, 'live/dual.mdx');
    const mdBefore = readFileSync(mdPath, 'utf8');
    const mdxBefore = readFileSync(mdxPath, 'utf8');
    try {
      await connection.transact((doc) => {
        const source = doc.getText('source');
        source.delete(0, source.length);
        source.insert(0, live);
      });
      const canonical = await httpAudit('live/dual.mdx');
      const alternate = await httpAudit('live/dual.md');
      expect(canonical.fileCount).toBe(1);
      expect(hasMissingOwner(canonical)).toBe(false);
      expect(alternate.fileCount).toBe(1);
      expect(hasMissingOwner(alternate, 'live/dual.md')).toBe(true);
      expect(readFileSync(mdPath, 'utf8')).toBe(mdBefore);
      expect(readFileSync(mdxPath, 'utf8')).toBe(mdxBefore);
    } finally {
      await connection.disconnect();
    }
  });

  test('keeps clean nonempty scopes distinct from zero coverage', async () => {
    const body = await httpAudit('clean.md');
    expect(body).toMatchObject({
      files: [],
      fileCount: 1,
      errorCount: 0,
      warningCount: 0,
    });
    expect(body.warnings).not.toContain(AUDIT_EMPTY_SCOPE_WARNING);
  });
});
