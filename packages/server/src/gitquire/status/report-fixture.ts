import type { StatusReport, WikiProcessStatus } from './report.ts';

export function wikiProcessStatusFixture(): WikiProcessStatus {
  return {
    rssBytes: 180 * 1048576,
    drafts: { open: 2, running: 1, rssBytes: 32 * 1048576 },
    sync: {
      lastSyncAt: '2026-12-08T20:58:00.000Z',
      lastPushOkAt: '2026-12-08T20:58:00.000Z',
      ahead: 0,
      behind: 0,
      consecutivePushFailures: 0,
      conflictCount: 0,
    },
    draftBusyAnswers: 0,
  };
}

export function statusReportFixture(): StatusReport {
  return {
    generatedAt: '2026-12-08T21:00:00.000Z',
    server: {
      version: '1.4.0',
      startedAt: '2026-12-02T21:00:00.000Z',
      memory: { usedBytes: 1_514_000_000, limitBytes: 2_147_483_648, tightShare: 0.8 },
      heapLimitMb: 256,
      volume: { usedBytes: 3_200_000_000, freeBytes: 36_800_000_000 },
      mcpSessions: { open: 3, max: 80 },
      busy: { today: 0, last7Days: 2, lastAt: '2026-12-03T09:14:00.000Z' },
    },
    wikis: [
      {
        key: 'github-101',
        hostKey: 'github',
        hostLabel: 'GitHub',
        owner: 'attentionlab',
        name: 'handbook',
        address: '/w/github/attentionlab/handbook',
        state: 'running',
        rssBytes: 212 * 1048576,
        lastUsedAt: '2026-12-08T21:00:00.000Z',
        connected: 3,
        drafts: { open: 2, running: 1 },
        sync: {
          lastSyncAt: '2026-12-08T20:58:00.000Z',
          lastPushOkAt: '2026-12-08T20:58:00.000Z',
          ahead: 0,
          behind: 0,
          consecutivePushFailures: 0,
          conflictCount: 0,
        },
        source: 'live',
        answered: true,
      },
      {
        key: 'forgejo-7',
        hostKey: 'forgejo',
        hostLabel: 'Forgejo',
        owner: 'docdru',
        name: 'family',
        address: '/w/forgejo/docdru/family',
        state: 'asleep',
        rssBytes: null,
        lastUsedAt: '2026-12-08T19:00:00.000Z',
        connected: 0,
        drafts: { open: 2, running: 0 },
        sync: {
          lastSyncAt: '2026-12-08T19:58:00.000Z',
          lastPushOkAt: '2026-12-08T19:00:00.000Z',
          ahead: 3,
          behind: 0,
          consecutivePushFailures: 4,
          conflictCount: 0,
          pushError:
            'remote: 403 the token cannot write to https://[redacted]@git.example.org/docdru/family.git',
        },
        source: 'disk',
        answered: true,
      },
      {
        key: 'forgejo-9',
        hostKey: 'forgejo',
        hostLabel: 'Forgejo',
        owner: 'docdru',
        name: 'old-project',
        address: '/w/forgejo/docdru/old-project',
        state: 'disconnected',
        disconnectReason: 'token-refused',
        rssBytes: null,
        lastUsedAt: null,
        connected: 0,
        drafts: null,
        sync: null,
        source: 'none',
        answered: true,
      },
    ],
    events: [
      {
        at: '2026-12-08T20:41:00.000Z',
        kind: 'sleep',
        wiki: 'github-101',
        text: 'Put research-notes to sleep to make room: memory was at 83%.',
      },
      {
        at: '2026-12-03T09:14:00.000Z',
        kind: 'busy',
        wiki: 'github-101',
        text: 'Answered "server busy" to bob opening handbook: no idle wiki could sleep.',
      },
    ],
    attention: [
      {
        kind: 'push-failing',
        wiki: 'forgejo-7',
        text: 'docdru/family has not pushed for 2 hours: the host refused the push (4 tries).',
      },
    ],
  };
}
