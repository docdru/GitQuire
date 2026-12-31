import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { endedSessionsFile, openEndedSessions } from './ended-sessions.ts';

const log = { info: () => {}, warn: () => {}, error: () => {} };
const account = (id: number, exp: number) => ({
  person: { id, login: 'alice', name: 'Alice', avatarUrl: '' },
  exp,
});

describe('openEndedSessions', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'gq-ended-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('remembers one sign-in on one host, also after a restart', () => {
    const file = endedSessionsFile(dir);
    openEndedSessions({ file, log, now: () => 0 }).end('github', account(1, 100));
    const reopened = openEndedSessions({ file, log, now: () => 0 });
    expect(reopened.has('github', account(1, 100))).toBe(true);
    expect(reopened.has('github', account(1, 101))).toBe(false);
    expect(reopened.has('github', account(2, 100))).toBe(false);
    expect(reopened.has('forgejo', account(1, 100))).toBe(false);
  });

  it('drops entries whose sign-in has expired by itself', () => {
    const file = endedSessionsFile(dir);
    let time = 0;
    const sessions = openEndedSessions({ file, log, now: () => time });
    sessions.end('github', account(1, 100));
    time = 200_000;
    sessions.end('github', account(2, 300));
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')).ended)).toEqual(['github:2:300']);
  });

  it('does not start from a file it cannot read', () => {
    const file = join(dir, 'ended.json');
    writeFileSync(file, '{}');
    expect(() => openEndedSessions({ file, log })).toThrow('not a GitQuire list');
  });
});
