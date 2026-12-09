import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { internalRequestHeaders } from '../internal-request.ts';
import { WIKI_SYNC_NOW_PATH } from './report.ts';
import { createSyncNowRoute } from './sync-now-route.ts';

function call(
  headers: Record<string, string>,
  options: { method?: string; url?: string; started?: () => boolean } = {},
) {
  const out = { status: 0, body: '' };
  const res = {
    writeHead(status: number) {
      out.status = status;
      return res;
    },
    end(body: string) {
      out.body = body;
    },
  } as unknown as ServerResponse;
  const asked: string[] = [];
  const req = {
    url: options.url ?? WIKI_SYNC_NOW_PATH,
    method: options.method ?? 'POST',
    headers,
  } as IncomingMessage;
  const route = createSyncNowRoute(() => {
    asked.push('sync');
    return (options.started ?? (() => true))();
  });
  return { handled: route(req, res), out, asked };
}

describe('sync-now route of a wiki process', () => {
  it('refuses a request without the internal secret with 403 and starts nothing', () => {
    for (const headers of [{}, { 'x-gitquire-internal': 'guess' }]) {
      const outside = call(headers);
      expect(outside.handled).toBe(true);
      expect(outside.out.status).toBe(403);
      expect(outside.asked).toEqual([]);
    }
  });

  it('refuses a request forwarded for a person, even with the secret, and starts nothing', () => {
    const forwarded = call({ ...internalRequestHeaders(), 'x-gitquire-principal': 'alice' });
    expect(forwarded.out.status).toBe(403);
    expect(forwarded.asked).toEqual([]);
  });

  it('answers 405 to anything but POST', () => {
    const got = call(internalRequestHeaders(), { method: 'GET' });
    expect(got.out.status).toBe(405);
    expect(got.asked).toEqual([]);
  });

  it('starts a sync and says whether one was started', () => {
    const started = call(internalRequestHeaders());
    expect([started.out.status, JSON.parse(started.out.body)]).toEqual([200, { started: true }]);
    expect(started.asked).toEqual(['sync']);
    const none = call(internalRequestHeaders(), { started: () => false });
    expect(JSON.parse(none.out.body)).toEqual({ started: false });
    const broken = call(internalRequestHeaders(), {
      started: () => {
        throw new Error('no engine');
      },
    });
    expect(JSON.parse(broken.out.body)).toEqual({ started: false });
  });

  it('leaves other paths alone', () => {
    expect(call(internalRequestHeaders(), { url: '/api/gitquire/stop-state' }).handled).toBe(false);
  });
});
