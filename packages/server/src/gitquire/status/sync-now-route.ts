import type { IncomingMessage, ServerResponse } from 'node:http';
import { pathOf, sendJson } from '../http-util.ts';
import { isDirectInternalRequest } from '../internal-request.ts';
import { WIKI_SYNC_NOW_PATH } from './report.ts';

export function createSyncNowRoute(
  startSync: () => boolean,
): (req: IncomingMessage, res: ServerResponse) => boolean {
  return (req, res) => {
    if (pathOf(req).path !== WIKI_SYNC_NOW_PATH) return false;
    if (!isDirectInternalRequest(req)) {
      sendJson(res, 403, { error: 'internal-only' });
      return true;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method-not-allowed' });
      return true;
    }
    let started = false;
    try {
      started = startSync();
    } catch {
      started = false;
    }
    sendJson(res, 200, { started });
    return true;
  };
}
