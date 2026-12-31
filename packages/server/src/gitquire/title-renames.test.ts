import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { _resetDocExtensionsForTests } from '../doc-extensions.ts';
import { listenOnLoopback } from '../loopback-rig-test-helpers.ts';
import { createServer } from '../server-factory.ts';
import { setAdminResolver } from './settings-admin.ts';
import { titleRenamesIn } from './title-renames.ts';

describe('titleRenamesIn', () => {
  const titled = (entries: Record<string, string>) =>
    Object.entries(entries).map(([path, title]) => ({ path, title }));
  const renames = (entries: Record<string, string>, rule: 'natural' | 'slug' | 'off' = 'natural') =>
    titleRenamesIn(titled(entries), Object.keys(entries), rule);

  test('lists pages whose name differs from the title and keeps folder and extension', () => {
    expect(
      renames({
        'meeting-notes.md': 'Meeting Notes',
        'projects/plan-b.mdx': 'Plan B',
        'Fine.md': 'Fine',
        'README.md': 'Welcome',
      }),
    ).toEqual([
      { from: 'meeting-notes.md', to: 'Meeting Notes.md' },
      { from: 'projects/plan-b.mdx', to: 'projects/Plan B.mdx' },
    ]);
  });

  test('marks a name that another page has or is about to get', () => {
    expect(
      renames({
        'a.md': 'Plan',
        'b.md': 'Plan',
        'c.md': 'Roadmap',
        'x/d.md': 'Plan',
        'roadmap.md': 'Old',
      }),
    ).toEqual([
      { from: 'a.md', to: 'Plan.md' },
      { from: 'b.md', to: 'Plan.md', taken: 'a.md' },
      { from: 'c.md', to: 'Roadmap.md', taken: 'roadmap.md' },
      { from: 'roadmap.md', to: 'Old.md' },
      { from: 'x/d.md', to: 'x/Plan.md' },
    ]);
  });

  test('follows the style of the wiki', () => {
    expect(renames({ 'Plan B.md': 'Plan B' }, 'slug')).toEqual([
      { from: 'Plan B.md', to: 'plan-b.md' },
    ]);
    expect(renames({ 'plan-b.md': 'Plan B' }, 'off')).toEqual([]);
  });
});

let dir = '';
let wiki: ReturnType<typeof createServer> | undefined;
let http: HttpServer | undefined;

const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
const read = (path: string) => readFileSync(join(dir, path), 'utf8');

async function openWiki(pages: Record<string, string>): Promise<string> {
  dir = mkdtempSync(join(tmpdir(), 'gq-title-renames-'));
  for (const [path, content] of Object.entries(pages)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git('init', '-q');
  git('add', '-A');
  git('-c', 'user.name=Alice', '-c', 'user.email=alice@example.org', 'commit', '-qm', 'Start');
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
  return `http://127.0.0.1:${port}/api/title-renames`;
}

interface Rename {
  from: string;
  to: string;
  taken?: string;
}

async function preview(url: string): Promise<Rename[]> {
  const body = (await (await fetch(url)).json()) as { renames: Rename[] };
  return body.renames;
}

function apply(url: string, renames: readonly Rename[]): Promise<Response> {
  return fetch(`${url}/apply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ renames }),
  });
}

afterEach(async () => {
  setAdminResolver(undefined);
  await new Promise<void>((done) => (http ? http.close(() => done()) : done()));
  await wiki?.destroy();
  http = undefined;
  wiki = undefined;
  rmSync(dir, { recursive: true, force: true });
  _resetDocExtensionsForTests();
});

describe('renaming existing pages to match their titles', () => {
  test('renames the chosen pages at once and rewrites links between them', async () => {
    const url = await openWiki({
      'meeting-notes.md': '# Meeting Notes\n\nSee [[plan-b]] and [the plan](./plan-b.md).\n',
      'plan-b.md': '# Project Plan\n\nBack to [[meeting-notes]].\n',
      'left-alone.md': '# Left Alone\n\n[[plan-b|Our plan]]\n',
    });
    const all = await preview(url);
    expect(all.map(({ to }) => to)).toEqual([
      'Left Alone.md',
      'Meeting Notes.md',
      'Project Plan.md',
    ]);

    const res = await apply(
      url,
      all.filter(({ from }) => from !== 'left-alone.md'),
    );
    expect(await res.json()).toMatchObject({ skipped: [], linkedPages: 2 });
    expect(read('Meeting Notes.md')).toBe(
      '# Meeting Notes\n\nSee [[Project Plan]] and [the plan](./Project%20Plan.md).\n',
    );
    expect(read('Project Plan.md')).toBe('# Project Plan\n\nBack to [[meeting-notes]].\n');
    expect(read('left-alone.md')).toBe('# Left Alone\n\n[[Project Plan|Our plan]]\n');
    expect(existsSync(join(dir, 'plan-b.md'))).toBe(false);
    expect(git('status', '--porcelain', '--', '*.md')).toContain(
      'R  plan-b.md -> "Project Plan.md"',
    );
    expect((await preview(url)).map(({ from }) => from)).toEqual(['left-alone.md']);
  });

  test('skips a page that changed since the preview and names that are taken', async () => {
    const url = await openWiki({
      'a.md': '# Plan\n',
      'b.md': '# Plan\n',
      'c.md': '# Other\n',
    });
    writeFileSync(join(dir, 'c.md'), '# Newer\n');
    const res = await apply(url, [
      { from: 'a.md', to: 'Plan.md' },
      { from: 'b.md', to: 'Plan.md' },
      { from: 'c.md', to: 'Other.md' },
      { from: '../outside.md', to: 'Inside.md' },
    ]);
    expect(await res.json()).toMatchObject({
      renamed: [{ from: 'a.md', to: 'Plan.md' }],
      skipped: ['b.md', 'c.md', '../outside.md'],
    });
    expect(existsSync(join(dir, 'b.md'))).toBe(true);
  });

  test('refuses people who are not wiki admins', async () => {
    const url = await openWiki({ 'a-page.md': '# A Page\n' });
    setAdminResolver(() => false);
    expect((await fetch(url)).status).toBe(403);
    expect((await apply(url, [{ from: 'a-page.md', to: 'A Page.md' }])).status).toBe(403);
    expect(existsSync(join(dir, 'a-page.md'))).toBe(true);
  });

  test('proposes nothing for a heading further down and marks a heading that differs', async () => {
    const url = await openWiki({
      'Books/Some Book.md':
        '---\nTitle: Some Book\n---\n[[Another Page]]\n\nnotes\n\n# [[Quotes]]\n',
      'Daily/2026-12-30.md': '# Tasks\n',
      'meeting-notes.md': '---\ntitle: Shown\n---\n\n# Meeting Notes\n',
    });
    expect(await preview(url)).toEqual([
      { from: 'Daily/2026-12-30.md', to: 'Daily/Tasks.md', differs: true },
      { from: 'meeting-notes.md', to: 'Meeting Notes.md' },
    ]);
  });

  test('renames 1,000 pages that link to each other', { timeout: 120_000 }, async () => {
    const count = 1000;
    const pages: Record<string, string> = {};
    for (let i = 0; i < count; i++) {
      pages[`page-${i}.md`] =
        `# Chapter ${i}\n\nNext: [[page-${(i + 1) % count}]], [first](./page-0.md)\n`;
    }
    const url = await openWiki(pages);
    const all = await preview(url);
    expect(all).toHaveLength(count);
    const started = performance.now();
    const res = await apply(url, all);
    console.info(`renamed in ${Math.round(performance.now() - started)} ms`);
    expect(await res.json()).toMatchObject({ skipped: [], linkedPages: count });
    expect(read('Chapter 0.md')).toBe(
      '# Chapter 0\n\nNext: [[Chapter 1]], [first](./Chapter%200.md)\n',
    );
    expect(read(`Chapter ${count - 1}.md`)).toContain(
      'Next: [[Chapter 0]], [first](./Chapter%200.md)',
    );
    expect(git('ls-files', 'page-*')).toBe('');
    expect(await preview(url)).toEqual([]);
  });
});
