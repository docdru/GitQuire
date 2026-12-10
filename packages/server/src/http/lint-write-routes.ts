import { resolve } from 'node:path';
import {
  DEFAULT_LINTER_CONFIG,
  FrontmatterSchemaWriteRequestSchema,
  LintConfigResponseSchema,
  type LinterConfig,
} from '@gitquire/core';
import {
  createEmptyFrontmatterSchemaFile,
  deleteFrontmatterSchemaFile,
  removeFrontmatterSchemaField,
  renameFrontmatterSchemaField,
  type WriteFrontmatterSchemaResult,
  writeFrontmatterSchemaField,
} from '../lint/frontmatter-schema-write.ts';
import { composeFrontmatterSchemasConfig } from '../lint/resolve-config.ts';
import { type ApiRouteGroup, createApiRouteGroup } from './api-pipeline.ts';
import { errorResponse } from './error-response.ts';
import { withValidation } from './request-validation.ts';
import { successResponse } from './success-response.ts';

export interface LintWriteRouteDeps {
  contentDir: string;
  projectDir: string | undefined;
  signalLintConfigChanged: () => void;
  getLinterBaseConfig: (() => LinterConfig) | undefined;
  unmatchedGlobProblems: (effective: LinterConfig) => string[];
  signalChannel: ((channel: 'files' | 'lint-config' | 'comments') => void) | undefined;
}

export function createLintWriteRoutes(deps: LintWriteRouteDeps): ApiRouteGroup {
  const {
    contentDir,
    projectDir,
    signalLintConfigChanged,
    getLinterBaseConfig,
    unmatchedGlobProblems,
    signalChannel,
  } = deps;

  const handleWriteFrontmatterSchema = withValidation(
    FrontmatterSchemaWriteRequestSchema,
    async (_req, res, body) => {
      let writeResult: WriteFrontmatterSchemaResult;
      try {
        const root = resolve(projectDir ?? contentDir);
        const parentPath = body.parentPath ?? [];
        writeResult = body.delete
          ? deleteFrontmatterSchemaFile(root, body.file)
          : body.field !== undefined && body.removeField
            ? removeFrontmatterSchemaField(root, body.file, body.field, parentPath)
            : body.field !== undefined && body.renameTo !== undefined
              ? renameFrontmatterSchemaField(root, body.file, body.field, body.renameTo, parentPath)
              : body.field !== undefined && body.constraint !== undefined
                ? writeFrontmatterSchemaField(
                    root,
                    body.file,
                    body.field,
                    body.constraint,
                    parentPath,
                  )
                : createEmptyFrontmatterSchemaFile(root, body.file);
      } catch (e) {
        errorResponse(
          res,
          500,
          'urn:ok:error:internal-server-error',
          'Failed to write the frontmatter schema.',
          { handler: 'frontmatter-schema', cause: e },
        );
        return;
      }
      if (writeResult.action === 'refused') {
        errorResponse(
          res,
          409,
          'urn:ok:error:config-not-writable',
          `The frontmatter schema (${writeResult.file}) was not written: ${writeResult.reason}.`,
          { handler: 'frontmatter-schema' },
        );
        return;
      }
      if (writeResult.action === 'created' || writeResult.action === 'deleted') {
        signalChannel?.('files');
      }
      signalLintConfigChanged();
      try {
        const base = getLinterBaseConfig?.() ?? DEFAULT_LINTER_CONFIG;
        const configProblems: string[] = [];
        const effective = composeFrontmatterSchemasConfig(
          projectDir ?? contentDir,
          base,
          (problem) => configProblems.push(problem),
        );
        configProblems.push(...unmatchedGlobProblems(effective));
        successResponse(
          res,
          200,
          LintConfigResponseSchema,
          { effective, configProblems },
          { handler: 'frontmatter-schema' },
        );
      } catch (e) {
        errorResponse(
          res,
          500,
          'urn:ok:error:internal-server-error',
          'The schema was saved, but the effective config could not be re-read.',
          { handler: 'frontmatter-schema', cause: e },
        );
      }
    },
    { handler: 'frontmatter-schema', method: 'POST' },
  );

  return createApiRouteGroup(
    {
      '/api/lint/frontmatter-schema': handleWriteFrontmatterSchema,
    },
    {
      mutating: ['/api/lint/frontmatter-schema'],
    },
  );
}
