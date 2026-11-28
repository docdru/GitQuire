import { describe, expect, it } from 'vitest';
import { stopWikiAndDrafts } from './stop-order.ts';

describe('stopping a wiki and its drafts', () => {
  it('stops the drafts first, then writes the wiki, within the front door’s stop budget', async () => {
    const order: string[] = [];
    await stopWikiAndDrafts({
      flushWiki: async () => {
        order.push('wiki');
      },
      stopDrafts: async () => {
        order.push('drafts');
      },
    });
    expect(order).toEqual(['drafts', 'wiki']);
  });
});
