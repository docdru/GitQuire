import { describe, expect, it } from 'vitest';
import { wikiNameFromEnv } from './wiki-name.ts';

describe('the wiki name in mails and chat messages', () => {
  it('carries the host behind the front door', () => {
    expect(
      wikiNameFromEnv({
        GITQUIRE_REPO: 'team/a',
        GITQUIRE_WIKI_NAME: 'forgejo/team/a',
      }),
    ).toBe('forgejo/team/a');
  });

  it('falls back to owner/repo', () => {
    expect(wikiNameFromEnv({ GITQUIRE_REPO: 'team/a' })).toBe('team/a');
    expect(wikiNameFromEnv({ GITQUIRE_WIKI_NAME: 'x/../y' })).toBeUndefined();
  });
});
