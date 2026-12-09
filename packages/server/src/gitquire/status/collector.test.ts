import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LiveWiki } from '../front-door/wiki-processes.ts';
import type { WikiRecord } from '../front-door/wiki-table.ts';
import type { SocketAnswer } from '../process-pool/pool.ts';
import { createStatusCollector, type StatusCollectorDeps } from './collector.ts';
import { createStatusEvents } from './events.ts';
import {
  PUSH_FAILING_ATTENTION_MS,
  STATUS_CACHE_MS,
  StatusReportSchema,
  type SyncSummary,
  WIKI_STATUS_PATH,
  WIKI_STATUS_TIMEOUT_MS,
} from './report.ts';
import { wikiProcessStatusFixture } from './report-fixture.ts';

const NOW = Date.parse('2026-12-08T21:00:00.000Z');
const DATA = '/data';

function wiki(id: number, name: string, extra: Partial<WikiRecord> = {}): WikiRecord {
  return {
    host: 'github',
    hostKey: 'github',
    id,
    owner: 'team',
    ownerId: 7,
    name,
    key: `github-${id}`,
    state: 'on',
    formerNames: [],
    addedBy: 'alice',
    addedAt: '',
    ...extra,
  };
}

function live(key: string, extra: Partial<LiveWiki> = {}): LiveWiki {
  return {
    key,
    state: 'running',
    lastUsedAt: NOW - 1000,
    holds: 2,
    pid: 4242,
    socket: `/sock/${key}.sock`,
    ...extra,
  };
}

function syncSummary(extra: Partial<SyncSummary> = {}): SyncSummary {
  return {
    lastSyncAt: '2026-12-08T20:00:00.000Z',
    lastPushOkAt: '2026-12-08T20:00:00.000Z',
    ahead: 0,
    behind: 0,
    consecutivePushFailures: 0,
    conflictCount: 0,
    ...extra,
  };
}

interface Rig {
  deps: StatusCollectorDeps;
  asked: Array<{ socket: string; path: string; headers: Record<string, string> }>;
  files: Map<string, string>;
  setTime: (ms: number) => void;
}

function rig(
  wikis: WikiRecord[],
  running: LiveWiki[],
  answer: (socket: string) => Promise<SocketAnswer> = async () => ({
    status: 200,
    body: JSON.stringify(wikiProcessStatusFixture()),
  }),
): Rig {
  let time = NOW;
  const asked: Rig['asked'] = [];
  const files = new Map<string, string>();
  const deps: StatusCollectorDeps = {
    version: '1.4.0',
    startedAt: NOW - 86_400_000,
    dataDir: DATA,
    table: { list: () => wikis },
    hostOf: (w) =>
      w.hostKey === 'github' ? { key: 'github', names: { label: 'GitHub' } } : undefined,
    processes: {
      snapshot: () => running,
      lastUsedAt: (key) => (key === 'github-2' ? NOW - 3_600_000 : undefined),
      secretOf: (key) => `secret-of-${key}`,
    },
    syncSummaryFromState: (state) =>
      typeof state === 'object' && state !== null && 'fake' in state
        ? (state as { fake: SyncSummary }).fake
        : null,
    heapLimitMb: 256,
    mcpSessions: () => ({ open: 3, max: 80 }),
    get: async (socket, path, headers) => {
      asked.push({ socket, path, headers });
      return answer(socket);
    },
    readRss: (pid) => (pid === 4242 ? 100 * 1048576 : undefined),
    readText: (path) => files.get(path),
    memory: () => ({ usedBytes: 500, limitBytes: 1000 }),
    volume: () => ({ usedBytes: 10, freeBytes: 90 }),
    now: () => time,
  };
  return {
    deps,
    asked,
    files,
    setTime: (ms) => {
      time = ms;
    },
  };
}

function syncFile(key: string): string {
  return join(DATA, 'wikis', key, '.gitquire', 'local', 'sync-state.json');
}

function draftsFile(key: string): string {
  return join(DATA, 'wikis', key, '.gitquire', 'local', 'gitquire', 'drafts.json');
}

describe('front-door status collector', () => {
  it('reports running, asleep and disconnected wikis with server totals', async () => {
    const r = rig(
      [
        wiki(1, 'handbook'),
        wiki(2, 'family'),
        wiki(3, 'old', { state: 'disconnected', reason: 'token' }),
      ],
      [live('github-1')],
    );
    r.files.set(syncFile('github-2'), JSON.stringify({ fake: syncSummary({ ahead: 3 }) }));
    r.files.set(
      draftsFile('github-2'),
      JSON.stringify({
        drafts: [{ status: 'draft' }, { status: 'review' }, { status: 'published' }],
      }),
    );
    const report = await createStatusCollector(r.deps).collect();
    expect(StatusReportSchema.parse(report)).toEqual(report);
    expect(report.server).toEqual({
      version: '1.4.0',
      startedAt: '2026-12-07T21:00:00.000Z',
      memory: { usedBytes: 500, limitBytes: 1000, tightShare: 0.8 },
      heapLimitMb: 256,
      volume: { usedBytes: 10, freeBytes: 90 },
      mcpSessions: { open: 3, max: 80 },
      busy: { today: 0, last7Days: 0, lastAt: null },
    });
    const [running, asleep, gone] = report.wikis;
    expect(running).toMatchObject({
      key: 'github-1',
      hostKey: 'github',
      hostLabel: 'GitHub',
      address: '/w/github/team/handbook',
      state: 'running',
      rssBytes: 100 * 1048576 + 32 * 1048576,
      lastUsedAt: '2026-12-08T20:59:59.000Z',
      connected: 2,
      drafts: { open: 2, running: 1 },
      source: 'live',
      answered: true,
    });
    expect(running?.sync).toEqual(wikiProcessStatusFixture().sync);
    expect(asleep).toMatchObject({
      key: 'github-2',
      state: 'asleep',
      rssBytes: null,
      lastUsedAt: '2026-12-08T20:00:00.000Z',
      connected: 0,
      drafts: { open: 2, running: 0 },
      sync: syncSummary({ ahead: 3 }),
      source: 'disk',
      answered: true,
    });
    expect(gone).toMatchObject({
      key: 'github-3',
      state: 'disconnected',
      disconnectReason: 'token',
      drafts: null,
      sync: null,
      source: 'none',
    });
    expect(r.asked).toEqual([
      {
        socket: '/sock/github-1.sock',
        path: WIKI_STATUS_PATH,
        headers: { 'x-gitquire-internal': 'secret-of-github-1' },
      },
    ]);
    expect(report.attention).toEqual([
      {
        kind: 'disconnected',
        wiki: 'github-3',
        text: "team/old is disconnected: GitQuire's token for this repository was refused.",
      },
    ]);
  });

  it('never asks or wakes an asleep wiki, and shows no drafts file as none open', async () => {
    const r = rig([wiki(2, 'family')], []);
    const report = await createStatusCollector(r.deps).collect();
    expect(r.asked).toEqual([]);
    expect(report.wikis[0]).toMatchObject({
      state: 'asleep',
      drafts: { open: 0, running: 0 },
      sync: null,
    });
  });

  it('marks a wiki that does not answer in time without holding up the others', async () => {
    const r = rig(
      [wiki(1, 'handbook'), wiki(4, 'slow')],
      [live('github-1'), live('github-4')],
      (socket) =>
        socket.includes('github-4')
          ? new Promise<SocketAnswer>(() => {})
          : Promise.resolve({ status: 200, body: JSON.stringify(wikiProcessStatusFixture()) }),
    );
    r.files.set(syncFile('github-4'), JSON.stringify({ fake: syncSummary({ behind: 1 }) }));
    const started = Date.now();
    const report = await createStatusCollector({ ...r.deps, timeoutMs: 50 }).collect();
    expect(Date.now() - started).toBeLessThan(WIKI_STATUS_TIMEOUT_MS);
    expect(StatusReportSchema.parse(report)).toEqual(report);
    expect(report.wikis[0]).toMatchObject({ answered: true, source: 'live' });
    expect(report.wikis[1]).toMatchObject({
      state: 'running',
      answered: false,
      source: 'disk',
      rssBytes: 100 * 1048576,
      sync: syncSummary({ behind: 1 }),
    });
    expect(report.attention).toEqual([
      { kind: 'no-answer', wiki: 'github-4', text: 'team/slow did not answer in time.' },
    ]);
  });

  it('treats a refused or malformed answer as no answer', async () => {
    const refused = rig([wiki(1, 'a')], [live('github-1')], async () => ({
      status: 403,
      body: '',
    }));
    const malformed = rig([wiki(1, 'a')], [live('github-1')], async () => ({
      status: 200,
      body: '{"rssBytes":"lots"}',
    }));
    for (const r of [refused, malformed]) {
      const report = await createStatusCollector(r.deps).collect();
      expect(report.wikis[0]?.answered).toBe(false);
      expect(report.attention.map((a) => a.kind)).toEqual(['no-answer']);
    }
  });

  it('does not ask a starting wiki and does not call it unanswered', async () => {
    const r = rig([wiki(1, 'a')], [live('github-1', { state: 'starting', pid: undefined })]);
    const report = await createStatusCollector(r.deps).collect();
    expect(r.asked).toEqual([]);
    expect(report.wikis[0]).toMatchObject({ state: 'starting', answered: true, rssBytes: null });
    expect(report.attention).toEqual([]);
  });

  it('shares one collect between concurrent callers and caches it for a while', async () => {
    const r = rig([wiki(1, 'a')], [live('github-1')]);
    const collector = createStatusCollector(r.deps);
    const [first, second] = await Promise.all([collector.collect(), collector.collect()]);
    expect(second).toBe(first);
    expect(r.asked).toHaveLength(1);
    r.setTime(NOW + STATUS_CACHE_MS - 1);
    expect(await collector.collect()).toBe(first);
    expect(r.asked).toHaveLength(1);
    r.setTime(NOW + STATUS_CACHE_MS);
    expect(await collector.collect()).not.toBe(first);
    expect(r.asked).toHaveLength(2);
  });

  it('flags failing pushes only after a while, conflicts and tight memory', async () => {
    const r = rig([wiki(1, 'a'), wiki(2, 'b'), wiki(3, 'c'), wiki(5, 'd')], []);
    const recent = new Date(NOW - PUSH_FAILING_ATTENTION_MS + 60_000).toISOString();
    const old = new Date(NOW - 2 * 3_600_000).toISOString();
    r.files.set(
      syncFile('github-1'),
      JSON.stringify({ fake: syncSummary({ consecutivePushFailures: 2, lastPushOkAt: recent }) }),
    );
    r.files.set(
      syncFile('github-2'),
      JSON.stringify({ fake: syncSummary({ consecutivePushFailures: 4, lastPushOkAt: old }) }),
    );
    r.files.set(syncFile('github-3'), JSON.stringify({ fake: syncSummary({ conflictCount: 1 }) }));
    r.files.set(
      syncFile('github-5'),
      JSON.stringify({ fake: syncSummary({ consecutivePushFailures: 1, lastPushOkAt: null }) }),
    );
    const report = await createStatusCollector({
      ...r.deps,
      memory: () => ({ usedBytes: 830, limitBytes: 1000 }),
    }).collect();
    expect(StatusReportSchema.parse(report)).toEqual(report);
    expect(report.attention).toEqual([
      {
        kind: 'memory-tight',
        text: 'Memory is at 83%: GitQuire puts idle wikis to sleep above 80%.',
      },
      {
        kind: 'push-failing',
        wiki: 'github-2',
        text: 'team/b has not pushed for 2 hours: the last 4 tries failed.',
      },
      { kind: 'conflicts', wiki: 'github-3', text: 'team/c has 1 conflict to resolve.' },
      {
        kind: 'push-failing',
        wiki: 'github-5',
        text: 'team/d has not pushed yet: the last 1 try failed.',
      },
    ]);
  });

  it('copes with no container memory, volume, MCP or host entry', async () => {
    const r = rig([wiki(1, 'a', { hostKey: 'forgejo', host: 'forgejo' })], []);
    const report = await createStatusCollector({
      ...r.deps,
      memory: () => undefined,
      volume: () => undefined,
      mcpSessions: undefined,
      heapLimitMb: undefined,
    }).collect();
    expect(StatusReportSchema.parse(report)).toEqual(report);
    expect(report.server).toMatchObject({
      memory: null,
      volume: null,
      mcpSessions: null,
      heapLimitMb: null,
    });
    expect(report.wikis[0]).toMatchObject({ hostKey: 'forgejo', hostLabel: 'forgejo' });
  });

  it('passes the injected events and busy counts through', async () => {
    const r = rig([], []);
    const events = {
      list: () => [{ at: '2026-12-08T20:00:00.000Z', kind: 'busy' as const, text: 'Busy.' }],
      busy: () => ({ today: 1, last7Days: 2, lastAt: '2026-12-08T20:00:00.000Z' }),
    };
    const report = await createStatusCollector({ ...r.deps, events }).collect();
    expect(report.events).toEqual(events.list());
    expect(report.server.busy).toEqual(events.busy());
  });

  it('turns new draft busy answers of a running wiki into one busy event per round, with the count', async () => {
    let total = 0;
    const r = rig([wiki(1, 'a')], [live('github-1')], async () => ({
      status: 200,
      body: JSON.stringify({ ...wikiProcessStatusFixture(), draftBusyAnswers: total }),
    }));
    const recorded: Array<{ kind: string; text: string; wiki?: string; count?: number }> = [];
    const events = {
      list: () => [],
      busy: () => ({ today: 0, last7Days: 0, lastAt: null }),
      record: (kind: 'busy', text: string, key?: string, count?: number) => {
        recorded.push({ kind, text, ...(key === undefined ? {} : { wiki: key }), count });
      },
    };
    const collector = createStatusCollector({ ...r.deps, events, cacheMs: 0 });
    await collector.collect();
    expect(recorded).toEqual([]);
    total = 1;
    await collector.collect();
    total = 3;
    await collector.collect();
    await collector.collect();
    expect(recorded).toEqual([
      {
        kind: 'busy',
        text: 'Answered "server busy" to a draft of github/team/a that could not start (1 since the wiki started).',
        wiki: 'github-1',
        count: 1,
      },
      {
        kind: 'busy',
        text: 'Answered "server busy" to 2 drafts of github/team/a that could not start (3 since the wiki started).',
        wiki: 'github-1',
        count: 2,
      },
    ]);
  });

  it('counts every new draft busy answer in the real event log', async () => {
    let total = 0;
    const r = rig([wiki(1, 'a')], [live('github-1')], async () => ({
      status: 200,
      body: JSON.stringify({ ...wikiProcessStatusFixture(), draftBusyAnswers: total }),
    }));
    const events = createStatusEvents({ now: () => NOW });
    const collector = createStatusCollector({ ...r.deps, events, cacheMs: 0 });
    await collector.collect();
    total = 3;
    const report = await collector.collect();
    expect(report.server.busy.today).toBe(3);
    expect(report.events.filter((event) => event.kind === 'busy')).toHaveLength(1);
  });
});
