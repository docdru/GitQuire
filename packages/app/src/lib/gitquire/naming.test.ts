import { describe, expect, test } from 'vitest';
import { changedName, nameLastSegment, nextFreeName } from './naming';

describe('nameLastSegment', () => {
  test('names only the segment being typed', () => {
    expect(nameLastSegment('Old Folder/Kick Off.md', true, 'slug')).toBe('Old Folder/kick-off.md');
    expect(nameLastSegment('notes/New Area/', false, 'slug')).toBe('notes/new-area/');
    expect(nameLastSegment('Kick Off.md', true, 'off')).toBe('Kick Off.md');
    expect(nameLastSegment('notes/Q1: Plan?.md', true, 'natural')).toBe('notes/Q1 - Plan.md');
  });
});

describe('changedName', () => {
  test('is the saved name only when it differs from the typed one', () => {
    expect(changedName('notes/Q1: Plan?.md', true, 'natural')).toBe('Q1 - Plan.md');
    expect(changedName('notes/Q1 Plan.md', true, 'natural')).toBeUndefined();
    expect(changedName('New Area/', false, 'slug')).toBe('new-area');
    expect(changedName('Q1: Plan?.md', true, 'off')).toBeUndefined();
    expect(changedName('  ', true, 'natural')).toBeUndefined();
  });
});

describe('nextFreeName', () => {
  test('treats the hyphenated and lowercase forms as taken', () => {
    expect(nextFreeName('Untitled', [])).toBe('Untitled');
    expect(nextFreeName('Untitled', ['untitled', 'untitled-2', 'Untitled 4'])).toBe('Untitled 3');
  });
});
