import { mkdtempSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BootedServer } from './boot.ts';
import { bootCompositionRig } from './composition-rig.test-helper.ts';

let tmpRoot: string;
let pagesDir: string;
let server: BootedServer;

interface GraphNode {
  kind: string;
  docName?: string;
  label?: string;
  cluster: string | null;
  category: string | null;
  tags: string[] | null;
}

async function graph(): Promise<Map<string, GraphNode>> {
  const res = await fetch(`http://127.0.0.1:${server.port}/api/link-graph`);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { nodes: GraphNode[] };
  return new Map(
    body.nodes
      .filter((node) => node.kind === 'doc' && node.docName !== undefined)
      .map((node) => [node.docName as string, node]),
  );
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((settle) => setTimeout(settle, 100));
  }
}

beforeAll(async () => {
  tmpRoot = await mkdtemp(resolve(tmpdir(), 'gq-linkgraph-index-'));
  pagesDir = mkdtempSync(resolve(tmpRoot, 'pages-'));
  writeFileSync(
    resolve(pagesDir, 'hub.md'),
    '---\ntitle: The Hub\ncluster: core\ncategory: guide\ntags: [one, two]\n---\n\n# Ignored heading\n\n[[listed]] [[plain]] [[heading-only]]\n',
  );
  writeFileSync(
    resolve(pagesDir, 'listed.md'),
    '---\ncategory: "reference"\ntags:\n  - alpha\n  - beta\n---\n\n# Listed\n\n[[hub]]\n',
  );
  writeFileSync(resolve(pagesDir, 'plain.md'), 'No heading here, links [[hub]].\n');
  writeFileSync(
    resolve(pagesDir, 'heading-only.md'),
    '---\ntags: single\n---\n\n# Heading Only\n\nBody.\n',
  );
  server = await bootCompositionRig(pagesDir);
  await server.ready;
}, 60_000);

afterAll(async () => {
  await Promise.allSettled([server?.destroy()]);
  await rm(tmpRoot, { recursive: true, force: true });
});

describe('link graph enrichment from the file index', () => {
  test('titles, cluster, category and tags are those the page file says', async () => {
    const nodes = await until(graph, (found) => found.size >= 4);
    expect(nodes.get('hub')).toMatchObject({
      label: 'The Hub',
      cluster: 'core',
      category: 'guide',
      tags: ['one', 'two'],
    });
    expect(nodes.get('listed')).toMatchObject({
      label: 'Listed',
      cluster: null,
      category: 'reference',
      tags: ['alpha', 'beta'],
    });
    expect(nodes.get('plain')).toMatchObject({
      label: 'plain',
      cluster: null,
      category: null,
      tags: null,
    });
    expect(nodes.get('heading-only')).toMatchObject({
      label: 'Heading Only',
      tags: ['single'],
    });
  });

  test('a page changed on disk shows its new title and metadata once the folder is re-read', async () => {
    writeFileSync(
      resolve(pagesDir, 'listed.md'),
      '---\ntitle: Renamed\ncluster: edge\n---\n\n# Listed\n\n[[hub]]\n',
    );
    const reread = await fetch(`http://127.0.0.1:${server.port}/api/documents/reread`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(reread.status).toBe(200);
    const nodes = await until(graph, (found) => found.get('listed')?.label === 'Renamed');
    expect(nodes.get('listed')).toMatchObject({
      label: 'Renamed',
      cluster: 'edge',
      category: null,
      tags: null,
    });
  });

  test('backlinks carry the indexed title of the linking page', async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/backlinks?docName=hub`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('Renamed');
    expect(text).toContain('plain');
  });
});
