import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  ContentDirOutsideWikiError,
  getLocalDir,
  resolveContentDir,
  resolveLockDir,
} from './paths.ts';
import type { Config } from './schema.ts';

function makeConfig(dir: string): Config {
  return { content: { dir } } as unknown as Config;
}

describe('resolveContentDir', () => {
  let base: string;
  let wiki: string;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'gq-content-dir-'));
    wiki = join(base, 'wiki');
    mkdirSync(join(wiki, 'docs'), { recursive: true });
    mkdirSync(join(base, 'other'));
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  test('resolves folders inside the wiki, whether or not they exist yet', () => {
    expect(resolveContentDir(makeConfig('.'), wiki)).toBe(wiki);
    expect(resolveContentDir(makeConfig('docs'), wiki)).toBe(join(wiki, 'docs'));
    expect(resolveContentDir(makeConfig('./new/pages'), wiki)).toBe(join(wiki, 'new', 'pages'));
  });

  test('refuses folders outside the wiki', () => {
    for (const dir of ['..', '../other', join(base, 'other'), 'docs/../../other']) {
      expect(() => resolveContentDir(makeConfig(dir), wiki)).toThrow(ContentDirOutsideWikiError);
    }
  });

  test('refuses a link that leads outside the wiki', () => {
    symlinkSync(join(base, 'other'), join(wiki, 'linked'));
    for (const dir of ['linked', 'linked/new']) {
      expect(() => resolveContentDir(makeConfig(dir), wiki)).toThrow(ContentDirOutsideWikiError);
    }
  });

  test("refuses the wiki's own state folders", () => {
    mkdirSync(join(wiki, '.git', 'info'), { recursive: true });
    symlinkSync('.git/info', join(wiki, 'state'));
    for (const dir of ['.git', '.gitquire/local', 'state']) {
      expect(() => resolveContentDir(makeConfig(dir), wiki)).toThrow(ContentDirOutsideWikiError);
    }
  });
});

describe('resolveLockDir', () => {
  test('returns <contentDir>/.gitquire/local', () => {
    expect(resolveLockDir('/tmp/project')).toBe(getLocalDir('/tmp/project'));
  });
});
