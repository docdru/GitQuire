import { readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { isManagedArtifactDocName } from '@gitquire/core';
import type { NamingRule } from '@gitquire/core/gitquire/naming';
import { headingNameOf } from '@gitquire/core/gitquire/page-title';
import { formatRenameSubject } from '@gitquire/core/shadow-repo-layout';
import { z } from 'zod';
import { isConfigDoc, isSystemDoc } from '../cc1-broadcast.ts';
import { DocInConflictError, respondDocInConflict } from '../conflict-errors.ts';
import { getDocExtension, stripDocExtension } from '../doc-extensions.ts';
import { extractActorIdentity } from '../extract-actor-identity.ts';
import type { FileIndexEntry } from '../file-watcher.ts';
import { projectNamingRule } from '../gitquire/naming.ts';
import { mayChangeWikiSettings } from '../gitquire/settings-admin.ts';
import {
  type TitledPage,
  type TitleRenameProposal,
  titleRenamesIn,
} from '../gitquire/title-renames.ts';
import { type ApiRouteGroup, createApiRouteGroup } from './api-pipeline.ts';
import { errorResponse } from './error-response.ts';
import type { FileOpsRouteDeps } from './file-ops-routes.ts';
import { withValidation } from './request-validation.ts';
import { successResponse } from './success-response.ts';

const READ_AT_ONCE = 64;
const MAX_RENAMES = 20_000;
const MAX_BODY_BYTES = 16 * 1024 * 1024;

const RenameSchema = z.object({ from: z.string().min(1), to: z.string().min(1) });
const EmptySchema = z.object({}).loose();
const ApplySchema = z.object({ renames: z.array(RenameSchema).min(1).max(MAX_RENAMES) }).loose();
const PreviewResponseSchema = z.object({
  renames: z.array(
    RenameSchema.extend({ taken: z.string().optional(), differs: z.boolean().optional() }),
  ),
});
const ApplyResponseSchema = z.object({
  renamed: z.array(RenameSchema),
  skipped: z.array(z.string()),
  linkedPages: z.number().int().min(0),
});

export interface TitleRenameRouteDeps
  extends Pick<
    FileOpsRouteDeps,
    | '_performManagedRenameForDocs'
    | 'attributeRenameWriteToActor'
    | 'commitOkArtifactWrite'
    | 'conflicts'
    | 'getPrincipal'
    | 'toManagedRenamePublicError'
    | 'contentDir'
    | 'projectDir'
  > {
  getFileIndex: () => ReadonlyMap<string, FileIndexEntry>;
  isExcluded: (docName: string) => boolean;
}

function refusedForMembers(req: IncomingMessage, res: ServerResponse, handler: string): boolean {
  if (mayChangeWikiSettings(req)) return false;
  errorResponse(
    res,
    403,
    'urn:ok:error:invalid-request',
    'Only wiki admins can rename all pages to match their titles.',
    { handler },
  );
  return true;
}

export function createTitleRenameRoutes(deps: TitleRenameRouteDeps): ApiRouteGroup {
  const { contentDir, projectDir, conflicts, getPrincipal, getFileIndex, isExcluded } = deps;

  function listPages(): string[] {
    return [...getFileIndex()]
      .filter(
        ([docName, entry]) =>
          entry.kind !== 'file' &&
          !isSystemDoc(docName) &&
          !isConfigDoc(docName) &&
          !isManagedArtifactDocName(docName) &&
          !docName.split('/').some((segment) => segment.startsWith('.')) &&
          !isExcluded(docName),
      )
      .map(([docName]) => `${docName}${getDocExtension(docName)}`);
  }

  async function readTitle(path: string, rule: NamingRule): Promise<TitledPage | undefined> {
    try {
      const content = await readFile(join(contentDir, path), 'utf8');
      const named = headingNameOf(content, path, rule);
      return named === undefined ? undefined : { path, ...named };
    } catch {
      return undefined;
    }
  }

  async function isOccupied({ from, to }: TitleRenameProposal): Promise<boolean> {
    const target = await stat(join(contentDir, to)).catch(() => undefined);
    if (target === undefined) return false;
    const source = await stat(join(contentDir, from)).catch(() => undefined);
    if (source === undefined) return true;
    return source.ino !== target.ino;
  }

  async function proposals(): Promise<TitleRenameProposal[]> {
    const paths = listPages();
    const rule = projectNamingRule(projectDir);
    const titled: TitledPage[] = [];
    for (let offset = 0; offset < paths.length; offset += READ_AT_ONCE) {
      const read = await Promise.all(
        paths.slice(offset, offset + READ_AT_ONCE).map((path) => readTitle(path, rule)),
      );
      for (const page of read) if (page !== undefined) titled.push(page);
    }
    const found = titleRenamesIn(titled, paths, rule);
    const checked: TitleRenameProposal[] = [];
    for (const proposal of found) {
      const occupied = proposal.taken === undefined && (await isOccupied(proposal));
      checked.push(occupied ? { ...proposal, taken: proposal.to } : proposal);
    }
    return checked;
  }

  const handleTitleRenamesPreview = withValidation(
    EmptySchema,
    async (req, res) => {
      const handler = 'title-renames';
      if (refusedForMembers(req, res, handler)) return;
      try {
        const renames = await proposals();
        successResponse(res, 200, PreviewResponseSchema, { renames }, { handler });
      } catch (err) {
        errorResponse(
          res,
          500,
          'urn:ok:error:internal-server-error',
          'Could not list the pages to rename.',
          { handler, cause: err },
        );
      }
    },
    { handler: 'title-renames', method: 'GET', skipBodyParse: true },
  );

  const handleTitleRenamesApply = withValidation(
    ApplySchema,
    async (req, res, body) => {
      const handler = 'title-renames-apply';
      if (refusedForMembers(req, res, handler)) return;
      const current = new Map((await proposals()).map((proposal) => [proposal.from, proposal]));
      const skipped: string[] = [];
      const moves = new Map<string, string>();
      for (const { from, to } of body.renames) {
        const proposal = current.get(from);
        const blocked =
          proposal === undefined ||
          proposal.to !== to ||
          proposal.taken !== undefined ||
          conflicts.findByDocName(stripDocExtension(from)) !== undefined;
        if (blocked) skipped.push(from);
        else moves.set(from, to);
      }
      const accepted = [...moves].map(([fromPath, toPath]) => ({ fromPath, toPath }));
      const [first] = accepted;
      if (first === undefined) {
        const nothing = { renamed: [], skipped, linkedPages: 0 };
        successResponse(res, 200, ApplyResponseSchema, nothing, { handler });
        return;
      }
      const summary = `Renamed ${accepted.length} ${accepted.length === 1 ? 'page' : 'pages'} to match their titles`;
      const actor = extractActorIdentity({ ...body, summary }, getPrincipal);
      if (actor.kind === 'invalid-summary') {
        errorResponse(res, 400, 'urn:ok:error:invalid-request', 'Summary must be a string.', {
          handler,
        });
        return;
      }
      try {
        const result = await deps._performManagedRenameForDocs(
          first.fromPath,
          first.toPath,
          'file',
          {
            moves: accepted,
            ...(actor.kind === 'agent' || actor.kind === 'principal'
              ? {
                  actor: {
                    writerId: actor.writerId,
                    displayName: actor.displayName,
                    colorSeed: actor.colorSeed,
                    actorMetadata: actor.actor,
                  },
                }
              : {}),
          },
        );
        deps.attributeRenameWriteToActor(
          actor,
          summary,
          result.renamed.map(({ fromDocName, toDocName }) => ({
            docName: toDocName,
            subject: formatRenameSubject(fromDocName, toDocName),
          })),
          { context: handler },
        );
        void deps.commitOkArtifactWrite(handler);
        successResponse(
          res,
          200,
          ApplyResponseSchema,
          {
            renamed: accepted.map(({ fromPath, toPath }) => ({ from: fromPath, to: toPath })),
            skipped,
            linkedPages: result.rewrittenDocs.length,
          },
          { handler },
        );
      } catch (err) {
        if (err instanceof DocInConflictError) {
          respondDocInConflict(res, err, handler, conflicts.findByFile(err.file));
          return;
        }
        const { status, type, error } = deps.toManagedRenamePublicError(err);
        errorResponse(res, status, type, error, { handler, cause: err });
      }
    },
    { handler: 'title-renames-apply', method: 'POST', maxBodyBytes: MAX_BODY_BYTES },
  );

  return createApiRouteGroup(
    {
      '/api/title-renames': handleTitleRenamesPreview,
      '/api/title-renames/apply': handleTitleRenamesApply,
    },
    { mutating: ['/api/title-renames/apply'] },
  );
}
