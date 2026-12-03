import { spawnSync } from 'node:child_process';
import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { filesystemIdentity } from '@gitquire/core/server';
import { describe, expect, test, vi } from 'vitest';
import type { FileIndexEntry } from '../../file-watcher.ts';
import { createSearchService, pdfPageOfMatch } from '../../services/search.ts';
import { samplePdf } from './pdf-sample.test-helper.ts';

const hasPoppler = spawnSync('pdftotext', ['-v']).status === 0;

function entry(path: string, kind: FileIndexEntry['kind']): FileIndexEntry {
  const stat = statSync(path);
  return {
    size: stat.size,
    modified: stat.mtime.toISOString(),
    canonicalPath: path,
    inode: filesystemIdentity(statSync(path, { bigint: true })),
    aliases: [],
    kind,
  };
}

describe('the page of a match', () => {
  test('counts the pages before the first match', () => {
    expect(pdfPageOfMatch('alpha\fbeta zebra\fgamma', 'zebra')).toBe(2);
    expect(pdfPageOfMatch('Zebra first', 'zebra')).toBe(1);
    expect(pdfPageOfMatch('a\fb\fc', 'nothing')).toBeUndefined();
  });
});

describe.skipIf(!hasPoppler)('PDF text in search', () => {
  test('finds a word that only occurs inside a PDF, with its page and a snippet', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gq-pdf-search-'));
    writeFileSync(join(dir, 'notes.md'), '# Notes\n\nNothing here.\n');
    writeFileSync(join(dir, 'r.pdf'), samplePdf(['Hello page one', 'Second page zebra crossing']));
    writeFileSync(join(dir, 'b.pdf'), Buffer.from('%PDF-1.4\nbroken'));
    const index = new Map<string, FileIndexEntry>([
      ['notes', entry(join(dir, 'notes.md'), 'markdown')],
      ['r.pdf', entry(join(dir, 'r.pdf'), 'file')],
      ['b.pdf', entry(join(dir, 'b.pdf'), 'file')],
    ]);
    let generation = 1;
    const search = createSearchService({
      contentDir: dir,
      projectDir: dir,
      getAllFilesIndex: () => index,
      getFileIndexGeneration: () => generation,
      getSearchMaxEntries: () => 1000,
      parseFrontmatterDoc: (raw) => ({ frontmatter: {}, body: raw }),
    });
    const ask = () =>
      search.buildSearchResponse({
        query: 'zebra',
        intent: 'full_text',
        ranking: undefined,
        scopes: undefined,
        limit: undefined,
        semanticParam: false,
        source: 'api',
      });

    await vi.waitFor(
      async () => {
        const response = await ask();
        const hit = response.results.find((row) => row.path === 'r.pdf');
        expect(hit).toMatchObject({ kind: 'file', page: 2 });
        expect(hit?.snippet).toContain('zebra crossing');
      },
      { timeout: 10_000, interval: 100 },
    );
    expect((await ask()).results.map((row) => row.path)).not.toContain('b.pdf');

    generation += 1;
    const names = await search.buildSearchResponse({
      query: 'r.pdf',
      intent: 'omnibar',
      ranking: undefined,
      scopes: undefined,
      limit: undefined,
      semanticParam: false,
      source: 'api',
    });
    expect(names.results.map((row) => row.path)).toContain('r.pdf');
  });
});
