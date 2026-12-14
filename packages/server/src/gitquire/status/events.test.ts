import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openWikiTable } from '../front-door/wiki-table.ts';
import { createStatusEvents, memoryPercent, withDisconnectEvents } from './events.ts';
import { STATUS_EVENT_LIMIT, StatusEventSchema } from './report.ts';

const HOUR = 60 * 60 * 1000;

function clock(start: number) {
  let time = start;
  return {
    now: () => time,
    set: (at: number) => {
      time = at;
    },
    advance: (ms: number) => {
      time += ms;
    },
  };
}

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const step of cleanup.splice(0).reverse()) step();
});

describe('createStatusEvents', () => {
  it('lists the newest first and keeps only the last ones', () => {
    const c = clock(new Date(2026, 11, 8, 12, 0).getTime());
    const events = createStatusEvents({ now: c.now, limit: 3 });
    for (let i = 1; i <= 5; i += 1) {
      events.record('start', `Started wiki ${i}.`, `github-${i}`);
      c.advance(1000);
    }
    expect(events.list().map((event) => event.text)).toEqual([
      'Started wiki 5.',
      'Started wiki 4.',
      'Started wiki 3.',
    ]);
    expect(events.list()[0]).toEqual({
      at: new Date(new Date(2026, 11, 8, 12, 0, 4).getTime()).toISOString(),
      kind: 'start',
      wiki: 'github-5',
      text: 'Started wiki 5.',
    });
    for (const event of events.list()) expect(StatusEventSchema.parse(event)).toEqual(event);
  });

  it('keeps STATUS_EVENT_LIMIT events by default', () => {
    const events = createStatusEvents({ now: () => 0 });
    for (let i = 0; i < STATUS_EVENT_LIMIT + 20; i += 1) events.record('sleep', `event ${i}`);
    expect(events.list()).toHaveLength(STATUS_EVENT_LIMIT);
    expect(events.list().at(-1)?.text).toBe('event 20');
  });

  it('removes secrets and never answers an empty text', () => {
    const events = createStatusEvents({ now: () => 0 });
    events.record(
      'start-failed',
      "team/a could not be started: fatal: unable to access 'https://x-access-token:ghs_abcdefghijklmnop1234@github.com/a/b.git/'",
    );
    events.record('start-failed', 'Authorization: Bearer abcdef1234567890');
    events.record('busy', '   ');
    const texts = events.list().map((event) => event.text);
    expect(texts.join(' ')).not.toContain('ghs_');
    expect(texts.join(' ')).not.toContain('abcdef1234567890');
    expect(texts).toEqual([
      '(no details)',
      'Authorization: [redacted]',
      "team/a could not be started: fatal: unable to access 'https://[redacted]@github.com/a/b.git/'",
    ]);
  });

  it('shortens a long text', () => {
    const events = createStatusEvents({ now: () => 0 });
    events.record('start-failed', 'x '.repeat(400));
    expect(events.list()[0]?.text.length).toBeLessThanOrEqual(300);
  });

  it('counts busy answers since midnight UTC and over a rolling week', () => {
    const c = clock(Date.UTC(2026, 11, 1, 10, 0));
    const events = createStatusEvents({ now: c.now });
    expect(events.busy()).toEqual({ today: 0, last7Days: 0, lastAt: null });
    events.record('busy', 'one');
    c.set(Date.UTC(2026, 11, 7, 23, 58));
    events.record('busy', 'two');
    events.record('sleep', 'not busy');
    expect(events.busy()).toEqual({
      today: 1,
      last7Days: 2,
      lastAt: new Date(Date.UTC(2026, 11, 7, 23, 58)).toISOString(),
    });
    c.set(Date.UTC(2026, 11, 8, 0, 1));
    expect(events.busy()).toMatchObject({ today: 0, last7Days: 2 });
    events.record('busy', 'three');
    expect(events.busy()).toMatchObject({ today: 1, last7Days: 3 });
    c.set(Date.UTC(2026, 11, 8, 10, 1));
    expect(events.busy()).toMatchObject({ today: 1, last7Days: 2 });
    c.advance(7 * 24 * HOUR);
    expect(events.busy()).toEqual({
      today: 0,
      last7Days: 0,
      lastAt: new Date(Date.UTC(2026, 11, 8, 0, 1)).toISOString(),
    });
  });

  it('keeps counting busy answers that dropped out of the list', () => {
    const c = clock(new Date(2026, 11, 8, 9, 0).getTime());
    const events = createStatusEvents({ now: c.now, limit: 2 });
    for (let i = 0; i < 5; i += 1) events.record('busy', `busy ${i}`);
    expect(events.list()).toHaveLength(2);
    expect(events.busy()).toMatchObject({ today: 5, last7Days: 5 });
  });

  it('records the same busy answer once a minute, so one page load does not fill the list, but counts every one', () => {
    const c = clock(Date.UTC(2026, 11, 8, 9, 0));
    const events = createStatusEvents({ now: c.now });
    for (let i = 0; i < 4; i += 1) events.record('busy', 'Answered "server busy" to alice.', 'w1');
    events.record('busy', 'Answered "server busy" to bob.', 'w1');
    expect(events.list()).toHaveLength(2);
    expect(events.busy()).toMatchObject({ today: 5 });
    c.set(Date.UTC(2026, 11, 8, 9, 1));
    events.record('busy', 'Answered "server busy" to alice.', 'w1');
    expect(events.list()).toHaveLength(3);
    expect(events.busy()).toMatchObject({ today: 6 });
  });
});

describe('memoryPercent', () => {
  it('rounds the share of the limit', () => {
    expect(memoryPercent({ usedBytes: 834, limitBytes: 1000 })).toBe(83);
    expect(memoryPercent({ usedBytes: 5, limitBytes: 0 })).toBe(0);
  });
});

describe('withDisconnectEvents', () => {
  it('records a disconnect once, with the reason, and not again while it stays disconnected', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gq-status-events-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const events = createStatusEvents({ now: () => 0 });
    const table = withDisconnectEvents(openWikiTable(join(dir, 'wikis.json')), events);
    table.add({ host: 'github', id: 1, owner: 'team', ownerId: 7, name: 'a' }, 'alice', 0);
    expect(table.disconnect('github-1', 'not-admin')?.state).toBe('disconnected');
    table.disconnect('github-1', 'not-admin');
    table.disconnect('github-9', 'gone');
    expect(events.list()).toEqual([
      {
        at: new Date(0).toISOString(),
        kind: 'disconnected',
        wiki: 'github-1',
        text: "Disconnected github/team/a: GitQuire's account is not an administrator of this repository.",
      },
    ]);
    expect(table.byKey('github-1')?.reason).toBe('not-admin');
  });

  it('leaves the table as it is without an event log', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gq-status-events-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const table = openWikiTable(join(dir, 'wikis.json'));
    expect(withDisconnectEvents(table, undefined)).toBe(table);
  });
});
