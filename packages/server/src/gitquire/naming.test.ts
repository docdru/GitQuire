import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  findNameClash,
  nameRequestedPath,
  namingStyleIn,
  projectNamingRule,
  titleSeedFor,
  unknownNamingValue,
} from './naming.ts';

const dirs: string[] = [];

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gitquire-naming-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('nameRequestedPath', () => {
  it('names new segments and keeps existing folders', () => {
    const dir = project();
    mkdirSync(join(dir, 'Team Notes'));
    expect(nameRequestedPath(dir, 'Team Notes/Weekly Sync/Kick Off.md', true, 'slug')).toBe(
      'Team Notes/weekly-sync/kick-off.md',
    );
    expect(nameRequestedPath(dir, 'New Folder', false, 'slug')).toBe('new-folder');
  });

  it('does nothing when the rule is off', () => {
    const dir = project();
    expect(nameRequestedPath(dir, 'Kick Off.md', true, 'off')).toBe('Kick Off.md');
  });

  it('seeds the original name as a title', () => {
    expect(titleSeedFor('Kick Off.md', 'kick-off.md')).toBe('# Kick Off\n');
  });

  it('uses an existing folder that differs only by case or hyphens', () => {
    const dir = project();
    mkdirSync(join(dir, 'Projects/team-notes'), { recursive: true });
    expect(nameRequestedPath(dir, 'projects/Team Notes/Kick Off?.md', true, 'natural')).toBe(
      'Projects/team-notes/Kick Off.md',
    );
    expect(nameRequestedPath(dir, 'projects/Plan.md', true, 'off')).toBe('projects/Plan.md');
  });
});

describe('symlinked folders', () => {
  it('are never picked in place of the typed folder', () => {
    const dir = project();
    symlinkSync(project(), join(dir, 'Shared'));
    expect(nameRequestedPath(dir, 'shared/Plan.md', true, 'natural')).toBe('shared/Plan.md');
  });
});

describe('ignored folders', () => {
  it('are never picked in place of the typed folder', () => {
    const dir = project();
    mkdirSync(join(dir, 'build'));
    const isIgnored = (folder: string) => folder === 'build';
    expect(nameRequestedPath(dir, 'Build/Plan.md', true, 'natural')).toBe('build/Plan.md');
    expect(nameRequestedPath(dir, 'Build/Plan.md', true, 'natural', { isIgnored })).toBe(
      'Build/Plan.md',
    );
  });
});

describe('findNameClash', () => {
  it('finds a sibling that differs by case, or is the hyphenated form', () => {
    const dir = project();
    mkdirSync(join(dir, 'Notes'));
    writeFileSync(join(dir, 'Notes/weekly-sync.mdx'), '');
    writeFileSync(join(dir, 'Notes/Photo.png'), '');
    expect(findNameClash(dir, 'Notes/Weekly Sync.md', 'natural')).toBe('Notes/weekly-sync.mdx');
    expect(findNameClash(dir, 'Notes/photo.png', 'slug')).toBe('Notes/Photo.png');
    expect(findNameClash(dir, 'notes', 'natural')).toBe('Notes');
    expect(findNameClash(dir, 'Notes/Weekly Sync.md', 'off')).toBeUndefined();
    expect(findNameClash(dir, 'Notes/Weekly Sync 2.md', 'natural')).toBeUndefined();
  });

  it('lets an item change only its case, and a page sit beside a folder of its name', () => {
    const dir = project();
    mkdirSync(join(dir, 'plans'));
    expect(findNameClash(dir, 'Plans', 'natural', 'plans')).toBeUndefined();
    expect(findNameClash(dir, 'plans.md', 'natural')).toBeUndefined();
  });
});

describe('unknownNamingValue', () => {
  it('finds a value that is no style', () => {
    expect(unknownNamingValue({ GITQUIRE_NAMING: ' kebab ' })).toBe('kebab');
    for (const value of [undefined, '', ' ', 'natural', 'Slug', 'off']) {
      expect(unknownNamingValue({ GITQUIRE_NAMING: value })).toBeUndefined();
    }
  });
});

describe('projectNamingRule', () => {
  it('takes the wiki setting first, then the server default', () => {
    const dir = project();
    expect(projectNamingRule(dir, { GITQUIRE_NAMING: 'natural' })).toBe('natural');
    mkdirSync(join(dir, '.gitquire'));
    const config = join(dir, '.gitquire/config.yml');
    writeFileSync(config, 'naming:\n  style: off\n');
    expect(projectNamingRule(dir, { GITQUIRE_NAMING: 'natural' })).toBe('off');
    writeFileSync(config, 'naming:\n  style: kebab\n');
    expect(projectNamingRule(dir, { GITQUIRE_NAMING: 'natural' })).toBe('natural');
    expect(projectNamingRule(undefined, {})).toBe('natural');
  });

  it('ignores a broken config file', () => {
    expect(namingStyleIn('naming: [')).toBeUndefined();
  });
});
