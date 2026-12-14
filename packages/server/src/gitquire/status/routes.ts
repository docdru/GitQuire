import type { ServerResponse } from 'node:http';
import { sendHtmlDocument, sendJson } from '../http-util.ts';
import { renderStatusPage, reportForViewer, type StatusViewer } from './page.ts';
import { ADMIN_STATUS_API, ADMIN_STATUS_PAGE, type StatusReport } from './report.ts';

export const STATUS_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
};

export interface StatusAnswer {
  collect: () => Promise<StatusReport>;
  viewer: StatusViewer;
  now: number;
  done?: string;
  fail: (err: unknown) => void;
}

export function isStatusRoute(path: string, method: string | undefined): boolean {
  return (
    (path === ADMIN_STATUS_PAGE || path === ADMIN_STATUS_API) &&
    (method === 'GET' || method === 'HEAD')
  );
}

export function answerStatus(res: ServerResponse, path: string, input: StatusAnswer): void {
  input
    .collect()
    .then((report) => {
      const shown = reportForViewer(
        report,
        input.viewer.hosts.map((host) => host.key),
      );
      if (path === ADMIN_STATUS_API) sendJson(res, 200, shown, { ...STATUS_HEADERS });
      else
        sendHtmlDocument(res, 200, renderStatusPage(shown, input.viewer, input.now, input.done), {
          ...STATUS_HEADERS,
        });
    })
    .catch(input.fail);
}
