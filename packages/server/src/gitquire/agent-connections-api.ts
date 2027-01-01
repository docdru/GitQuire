import type { IncomingMessage, ServerResponse } from 'node:http';
import type { GateLogger, SessionUser } from './access-gate.ts';
import type { AgentTokenRecord, AgentTokenStore } from './agent-tokens.ts';
import { type AgentWikis, chooseWikis, type WikiChoice } from './agent-wikis.ts';
import { isSameOriginRequest, readJsonObject, sendJson } from './http-util.ts';

export interface AgentConnectionsApiDeps {
  apiPath: string;
  externalUrl: URL;
  store: AgentTokenStore;
  wikis: AgentWikis;
  sessionUser: (req: IncomingMessage) => SessionUser | undefined;
  log: GateLogger;
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? value
    : undefined;
}

function connectionView(record: AgentTokenRecord) {
  return {
    id: record.id,
    kind: record.kind,
    label: record.label,
    address: record.address ?? null,
    wikis: record.wikis ?? null,
    createdAt: record.createdAt,
    lastUsedAt: record.lastUsedAt ?? null,
    expiresAt: record.expiresAt,
  };
}

export function createAgentConnectionsApi(deps: AgentConnectionsApiDeps) {
  async function sendList(res: ServerResponse, user: SessionUser): Promise<void> {
    sendJson(res, 200, {
      wikis: await deps.wikis.openTo(user),
      connections: deps.store.list(user.id).map(connectionView),
    });
  }

  function choiceIn(
    body: Record<string, unknown>,
    previous: WikiChoice,
  ): { choice: WikiChoice } | 'none-chosen' | 'invalid' {
    if (body.wikis === null) return { choice: undefined };
    const ticked = strings(body.wikis);
    const shown = strings(body.shown);
    if (ticked === undefined || shown === undefined) return 'invalid';
    return chooseWikis({ ticked, shown }, previous, deps.wikis.exists);
  }

  async function answer(
    req: IncomingMessage,
    res: ServerResponse,
    user: SessionUser,
    id: string | undefined,
  ): Promise<void> {
    if (id === undefined) {
      if (req.method === 'GET') await sendList(res, user);
      else sendJson(res, 405, { error: 'method-not-allowed' });
      return;
    }
    if (req.method !== 'PUT' && req.method !== 'DELETE') {
      sendJson(res, 405, { error: 'method-not-allowed' });
      return;
    }
    const body = req.method === 'PUT' ? await readJsonObject(req) : {};
    const record = deps.store.list(user.id).find((own) => own.id === id);
    if (record === undefined) {
      sendJson(res, 404, { error: 'connection-gone' });
      return;
    }
    if (req.method === 'DELETE') {
      deps.store.revoke(id, { ownerId: user.id });
      await sendList(res, user);
      return;
    }
    const read = body === undefined ? 'invalid' : choiceIn(body, record.wikis);
    if (read === 'invalid' || read === 'none-chosen') {
      sendJson(res, 400, { error: read === 'invalid' ? 'bad-request' : read });
      return;
    }
    deps.store.setWikis(id, user.id, read.choice);
    await sendList(res, user);
  }

  function handle(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (path !== deps.apiPath && !path.startsWith(`${deps.apiPath}/`)) return false;
    const user = deps.sessionUser(req);
    if (user === undefined) {
      sendJson(res, 401, { error: 'not-signed-in' });
      return true;
    }
    if (req.method !== 'GET' && !isSameOriginRequest(req, deps.externalUrl)) {
      sendJson(res, 403, { error: 'cross-origin' });
      return true;
    }
    const id = path === deps.apiPath ? undefined : path.slice(deps.apiPath.length + 1);
    answer(req, res, user, id).catch((err: unknown) => {
      deps.log.error({ err }, '[gitquire-agents] connections request failed');
      if (!res.headersSent) sendJson(res, 500, { error: 'server-error' });
      else if (!res.writableEnded) res.end();
    });
    return true;
  }

  return { handle };
}
