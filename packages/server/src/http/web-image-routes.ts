import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isManagedArtifactDocName } from '@gitquire/core';
import { z } from 'zod';
import { isConfigDoc, isSystemDoc } from '../cc1-broadcast.ts';
import { DocInConflictError, respondDocInConflict } from '../conflict-errors.ts';
import { getDocExtension } from '../doc-extensions.ts';
import { extractActorIdentity } from '../extract-actor-identity.ts';
import type { FileIndexEntry } from '../file-watcher.ts';
import { uploadLimit } from '../gitquire/upload-limit.ts';
import {
  downloadWebImage,
  type WebImageFailure,
  type WebImageResult,
} from '../gitquire/web-image-download.ts';
import { webImageAddress, webImageFileName, webImagesIn } from '../gitquire/web-images.ts';
import { mintTempUploadPath } from '../upload-streaming.ts';
import { type ApiRouteGroup, createApiRouteGroup } from './api-pipeline.ts';
import { errorResponse } from './error-response.ts';
import type { FileOpsRouteDeps, ManagedRenameRewrittenDoc } from './file-ops-routes.ts';
import { withValidation } from './request-validation.ts';
import { successResponse } from './success-response.ts';

const HANDLER = 'download-images';
const DOWNLOADS_AT_ONCE = 4;
const IMAGE_TIMEOUT_MS = 20_000;
const RUN_TIMEOUT_MS = 90_000;

const MAX_REQUESTED_IMAGES = 5000;

const RequestSchema = z
  .object({
    docName: z.string().min(1),
    urls: z.array(z.string()).max(MAX_REQUESTED_IMAGES).optional(),
  })
  .loose();
const ResponseSchema = z.object({
  found: z.number().int().min(0),
  downloaded: z.number().int().min(0),
  failed: z.array(z.object({ url: z.string(), reason: z.string() })),
});

type RunFailure = WebImageFailure | 'not-saved' | 'out-of-time';

export interface WebImageRouteDeps
  extends Pick<
    FileOpsRouteDeps,
    | 'assetService'
    | 'attributeRenameWriteToActor'
    | 'commitOkArtifactWrite'
    | 'conflicts'
    | 'contentDir'
    | 'getPrincipal'
    | 'invalidateReferencedAssetsCache'
    | 'log'
    | 'projectDir'
    | 'takeInPaths'
    | 'toManagedRenamePublicError'
  > {
  getFileIndex: () => ReadonlyMap<string, FileIndexEntry>;
  readCurrentDocumentContent: (docName: string) => string | null;
  _replaceImageUrls: (
    docName: string,
    paths: ReadonlyMap<string, string>,
  ) => Promise<ManagedRenameRewrittenDoc[]>;
  download?: (url: string, maxBytes: number, signal: AbortSignal) => Promise<WebImageResult>;
}

export function createWebImageRoutes(deps: WebImageRouteDeps): ApiRouteGroup {
  const { assetService, conflicts, contentDir, log, projectDir } = deps;
  const download =
    deps.download ?? ((url, maxBytes, signal) => downloadWebImage(url, { maxBytes, signal }));

  async function saveImage(
    url: string,
    parentDocName: string,
    run: AbortSignal,
  ): Promise<{ path: string } | { reason: RunFailure }> {
    const signal = AbortSignal.any([run, AbortSignal.timeout(IMAGE_TIMEOUT_MS)]);
    const result = await download(url, uploadLimit().bytes, signal);
    if (!result.ok) {
      if (result.cause !== undefined) {
        log.warn({ err: result.cause }, '[download-images] could not download an image');
      }
      return { reason: run.aborted ? 'out-of-time' : result.reason };
    }
    const { bytes, extension, sha } = result.image;
    try {
      const tempPath = mintTempUploadPath(projectDir ?? contentDir);
      await writeFile(tempPath, bytes);
      const stored = await assetService.storeUpload({
        tempPath,
        sha,
        byteLength: bytes.length,
        filename: webImageFileName(url, extension),
        parentDocName,
        placement: undefined,
      });
      if (stored.ok) return { path: stored.path };
      log.warn({ kind: stored.kind }, '[download-images] could not store an image');
    } catch (err) {
      log.warn({ err }, '[download-images] could not store an image');
    }
    return { reason: 'not-saved' };
  }

  const handleDownloadImages = withValidation(
    RequestSchema,
    async (_req, res, body) => {
      const { docName } = body;
      const actor = extractActorIdentity(body, deps.getPrincipal);
      if (actor.kind === 'invalid-summary') {
        errorResponse(res, 400, 'urn:ok:error:invalid-request', 'Summary must be a string.', {
          handler: HANDLER,
        });
        return;
      }
      if (isSystemDoc(docName) || isConfigDoc(docName) || isManagedArtifactDocName(docName)) {
        errorResponse(res, 400, 'urn:ok:error:reserved-doc-name', 'This is not a wiki page.', {
          handler: HANDLER,
        });
        return;
      }
      const page = deps.getFileIndex().get(docName);
      const markdown =
        page === undefined || page.kind === 'file'
          ? null
          : deps.readCurrentDocumentContent(docName);
      if (markdown === null) {
        errorResponse(res, 404, 'urn:ok:error:doc-not-found', 'Page not found.', {
          handler: HANDLER,
        });
        return;
      }
      const conflict = conflicts.findByDocName(docName);
      if (conflict !== undefined) {
        const refused = new DocInConflictError({ file: conflict.file });
        respondDocInConflict(res, refused, HANDLER, conflict);
        return;
      }

      const wanted = body.urls && new Set(body.urls.map(webImageAddress));
      const urls = [...new Set(webImagesIn(markdown).map(({ url }) => url))].filter(
        (url) => wanted === undefined || wanted.has(url),
      );
      const parentDocName = `${docName}${getDocExtension(docName)}`;
      const run = AbortSignal.timeout(RUN_TIMEOUT_MS);
      const paths = new Map<string, string>();
      const failed: Array<{ url: string; reason: RunFailure }> = [];
      const waiting = [...urls];
      await Promise.all(
        Array.from({ length: DOWNLOADS_AT_ONCE }, async () => {
          for (let url = waiting.shift(); url !== undefined; url = waiting.shift()) {
            const saved = await saveImage(url, parentDocName, run);
            if ('path' in saved) paths.set(url, saved.path);
            else failed.push({ url, reason: saved.reason });
          }
        }),
      );

      try {
        if (paths.size > 0) {
          await deps.takeInPaths?.([...paths.values()].map((path) => join(contentDir, path)));
          deps.invalidateReferencedAssetsCache();
          const rewritten = await deps._replaceImageUrls(docName, paths);
          const subject = `Downloaded ${paths.size} ${paths.size === 1 ? 'image' : 'images'} in ${docName}`;
          deps.attributeRenameWriteToActor(
            actor,
            subject,
            rewritten.map((entry) => ({ docName: entry.docName, subject })),
            { context: HANDLER },
          );
          void deps.commitOkArtifactWrite(HANDLER);
        }
        log.info(
          { found: urls.length, downloaded: paths.size, reasons: failed.map((f) => f.reason) },
          '[download-images] done',
        );
        successResponse(
          res,
          200,
          ResponseSchema,
          { found: urls.length, downloaded: paths.size, failed },
          { handler: HANDLER },
        );
      } catch (err) {
        if (err instanceof DocInConflictError) {
          respondDocInConflict(res, err, HANDLER, conflicts.findByFile(err.file));
          return;
        }
        const { status, type, error } = deps.toManagedRenamePublicError(err);
        errorResponse(res, status, type, error, { handler: HANDLER, cause: err });
      }
    },
    { handler: HANDLER, method: 'POST' },
  );

  return createApiRouteGroup(
    { '/api/download-images': handleDownloadImages },
    { mutating: ['/api/download-images'] },
  );
}
