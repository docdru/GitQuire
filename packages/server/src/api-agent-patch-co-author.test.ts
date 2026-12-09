import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Hocuspocus } from '@hocuspocus/server';
import { afterEach, describe, expect, test } from 'vitest';
import {
  AGENT_WRITE_ORIGIN,
  AgentSessionManager,
  applyAgentMarkdownWrite,
} from './agent-sessions.ts';
import { createApiExtension } from './api-extension.test-helper.ts';
import { principalFromUser, type SessionUser } from './gitquire/access-gate.ts';
import { BOARD_CLIENT_NAME } from './gitquire/board-identity.ts';
import { internalRequestHeaders } from './gitquire/internal-request.ts';
import {
  attributeEdit,
  rememberPrincipal,
  resetPrincipalDirectory,
  setSessionPrincipalResolver,
  takeCommitAuthors,
} from './gitquire/principal-directory.ts';
import {
  encodeProxiedUser,
  PROXIED_CO_AUTHOR_HEADER,
  PROXIED_PRINCIPAL_HEADER,
  proxiedUser,
} from './gitquire/request-person.ts';

const ALICE: SessionUser = { id: 42, login: 'alice', name: 'Alice A', avatarUrl: '' };
const BOB: SessionUser = { id: 43, login: 'bob', name: 'Bob B', avatarUrl: '' };

afterEach(() => resetPrincipalDirectory());

async function patch(clientName: string): Promise<{ status: number; text: string }> {
  const projectDir = mkdtempSync(join(tmpdir(), 'gq-co-author-'));
  const contentDir = join(projectDir, 'content');
  mkdirSync(contentDir, { recursive: true });
  const hocuspocus = new Hocuspocus({ quiet: true });
  const sessionManager = new AgentSessionManager(hocuspocus);
  try {
    const session = await sessionManager.getSession('plan');
    session.dc.document.transact(() => {
      applyAgentMarkdownWrite(session.dc.document, '# Plan\n\nOld words.\n', 'replace');
    }, AGENT_WRITE_ORIGIN);
    const ext = createApiExtension({
      hocuspocus,
      sessionManager,
      contentDir,
      getFileIndex: () => new Map(),
    });
    const req = Readable.from(
      Buffer.from(
        JSON.stringify({ docName: 'plan', find: 'Old', replace: 'New', offset: 8, clientName }),
      ),
    ) as unknown as IncomingMessage;
    req.method = 'POST';
    req.url = '/api/agent-patch';
    req.headers = {
      host: 'localhost',
      'content-type': 'application/json',
      ...internalRequestHeaders(),
      [PROXIED_PRINCIPAL_HEADER]: encodeProxiedUser(ALICE),
      [PROXIED_CO_AUTHOR_HEADER]: encodeProxiedUser(BOB),
    };
    let status = 0;
    const res = {
      writeHead(code: number) {
        status = code;
      },
      end() {},
    } as unknown as ServerResponse;
    await (
      ext as {
        onRequest: (ctx: { request: IncomingMessage; response: ServerResponse }) => Promise<void>;
      }
    ).onRequest({ request: req, response: res });
    return { status, text: session.dc.document.getText('source').toString() };
  } finally {
    await sessionManager.closeAll();
    rmSync(projectDir, { recursive: true, force: true });
  }
}

describe('a board patch with a co-author', () => {
  test('applies the edit and credits the co-author on the next commit', async () => {
    setSessionPrincipalResolver((req) => {
      const user = proxiedUser(req);
      return user === undefined ? undefined : principalFromUser(user);
    });
    const outcome = await patch(BOARD_CLIENT_NAME);
    expect(outcome.status).toBe(200);
    expect(outcome.text).toContain('New words.');
    attributeEdit(principalFromUser(ALICE).id);
    expect(takeCommitAuthors()).toEqual([principalFromUser(ALICE), principalFromUser(BOB)]);
  });

  test('ignores the co-author on writes that are not board writes', async () => {
    setSessionPrincipalResolver((req) => {
      const user = proxiedUser(req);
      return user === undefined ? undefined : principalFromUser(user);
    });
    await patch('claude-code');
    rememberPrincipal(principalFromUser(ALICE));
    attributeEdit(principalFromUser(ALICE).id);
    expect(takeCommitAuthors()).toEqual([principalFromUser(ALICE)]);
  });
});
