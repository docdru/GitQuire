import type { IncomingMessage, ServerResponse } from 'node:http';
import type { GateLogger } from '../access-gate.ts';
import type { SleepOutcome, SyncNowOutcome } from '../front-door/wiki-processes.ts';
import { isSameOriginRequest, sendJson } from '../http-util.ts';
import {
  ADMIN_STATUS_PAGE,
  ADMIN_STATUS_SLEEP_FORM,
  ADMIN_STATUS_SYNC_FORM,
  type StatusEventKind,
} from './report.ts';

export const ACTION_BODY_LIMIT_BYTES = 2 * 1024;

const ACTION_RESULTS = [
  'slept',
  'refused',
  'not-running',
  'synced',
  'sync-refused',
  'asleep',
  'starting',
  'failed',
] as const;
type ActionResult = (typeof ACTION_RESULTS)[number];

export interface StatusAdmin {
  any: boolean;
  loginFor: (wikiKey: string) => string | undefined;
}

interface StatusActionsDeps {
  externalUrl: URL;
  processes: {
    sleep: (key: string) => Promise<SleepOutcome>;
    syncNow: (key: string) => Promise<SyncNowOutcome>;
  };
  record?: (kind: StatusEventKind, text: string, wiki?: string) => void;
  log?: GateLogger;
}

type StatusActions = (
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  admin: StatusAdmin,
) => boolean;

class BodyTooLargeError extends Error {}

async function readSmallForm(req: IncomingMessage): Promise<URLSearchParams> {
  const declared = Number(req.headers['content-length'] ?? '0');
  if (declared > ACTION_BODY_LIMIT_BYTES) throw new BodyTooLargeError();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    size += buffer.length;
    if (size > ACTION_BODY_LIMIT_BYTES) throw new BodyTooLargeError();
    chunks.push(buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

function notFound(res: ServerResponse): void {
  sendJson(res, 404, { error: 'wiki-address-required' });
}

function backToStatus(res: ServerResponse, result: ActionResult): void {
  res.writeHead(303, {
    Location: `${ADMIN_STATUS_PAGE}?done=${result}`,
    'Cache-Control': 'no-store',
  });
  res.end();
}

const SLEEP_TEXT: Record<SleepOutcome, string> = {
  slept: 'put the wiki to sleep',
  refused: 'asked to put the wiki to sleep; refused, people are connected or work is unpushed',
  'not-running': 'asked to put the wiki to sleep; it was not running',
};

const SYNC_TEXT: Record<SyncNowOutcome, string> = {
  synced: 'started a sync',
  refused: 'asked for a sync; the wiki has no sync running',
  asleep: 'asked for a sync; the wiki is asleep, so it was not woken',
  starting: 'asked for a sync; the wiki is still starting',
  failed: 'asked for a sync; the wiki did not answer',
};

export function createStatusActions(deps: StatusActionsDeps): StatusActions {
  async function act(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    admin: StatusAdmin,
  ): Promise<void> {
    let form: URLSearchParams;
    try {
      form = await readSmallForm(req);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        sendJson(res, 413, { error: 'body-too-large' });
        return;
      }
      throw err;
    }
    const key = form.get('wiki') ?? '';
    const login = key === '' ? undefined : admin.loginFor(key);
    if (login === undefined) {
      notFound(res);
      return;
    }
    if (path === ADMIN_STATUS_SLEEP_FORM) {
      const outcome = await deps.processes.sleep(key);
      deps.record?.('action', `${login} ${SLEEP_TEXT[outcome]}`, key);
      backToStatus(res, outcome);
      return;
    }
    const outcome = await deps.processes.syncNow(key);
    deps.record?.('action', `${login} ${SYNC_TEXT[outcome]}`, key);
    backToStatus(res, outcome === 'refused' ? 'sync-refused' : outcome);
  }

  return (req, res, path, admin) => {
    if (path !== ADMIN_STATUS_SLEEP_FORM && path !== ADMIN_STATUS_SYNC_FORM) return false;
    if (!admin.any) return false;
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method-not-allowed' });
      return true;
    }
    if (!isSameOriginRequest(req, deps.externalUrl)) {
      sendJson(res, 403, { error: 'cross-origin' });
      return true;
    }
    act(req, res, path, admin).catch((err: unknown) => {
      deps.log?.error({ err, path }, '[gitquire-door] admin status action failed');
      if (!res.headersSent) sendJson(res, 500, { error: 'front-door-error' });
      else if (!res.writableEnded) res.destroy();
    });
    return true;
  };
}
