import type { IncomingMessage, ServerResponse } from 'node:http';
import { pathOf, sendJson } from '../http-util.ts';
import { INTERNAL_REQUEST_HEADER, isInternalRequest } from '../internal-request.ts';
import { readProcRss } from './proc-rss.ts';
import { WIKI_STATUS_PATH, type WikiProcessStatus, WikiProcessStatusSchema } from './report.ts';
import { type SyncStatusSource, syncSummaryFromStatus } from './sync-summary.ts';

interface DraftsForStatus {
  openCount: () => number;
  running: () => string[];
  pid: (slug: string) => number | undefined;
  busyAnswers: () => number;
}

export interface WikiStatusDeps {
  drafts: DraftsForStatus | undefined;
  syncStatus: () => SyncStatusSource | null | undefined;
  ownRss?: () => number;
  readRss?: (pid: number) => number | undefined;
}

export function wikiProcessStatus(deps: WikiStatusDeps): WikiProcessStatus {
  const readRss = deps.readRss ?? readProcRss;
  const ownRss = deps.ownRss ?? (() => process.memoryUsage().rss);
  const running = deps.drafts?.running() ?? [];
  const draftRss = running.reduce((sum, slug) => {
    const pid = deps.drafts?.pid(slug);
    return sum + (pid === undefined ? 0 : (readRss(pid) ?? 0));
  }, 0);
  return {
    rssBytes: ownRss(),
    drafts: {
      open: deps.drafts?.openCount() ?? 0,
      running: running.length,
      rssBytes: draftRss,
    },
    sync: syncSummaryFromStatus(deps.syncStatus()),
    draftBusyAnswers: deps.drafts?.busyAnswers() ?? 0,
  };
}

function forwardedForSomeone(req: IncomingMessage): boolean {
  return Object.keys(req.headers).some((name) => {
    const lower = name.toLowerCase();
    return lower.startsWith('x-gitquire-') && lower !== INTERNAL_REQUEST_HEADER;
  });
}

export function createWikiStatusRoute(
  answer: () => WikiProcessStatus,
): (req: IncomingMessage, res: ServerResponse) => boolean {
  return (req, res) => {
    if (pathOf(req).path !== WIKI_STATUS_PATH) return false;
    if (!isInternalRequest(req) || forwardedForSomeone(req)) {
      sendJson(res, 403, { error: 'internal-only' });
      return true;
    }
    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'method-not-allowed' });
      return true;
    }
    let status: WikiProcessStatus;
    try {
      status = WikiProcessStatusSchema.parse(answer());
    } catch {
      sendJson(res, 500, { error: 'status-failed' });
      return true;
    }
    sendJson(res, 200, status);
    return true;
  };
}
