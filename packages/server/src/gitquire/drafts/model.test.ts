import { describe, expect, it } from 'vitest';
import {
  cleanTitle,
  isPagePath,
  isSlug,
  parseNameStatus,
  servedByLive,
  slugify,
  uniqueSlug,
} from './model.ts';

describe('draft names', () => {
  it('turns a title into a short slug', () => {
    expect(slugify('Kick-off notes: Q4 / Zürich')).toBe('kick-off-notes-q4-zurich');
    expect(slugify('!!!')).toBe('draft');
    expect(slugify('a'.repeat(80))).toHaveLength(48);
  });

  it('adds a number when the slug is taken', () => {
    const taken = new Set(['plan', 'plan-2']);
    expect(uniqueSlug('Plan', (slug) => taken.has(slug))).toBe('plan-3');
  });

  it('accepts only clean titles and slugs', () => {
    expect(cleanTitle('  Two   words ')).toBe('Two words');
    expect(cleanTitle('')).toBeUndefined();
    expect(cleanTitle('x'.repeat(121))).toBeUndefined();
    expect(isSlug('kick-off')).toBe(true);
    expect(isSlug('../etc')).toBe(false);
    expect(isSlug('Upper')).toBe(false);
  });
});

describe('servedByLive', () => {
  it('keeps sign-in, agents, drafts and personal data on the live server', () => {
    for (const path of [
      '/auth/me',
      '/mcp',
      '/.well-known/oauth-protected-resource/mcp',
      '/api/gitquire/drafts',
      '/api/gitquire/drafts/plan/publish',
      '/api/gitquire/view',
      '/api/gitquire/mentions',
      '/api/gitquire/me/settings',
      '/api/gitquire/favorites',
      '/healthz',
    ]) {
      expect(servedByLive(path), path).toBe(true);
    }
  });

  it('sends pages, content APIs and assets to the draft', () => {
    for (const path of [
      '/',
      '/api/documents',
      '/collab',
      '/assets/app.js',
      '/api/gitquire/objects',
      '/api/gitquire/page-mentions',
    ]) {
      expect(servedByLive(path), path).toBe(false);
    }
  });
});

describe('changed pages', () => {
  it('parses git name-status output', () => {
    expect(parseNameStatus('M\0a.md\0A\0b/c.md\0D\0old.md\0R100\0x.md\0y.md\0')).toEqual([
      { path: 'a.md', change: 'modified' },
      { path: 'b/c.md', change: 'added' },
      { path: 'old.md', change: 'deleted' },
      { path: 'x.md', change: 'deleted' },
      { path: 'y.md', change: 'added' },
    ]);
  });

  it('ignores hidden and tool files', () => {
    expect(isPagePath('notes/a.md')).toBe(true);
    expect(isPagePath('.gitquire/config.yml')).toBe(false);
    expect(isPagePath('.gitquire/local/state.json')).toBe(false);
    expect(isPagePath('.gitquire/templates/note.md')).toBe(true);
    expect(isPagePath('Books/.gitquire/templates/book.md')).toBe(true);
    expect(isPagePath('Books/.gitquire/frontmatter.yml')).toBe(true);
    expect(isPagePath('Books/.gitquire/templates/../../x.md')).toBe(false);
    expect(isPagePath('../.gitquire/templates/x.md')).toBe(false);
    expect(isPagePath('/.gitquire/frontmatter.yml')).toBe(false);
    expect(isPagePath('.hidden/.gitquire/frontmatter.yml')).toBe(false);
    expect(isPagePath('dist/.gitquire/frontmatter.yml')).toBe(false);
    expect(isPagePath('node_modules/pkg/.gitquire/templates/x.md')).toBe(false);
    expect(isPagePath('.claude/skills/x.md')).toBe(false);
    expect(isPagePath('notes/.draft.md')).toBe(false);
    expect(isPagePath('../etc/passwd')).toBe(false);
    expect(isPagePath('/etc/passwd')).toBe(false);
    expect(isPagePath('a//b.md')).toBe(false);
  });
});
