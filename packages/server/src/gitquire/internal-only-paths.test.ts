import { describe, expect, it } from 'vitest';
import { INTERNAL_ONLY_PATHS, isInternalOnlyPath } from './internal-request.ts';
import { STOP_STATE_PATH } from './process-pool/pool.ts';
import { WIKI_STATUS_PATH, WIKI_SYNC_NOW_PATH } from './status/report.ts';

describe('internal-only wiki paths', () => {
  it('names every route a wiki process keeps for the front door', () => {
    expect([...INTERNAL_ONLY_PATHS].sort()).toEqual(
      [STOP_STATE_PATH, WIKI_STATUS_PATH, WIKI_SYNC_NOW_PATH].sort(),
    );
  });

  it('refuses paths it cannot read safely, and lets ordinary paths through', () => {
    expect(isInternalOnlyPath('/wiki/%zz')).toBe(true);
    expect(isInternalOnlyPath('/wiki\\page')).toBe(true);
    expect(isInternalOnlyPath('/wiki/page%20one')).toBe(false);
    expect(isInternalOnlyPath('/api/gitquire/status-board')).toBe(false);
  });
});
