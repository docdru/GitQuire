import { describe, expect, it } from 'vitest';
import { SyncSummarySchema } from './report.ts';
import { syncSummaryFromState, syncSummaryFromStatus } from './sync-summary.ts';

const TOKEN = 'ghs_16C7e42F292c6912E7710c838347Ae178B4a';

const PUSH_ERROR = `To https://x-access-token:${TOKEN}@github.com/acme/handbook.git
 ! [rejected]        main -> main (fetch first)
error: failed to push some refs to 'https://x-access-token:${TOKEN}@github.com/acme/handbook.git'`;

const PERSISTED = {
  version: 1,
  lastSyncUtc: '2026-12-08T09:14:02.118Z',
  lastPullOkUtc: '2026-12-08T09:14:01.004Z',
  lastPushOkUtc: '2026-12-08T08:40:55.731Z',
  lastFetchUtc: '2026-12-08T09:14:00.512Z',
  lastPushedSha: '3f2a9c1e5b7d4a6f8e0c2b1a9d8e7f6a5b4c3d2e',
  consecutiveFailures: 0,
  consecutivePushFailures: 4,
  pushStreakIsConnectivity: false,
  pausedReason: 'merge-conflict',
  pausedSinceUtc: '2026-12-08T09:00:00.000Z',
};

describe('sync summary from the persisted sync-state.json', () => {
  it('maps the stored fields and fills what the file does not keep', () => {
    const summary = syncSummaryFromState(PERSISTED);
    expect(summary).toEqual({
      lastSyncAt: '2026-12-08T09:14:02.118Z',
      lastPushOkAt: '2026-12-08T08:40:55.731Z',
      ahead: 0,
      behind: 0,
      consecutivePushFailures: 4,
      conflictCount: 0,
      pausedReason: 'merge-conflict',
    });
    expect(SyncSummarySchema.safeParse(summary).success).toBe(true);
  });

  it('reads an old file without push fields and a wiki that never synced', () => {
    expect(
      syncSummaryFromState({
        version: 1,
        lastSyncUtc: null,
        lastFetchUtc: null,
        lastPushedSha: null,
        consecutiveFailures: 0,
      }),
    ).toEqual({
      lastSyncAt: null,
      lastPushOkAt: null,
      ahead: 0,
      behind: 0,
      consecutivePushFailures: 0,
      conflictCount: 0,
    });
  });

  it('redacts the credentials in a push error', () => {
    const summary = syncSummaryFromState({ ...PERSISTED, pushError: PUSH_ERROR });
    expect(summary?.pushError).toBeDefined();
    expect(summary?.pushError).not.toContain(TOKEN);
    expect(summary?.pushError).not.toContain('x-access-token');
    expect(summary?.pushError).toContain('https://[redacted]@github.com/acme/handbook.git');
    expect(summary?.pushError).toContain('[rejected]');
  });

  it('gives null for content it cannot read', () => {
    expect(syncSummaryFromState(undefined)).toBeNull();
    expect(syncSummaryFromState(null)).toBeNull();
    expect(syncSummaryFromState('{"version":1}')).toBeNull();
    expect(syncSummaryFromState([PERSISTED])).toBeNull();
    expect(syncSummaryFromState({ ...PERSISTED, version: 2 })).toBeNull();
  });

  it('drops nonsense numbers and times instead of failing', () => {
    expect(
      syncSummaryFromState({
        ...PERSISTED,
        lastSyncUtc: '',
        lastPushOkUtc: 42,
        consecutivePushFailures: -3,
        pausedReason: '  ',
      }),
    ).toEqual({
      lastSyncAt: null,
      lastPushOkAt: null,
      ahead: 0,
      behind: 0,
      consecutivePushFailures: 0,
      conflictCount: 0,
    });
  });
});

describe('sync summary from the running sync engine', () => {
  const status = {
    hasRemote: true,
    lastSyncUtc: '2026-12-08T09:14:02.118Z',
    lastPushOkUtc: null,
    ahead: 3,
    behind: 1,
    consecutivePushFailures: 2,
    conflictCount: 1,
    pushError: `remote: Invalid username or password.\nfatal: Authentication failed for 'https://oauth2:${TOKEN}@forgejo.example.org/team/wiki.git/'`,
    pausedReason: 'merge-conflict',
  };

  it('maps the live status and redacts its error', () => {
    const summary = syncSummaryFromStatus(status);
    expect(summary).toMatchObject({
      lastSyncAt: '2026-12-08T09:14:02.118Z',
      lastPushOkAt: null,
      ahead: 3,
      behind: 1,
      consecutivePushFailures: 2,
      conflictCount: 1,
      pausedReason: 'merge-conflict',
    });
    expect(summary?.pushError).not.toContain(TOKEN);
    expect(summary?.pushError).toContain('https://[redacted]@forgejo.example.org/team/wiki.git/');
    expect(SyncSummarySchema.safeParse(summary).success).toBe(true);
  });

  it('is null without an engine or a remote', () => {
    expect(syncSummaryFromStatus(null)).toBeNull();
    expect(syncSummaryFromStatus(undefined)).toBeNull();
    expect(syncSummaryFromStatus({ ...status, hasRemote: false })).toBeNull();
  });

  it('counts a missing push failure streak as zero', () => {
    const { consecutivePushFailures: _dropped, ...older } = status;
    expect(syncSummaryFromStatus(older)?.consecutivePushFailures).toBe(0);
  });
});
