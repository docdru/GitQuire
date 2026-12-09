import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionUser } from '../access-gate.ts';
import { isInternalRequest } from '../internal-request.ts';
import { proxiedUser } from '../request-person.ts';
import { liveReviewApi, liveSocketOf } from './agent-api.ts';
import { isAgentRequest } from './http.ts';

const ALICE: SessionUser = { id: 42, login: 'alice', name: 'Alice A', avatarUrl: '' };

let server: Server | undefined;
let dir: string | undefined;

afterEach(async () => {
  if (server !== undefined) await new Promise<void>((resolve) => server?.close(() => resolve()));
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  server = undefined;
  dir = undefined;
});

describe('live review API for assistants', () => {
  it('uses the live process socket, never a draft editor’s own', () => {
    const inDraft = { GITQUIRE_DRAFT: 'plan', GITQUIRE_SOCKET: '/own.sock' };
    expect(liveSocketOf({ ...inDraft, GITQUIRE_LIVE_SOCKET: '/live.sock' })).toBe('/live.sock');
    expect(liveSocketOf(inDraft)).toBeUndefined();
    expect(liveSocketOf({ GITQUIRE_SOCKET: '/own.sock' })).toBe('/own.sock');
    expect(liveSocketOf({})).toBeUndefined();
    expect(liveReviewApi({})).toBeUndefined();
  });

  it('asks the live process as the person, marked as an assistant', async () => {
    dir = mkdtempSync(join(tmpdir(), 'gq-review-api-'));
    const socket = join(dir, 'live.sock');
    let received: Record<string, unknown> = {};
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        received = {
          method: req.method,
          url: req.url,
          internal: isInternalRequest(req),
          person: proxiedUser(req)?.login,
          agent: isAgentRequest(req),
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        };
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end('{"id":"r-abcdef"}');
      });
    });
    await new Promise<void>((resolve) => server?.listen(socket, resolve));
    const api = liveReviewApi({ GITQUIRE_DRAFT: 'plan', GITQUIRE_LIVE_SOCKET: socket });
    const answer = await api?.('POST', '/api/gitquire/drafts/plan/threads', ALICE, { body: 'Hi' });
    expect(answer).toEqual({ status: 201, body: { id: 'r-abcdef' } });
    expect(received).toEqual({
      method: 'POST',
      url: '/api/gitquire/drafts/plan/threads',
      internal: true,
      person: 'alice',
      agent: true,
      body: { body: 'Hi' },
    });
  });
});
