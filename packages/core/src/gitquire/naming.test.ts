import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
  applyNamingRule,
  namesClash,
  naturalSegment,
  parseNamingRule,
  retitleNewPage,
  slugifySegment,
  titleSeed,
} from './naming.ts';

describe('naming rule', () => {
  test('defaults to slug and can be turned off', () => {
    expect(parseNamingRule(undefined)).toBe('natural');
    expect(parseNamingRule(' OFF ')).toBe('off');
    expect(parseNamingRule('kebab')).toBe('natural');
    expect(parseNamingRule('Natural')).toBe('natural');
  });

  test('slugifies names and keeps short extensions', () => {
    expect(slugifySegment('Meeting Notes 2026.MD', true)).toBe('meeting-notes-2026.md');
    expect(slugifySegment('Q3 Report – Draft!.md', true)).toBe('q3-report-draft.md');
    expect(slugifySegment('Größe & Maße.md', true)).toBe('große-maße.md');
    expect(slugifySegment('v1.2 notes', true)).toBe('v1-2-notes');
    expect(slugifySegment('Project Plans', false)).toBe('project-plans');
  });

  test('leaves hidden, underscore and unsluggable segments alone', () => {
    expect(slugifySegment('.gitquire', false)).toBe('.gitquire');
    expect(slugifySegment('_Drafts', false)).toBe('_Drafts');
    expect(slugifySegment('🚀.md', true)).toBe('🚀.md');
  });

  test('keeps existing folders and names new ones', () => {
    const existing = new Set(['Old Folder']);
    const named = applyNamingRule('Old Folder/New Area/First Page.md', {
      rule: 'slug',
      lastIsFile: true,
      keepFolder: (folder) => existing.has(folder),
    });
    expect(named).toBe('Old Folder/new-area/first-page.md');
    expect(applyNamingRule('A B/', { rule: 'slug', lastIsFile: false })).toBe('a-b/');
    expect(applyNamingRule('A B.md', { rule: 'off', lastIsFile: true })).toBe('A B.md');
  });

  test('seeds a readable title only when the name changed', () => {
    expect(titleSeed('notes/Meeting Notes.md', 'notes/meeting-notes.md')).toBe('# Meeting Notes\n');
    expect(titleSeed('notes/meeting-notes.md', 'notes/meeting-notes.md')).toBe('');
  });
});

describe('natural names', () => {
  test.each([
    ['Meeting Notes 2026.md', 'Meeting Notes 2026.md'],
    ['Q1: Plan?.md', 'Q1 - Plan.md'],
    ['10:30 Standup.md', '10-30 Standup.md'],
    ['Agenda:.md', 'Agenda.md'],
    ['Issue #12 [draft].md', 'Issue 12 (draft).md'],
    ['Pros | Cons.md', 'Pros - Cons.md'],
    ['Say "hi" <now>*.md', 'Say hi now.md'],
    ['  Two   spaces  .MD', 'Two spaces.md'],
    ['Notes..md', 'Notes.md'],
    ['aux.md', 'aux page.md'],
    ['Con.notes.md', 'Con page.notes.md'],
    ['Console.md', 'Console.md'],
    ['Cafe\u0301.md', 'Caf\u00e9.md'],
    ['Größe & Maße – 100%.md', 'Größe & Maße – 100%.md'],
    ['👩\u200d💻 Team.md', '👩\u200d💻 Team.md'],
    ['Zero\u200bwidth\u202e.md', 'Zerowidth.md'],
    ['v1.2 notes.md', 'v1.2 notes.md'],
    ['???.md', 'Untitled.md'],
    ['Photo.PNG', 'Photo.PNG'],
    ['.gitquire', '.gitquire'],
    ['_drafts: old.md', '_drafts: old.md'],
  ])('%s is saved as %s', (typed, saved) => {
    expect(naturalSegment(typed, true)).toBe(saved);
  });

  test('a folder name keeps its dots but not a trailing one', () => {
    expect(naturalSegment('Release v1.2', false)).toBe('Release v1.2');
    expect(naturalSegment('Archive.', false)).toBe('Archive');
  });

  test('long names are cut without splitting a character', () => {
    const saved = naturalSegment(`${'é'.repeat(300)}.md`, true);
    expect(new TextEncoder().encode(saved).length).toBeLessThanOrEqual(200);
    expect(saved).toMatch(/^é+\.md$/);
  });

  test('every name is safe on Windows and in wiki links, and naming it again changes nothing', () => {
    const typed = fc.oneof(
      fc.string({ unit: 'grapheme' }),
      fc.string({ unit: fc.constantFrom(...'aB .:?*"<>|\\[]#^-_1'.split(''), 'con', 'nul') }),
    );
    fc.assert(
      fc.property(typed, (text) => {
        fc.pre(text !== '' && !text.includes('/') && !/^[._]/.test(text));
        const saved = naturalSegment(`${text}.md`, true);
        expect(saved).not.toMatch(/[:?*"<>|\\[\]#^/]/);
        expect(saved).toMatch(/^[^\s.](.*[^\s.])?\.md$/u);
        expect(saved).not.toMatch(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])\s*\./i);
        expect(naturalSegment(saved, true)).toBe(saved);
      }),
      { numRuns: 2000 },
    );
  });
});

describe('name clashes', () => {
  test('names that differ only by case or Unicode form clash', () => {
    expect(namesClash('Notes.md', 'notes.md', true)).toBe(true);
    expect(namesClash('Caf\u00e9.md', 'Cafe\u0301.md', true)).toBe(true);
    expect(namesClash('Notes.md', 'Notes 2.md', true)).toBe(false);
  });

  test('a name clashes with its hyphenated form in both directions, not with other loose matches', () => {
    expect(namesClash('Meeting Notes.md', 'meeting-notes.md', true)).toBe(true);
    expect(namesClash('meeting-notes.md', 'Meeting Notes.md', true)).toBe(true);
    expect(namesClash('C++.md', 'C.md', true)).toBe(false);
    expect(namesClash('Release v1.2', 'release-v1-2', false)).toBe(true);
  });

  test('a moved item keeps its name', () => {
    expect(
      applyNamingRule('Archive/Team Plan.md', { rule: 'slug', lastIsFile: true, keepLeaf: true }),
    ).toBe('archive/Team Plan.md');
  });
});

describe('renaming a page that has no content yet', () => {
  test('its heading becomes the typed title', () => {
    expect(retitleNewPage('# Untitled 2\n', 'untitled-2', 'Q1: Plan?', 'Q1 - Plan')).toBe(
      '# Q1: Plan?\n',
    );
    expect(retitleNewPage('# Untitled\n', 'Untitled', 'Kick Off', 'Kick Off')).toBe('# Kick Off\n');
  });

  test('an empty page gets a heading only when the name lost characters', () => {
    expect(retitleNewPage('', 'Untitled', 'Q1: Plan?', 'Q1 - Plan')).toBe('# Q1: Plan?\n');
    expect(retitleNewPage('', 'Untitled', 'Kick Off', 'Kick Off')).toBe('');
  });

  test('a page with content or another heading is left alone', () => {
    expect(retitleNewPage('# Untitled\n\nText\n', 'Untitled', 'Plan', 'Plan')).toBe(
      '# Untitled\n\nText\n',
    );
    expect(retitleNewPage('# Agenda\n', 'Untitled', 'Plan', 'Plan')).toBe('# Agenda\n');
  });
});
