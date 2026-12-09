import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BootedServer } from '../boot.ts';
import { bootCompositionRig, rawRequest } from '../composition-rig.test-helper.ts';
import { __formatContributorsForTests } from '../contributor-tracker.ts';
import { getMetrics } from '../metrics.ts';

let root: string;
let server: BootedServer;

const guide = (heading: string, selfLink: string): string =>
  `# Guide\n\n## ${heading}\n\nSee [[#${selfLink}]].\n\n## FAQ\n\nAsk.\n`;
const plan = (page: string, slug: string): string =>
  `See [[${page}#${slug}]] and [how](${page}.md#${slug}).\n`;

const CASES = [
  'write',
  'edit',
  'batch',
  'self-fixed',
  'quiet',
  'many',
  'legacy',
  'race',
  'metrics',
] as const;

function seed(dir: string): void {
  for (const name of CASES) {
    writeFileSync(join(dir, `${name}-guide.md`), guide('Install', 'install'), 'utf-8');
    writeFileSync(join(dir, `${name}-plan.md`), plan(`${name}-guide`, 'install'), 'utf-8');
  }
  mkdirSync(join(dir, 'notes'), { recursive: true });
  for (let i = 0; i < 12; i++) {
    writeFileSync(
      join(dir, `notes/n${String(i).padStart(2, '0')}.md`),
      'See [[many-guide#install]].\n',
      'utf-8',
    );
  }
  writeFileSync(join(dir, 'gone-guide.md'), guide('Install', 'install'), 'utf-8');
  writeFileSync(
    join(dir, 'gone-plan.md'),
    'See [[gone-guide#faq]] and [faq](gone-guide.md#faq).\n',
    'utf-8',
  );
  writeFileSync(join(dir, 'gone-other.md'), 'Also [[gone-guide#faq]].\n', 'utf-8');
  writeFileSync(join(dir, 'fresh-guide.md'), guide('Install', 'install'), 'utf-8');
  writeFileSync(join(dir, 'fresh-plan.md'), 'Nothing yet.\n', 'utf-8');
}

async function request(path: string, body?: object): Promise<Record<string, unknown>> {
  const response = await rawRequest(server.port, path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  expect(response.status, response.body).toBe(200);
  return JSON.parse(response.body) as Record<string, unknown>;
}

async function waitForBacklinks(docName: string, count: number): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const response = await rawRequest(
      server.port,
      `/api/backlinks?docName=${encodeURIComponent(docName)}`,
      { method: 'GET' },
    );
    if (response.status === 200) {
      const body = JSON.parse(response.body) as { backlinks: unknown[] };
      if (body.backlinks.length >= count) return;
    }
    if (Date.now() > deadline) throw new Error(`backlinks of ${docName} never reached ${count}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

interface Warning {
  kind: string;
  message: string;
  docNames?: string[];
}

function headingWarnings(warnings: unknown): Warning[] {
  return ((warnings as Warning[] | undefined) ?? []).filter((w) =>
    w.kind.startsWith('heading-links-'),
  );
}

const read = (name: string): string => readFileSync(join(root, `${name}.md`), 'utf-8');
const exists = (name: string): boolean => existsSync(join(root, `${name}.md`));

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'gq-agent-heading-renames-'));
  seed(root);
  server = await bootCompositionRig(root);
  await server.ready;
  await waitForBacklinks('gone-guide', 2);
  await waitForBacklinks('many-guide', 13);
}, 60_000);

afterAll(async () => {
  await server?.destroy();
  rmSync(root, { recursive: true, force: true });
});

describe('agent writes that rename a heading update the links to it', () => {
  test('write rewrites the other page and the page itself, and says which pages', async () => {
    const body = await request('/api/agent-write-md', {
      docName: 'write-guide',
      markdown: guide('Setup', 'install'),
      position: 'replace',
      agentId: 'heading-writer',
    });

    expect(read('write-plan')).toBe(plan('write-guide', 'setup'));
    expect(read('write-guide')).toBe(guide('Setup', 'setup'));
    expect(headingWarnings(body.warnings)).toEqual([
      {
        kind: 'heading-links-updated',
        docNames: ['write-plan'],
        message: 'Updated links to renamed headings in: write-plan.md',
      },
    ]);
  });

  test('a write that renames a heading counts once in the metrics and credits the linking page', async () => {
    const before = getMetrics();
    await request('/api/agent-write-md', {
      docName: 'metrics-guide',
      markdown: guide('Setup', 'install'),
      position: 'replace',
      agentId: 'heading-metrics',
    });

    expect(read('metrics-plan')).toBe(plan('metrics-guide', 'setup'));
    const after = getMetrics();
    expect(after.agentWriteCalls - before.agentWriteCalls).toBe(1);
    expect(after.summariesProvided - before.summariesProvided).toBe(0);
    const credited = __formatContributorsForTests()
      .split('\n')
      .filter((line) => line.includes('heading-metrics'));
    expect(credited.join('\n')).toContain('"metrics-plan"');
  });

  test('edit of a heading line rewrites the links', async () => {
    const body = await request('/api/agent-patch', {
      docName: 'edit-guide',
      find: '## Install',
      replace: '## Setup',
    });

    expect(read('edit-plan')).toBe(plan('edit-guide', 'setup'));
    expect(read('edit-guide')).toBe(guide('Setup', 'setup'));
    expect(headingWarnings(body.warnings).map((w) => w.message)).toEqual([
      'Updated links to renamed headings in: edit-plan.md',
    ]);
  });

  test('a batch entry that renames a heading rewrites the links', async () => {
    const body = await request('/api/agent-write-batch', {
      docs: [{ docName: 'batch-guide', markdown: guide('Setup', 'install'), position: 'replace' }],
    });

    expect(read('batch-plan')).toBe(plan('batch-guide', 'setup'));
    expect(read('batch-guide')).toBe(guide('Setup', 'setup'));
    const [entry] = body.results as Array<{ warnings?: Warning[] }>;
    expect(headingWarnings(entry?.warnings).map((w) => w.message)).toEqual([
      'Updated links to renamed headings in: batch-plan.md',
    ]);
  });

  test('a call that renames and fixes the links itself ends the same and changes nothing more', async () => {
    const body = await request('/api/agent-write-batch', {
      docs: [
        {
          docName: 'self-fixed-plan',
          markdown: plan('self-fixed-guide', 'setup'),
          position: 'replace',
        },
        { docName: 'self-fixed-guide', markdown: guide('Setup', 'setup'), position: 'replace' },
      ],
    });

    expect(read('self-fixed-plan')).toBe(plan('self-fixed-guide', 'setup'));
    expect(read('self-fixed-guide')).toBe(guide('Setup', 'setup'));
    const results = body.results as Array<{ warnings?: Warning[] }>;
    expect(results.flatMap((entry) => headingWarnings(entry.warnings))).toEqual([]);
  });

  test('a write that removes a heading says how many links now point nowhere', async () => {
    const body = await request('/api/agent-write-md', {
      docName: 'gone-guide',
      markdown: '# Guide\n\n## Install\n\nSee [[#install]].\n',
      position: 'replace',
    });

    expect(headingWarnings(body.warnings)).toEqual([
      {
        kind: 'heading-links-missing',
        headings: [{ slug: 'faq', links: 3, pages: 2 }],
        message: '3 links in 2 pages point to #faq, which no longer exists',
      },
    ]);
    expect(read('gone-plan')).toBe('See [[gone-guide#faq]] and [faq](gone-guide.md#faq).\n');
  });

  test('a link saved to disk but not indexed yet still counts when the heading goes', async () => {
    writeFileSync(join(root, 'fresh-plan.md'), 'See [[fresh-guide#faq]].\n', 'utf-8');
    const body = await request('/api/agent-write-md', {
      docName: 'fresh-guide',
      markdown: '# Guide\n\n## Install\n\nSee [[#install]].\n',
      position: 'replace',
    });

    expect(headingWarnings(body.warnings).map((w) => w.message)).toEqual([
      '1 link in 1 page points to #faq, which no longer exists',
    ]);
  });

  test('a write that leaves the headings alone adds no heading lines', async () => {
    const body = await request('/api/agent-write-md', {
      docName: 'quiet-guide',
      markdown: 'More text.\n',
      position: 'append',
    });

    expect(headingWarnings(body.warnings)).toEqual([]);
    expect(read('quiet-plan')).toBe(plan('quiet-guide', 'install'));
  });

  test('the list of updated pages stops at ten', async () => {
    const body = await request('/api/agent-patch', {
      docName: 'many-guide',
      find: '## Install',
      replace: '## Setup',
    });

    expect(read('notes/n11')).toBe('See [[many-guide#setup]].\n');
    expect(headingWarnings(body.warnings).map((w) => w.message)).toEqual([
      'Updated links to renamed headings in: many-plan.md, notes/n00.md, notes/n01.md, notes/n02.md, notes/n03.md, notes/n04.md, notes/n05.md, notes/n06.md, notes/n07.md, notes/n08.md and 3 more',
    ]);
  });

  test('the legacy append route adds its result lines and keeps the links when no heading changes', async () => {
    const body = await request('/api/agent-write', {
      docName: 'legacy-guide',
      content: '## Install\n\nAgain.',
      agentId: 'legacy-writer',
    });

    expect(read('legacy-plan')).toBe(plan('legacy-guide', 'install'));
    expect(read('legacy-guide')).toBe(`${guide('Install', 'install')}\n## Install\n\nAgain.\n`);
    expect(headingWarnings(body.warnings)).toEqual([]);
  });

  test('a page rename and a heading rename at the same time both finish', async () => {
    const [patched, moved] = await Promise.all([
      request('/api/agent-patch', {
        docName: 'race-guide',
        find: '## Install',
        replace: '## Setup',
        agentId: 'race-writer',
      }),
      request('/api/rename-path', { kind: 'file', fromPath: 'race-plan', toPath: 'race-moved' }),
    ]);

    expect(moved).toBeDefined();
    expect(headingWarnings(patched.warnings)).toHaveLength(1);
    expect(exists('race-plan')).toBe(false);
    expect(read('race-moved')).toBe(plan('race-guide', 'setup'));
    expect(read('race-guide')).toBe(guide('Setup', 'setup'));
  });
});
