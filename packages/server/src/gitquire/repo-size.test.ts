import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { largestFiles, parseCountObjects, repositorySize } from './repo-size.ts';

describe('repository size', () => {
  test('adds loose and packed objects', () => {
    expect(parseCountObjects('count: 3\nsize: 10\nin-pack: 7\npacks: 1\nsize-pack: 90\n')).toBe(
      100 * 1024,
    );
  });

  test('lists the largest blobs first and skips trees and submodules', () => {
    const tree = [
      '100644 blob aaa      12\ta.md',
      '100644 blob bbb  900000\tnotes.assets/report one.pdf',
      '160000 commit ccc       -\tvendor',
      '100644 blob ddd     500\tb.png',
    ].join('\0');
    expect(largestFiles(tree, 2)).toEqual([
      { path: 'notes.assets/report one.pdf', bytes: 900000 },
      { path: 'b.png', bytes: 500 },
    ]);
  });

  test('reads a real repository', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gq-repo-size-'));
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: dir,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 't',
          GIT_AUTHOR_EMAIL: 't@example.org',
          GIT_COMMITTER_NAME: 't',
          GIT_COMMITTER_EMAIL: 't@example.org',
        },
      });
    git('init', '-q');
    writeFileSync(join(dir, 'small.md'), 'x');
    writeFileSync(join(dir, 'big.pdf'), Buffer.alloc(50_000, 7));
    git('add', '.');
    git('commit', '-qm', 'files');
    const size = await repositorySize(dir);
    expect(size.bytes).toBeGreaterThan(0);
    expect(size.largest[0]).toEqual({ path: 'big.pdf', bytes: 50_000 });
    expect(size.largest).toHaveLength(2);
  });

  test('an empty repository has no files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gq-repo-size-empty-'));
    execFileSync('git', ['init', '-q'], { cwd: dir });
    expect((await repositorySize(dir)).largest).toEqual([]);
  });
});
