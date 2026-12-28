import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  AGENTS_SECTION_BEGIN,
  AGENTS_SECTION_END,
  agentsSection,
  ensureAgentsFile,
  withAgentsSection,
} from './agents-file.ts';

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const AGENTS_SECTION = agentsSection('slug');
const block = `${AGENTS_SECTION_BEGIN}\n${AGENTS_SECTION}\n${AGENTS_SECTION_END}`;

describe('AGENTS.md section', () => {
  test('creates the file with only the GitQuire section', () => {
    expect(withAgentsSection(undefined, 'slug')).toBe(`${block}\n`);
  });

  test('appends the section to a file the team wrote and keeps their text', () => {
    expect(withAgentsSection('# Our rules\n\nBe kind.\n', 'slug')).toBe(
      `# Our rules\n\nBe kind.\n\n${block}\n`,
    );
  });

  test('replaces an older section in place and leaves the rest alone', () => {
    const old = `Intro\n\n${AGENTS_SECTION_BEGIN}\nold rules\n${AGENTS_SECTION_END}\n\nOutro\n`;
    expect(withAgentsSection(old, 'slug')).toBe(`Intro\n\n${block}\n\nOutro\n`);
  });

  test('the section describes the comment format GitQuire writes', () => {
    expect(AGENTS_SECTION).toContain('[^c-7f3a]: 💬 on "quarterly numbers"');
    expect(AGENTS_SECTION).toContain('- **@alice** · 2026-11-14 10:32 — Where do these come from?');
  });

  test('the section gives the review thread rules', () => {
    expect(AGENTS_SECTION).toContain('## Review threads on drafts');
    expect(AGENTS_SECTION).toContain('never written into pages');
    expect(AGENTS_SECTION).toContain('Reply** in the thread saying what you changed');
    expect(AGENTS_SECTION).toContain('Do not resolve');
  });

  test('writes once, then leaves an up-to-date file alone, and can be turned off', () => {
    dir = mkdtempSync(join(tmpdir(), 'gq-agents-'));
    expect(ensureAgentsFile(dir, {})).toBe('created');
    expect(ensureAgentsFile(dir, {})).toBe('unchanged');
    writeFileSync(join(dir, 'AGENTS.md'), '# Ours\n');
    expect(ensureAgentsFile(dir, { GITQUIRE_AGENTS_FILE: 'off' })).toBe('off');
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toBe('# Ours\n');
    expect(ensureAgentsFile(dir, { GITQUIRE_NAMING: 'slug' })).toBe('updated');
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toBe(`# Ours\n\n${block}\n`);
  });

  test('describes the naming style of the wiki', () => {
    dir = mkdtempSync(join(tmpdir(), 'gq-agents-names-'));
    mkdirSync(join(dir, '.gitquire'));
    ensureAgentsFile(dir, { GITQUIRE_NAMING: 'slug' });
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toContain('joined by hyphens');
    writeFileSync(join(dir, '.gitquire/config.yml'), 'naming:\n  style: natural\n');
    expect(ensureAgentsFile(dir, {})).toBe('updated');
    const text = readFileSync(join(dir, 'AGENTS.md'), 'utf8');
    expect(text).toContain("A page's file name is its title");
    expect(text).toContain('put names with spaces in quotes');
    expect(text).not.toContain('joined by hyphens');
  });
});
