import { createReadStream, realpathSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { isWithinContentDir } from '../../content-path.ts';
import { resolvesIntoPrivateState } from '../../fs-safety.ts';
import { isValidRelativeContentPath } from '../../relative-content-path.ts';
import type { ScanFilter } from '../page-scan.ts';
import { isPdfFileName } from '../upload-limit.ts';
import type { PdfDerived, ThumbnailSize } from './pdf-derived.ts';

export const PDF_API = '/api/gitquire/pdf';

export interface PdfRouteDeps {
  contentDir: string;
  derived: () => PdfDerived;
  contentFilter?: () => ScanFilter | undefined;
}

export type ResolvedPdf =
  | { ok: true; absolute: string; path: string }
  | { ok: false; status: 400 | 404 };

export function resolveWikiPdf(
  contentDir: string,
  requested: string | null,
  filter?: ScanFilter,
): ResolvedPdf {
  if (requested === null) return { ok: false, status: 400 };
  const path = requested.replace(/^\/+/, '');
  if (!isValidRelativeContentPath(path) || !isPdfFileName(path)) return { ok: false, status: 400 };
  const first = path.split('/')[0];
  if (first === '.git' || first === '.gitquire') return { ok: false, status: 404 };
  if (filter?.isExcluded(path) === true) return { ok: false, status: 404 };
  try {
    const root = realpathSync(resolve(contentDir));
    const literal = join(root, path);
    const canonical = realpathSync(literal);
    if (!isWithinContentDir(canonical, root)) return { ok: false, status: 404 };
    if (resolvesIntoPrivateState(literal, canonical, root)) {
      return { ok: false, status: 404 };
    }
    if (!statSync(canonical).isFile()) return { ok: false, status: 404 };
    return { ok: true, absolute: canonical, path };
  } catch {
    return { ok: false, status: 404 };
  }
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function etagMatches(req: IncomingMessage, etag: string): boolean {
  const header = req.headers['if-none-match'];
  if (header === undefined) return false;
  return header
    .split(',')
    .map((part) => part.trim())
    .includes(etag);
}

export function createPdfRoutes(deps: PdfRouteDeps) {
  async function handleFacts(res: ServerResponse, url: URL): Promise<void> {
    const found = resolveWikiPdf(
      deps.contentDir,
      url.searchParams.get('path'),
      deps.contentFilter?.(),
    );
    if (!found.ok) {
      sendJson(res, found.status, { error: found.status === 400 ? 'invalid-path' : 'not-found' });
      return;
    }
    const facts = await deps.derived().facts(found.absolute);
    sendJson(res, 200, { path: found.path, ...facts });
  }

  async function handleThumbnail(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    const found = resolveWikiPdf(
      deps.contentDir,
      url.searchParams.get('path'),
      deps.contentFilter?.(),
    );
    if (!found.ok) {
      sendJson(res, found.status, { error: found.status === 400 ? 'invalid-path' : 'not-found' });
      return;
    }
    const size: ThumbnailSize = url.searchParams.get('size') === 'large' ? 'large' : 'small';
    const derived = deps.derived();
    const { hash } = await derived.blobHash(found.absolute);
    const etag = `"${hash}-${size}"`;
    if (etagMatches(req, etag)) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': 'private, no-cache' });
      res.end();
      return;
    }
    const file = await derived.thumbnail(found.absolute, size);
    if (file === null) {
      sendJson(res, 404, { error: 'no-thumbnail' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': String(statSync(file).size),
      'Cache-Control': 'private, no-cache',
      ETag: etag,
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    createReadStream(file).pipe(res);
  }

  return {
    async route(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
      const method = req.method ?? 'GET';
      if (method !== 'GET' && method !== 'HEAD') return false;
      const url = new URL(req.url ?? '/', 'http://gitquire.invalid');
      if (path === `${PDF_API}/facts`) {
        await handleFacts(res, url);
        return true;
      }
      if (path === `${PDF_API}/thumbnail`) {
        await handleThumbnail(req, res, url);
        return true;
      }
      return false;
    },
  };
}
