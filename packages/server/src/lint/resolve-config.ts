import type { LinterConfig } from '@gitquire/core';
import { resolveFrontmatterSchemas } from './frontmatter-schemas.ts';

export interface ResolveLinterConfigOptions {
  docName?: string;
  projectDir?: string;
  onProblem?: (problem: string) => void;
}

export function composeFrontmatterSchemasConfig(
  projectDir: string,
  config: LinterConfig,
  onProblem?: (problem: string) => void,
): LinterConfig {
  const slice = config.plugins.frontmatter;
  if (!slice.enabled || slice.schemas.length === 0) return config;
  const alreadyResolved = slice.schemas.every((entry) => entry.key !== undefined);
  if (alreadyResolved) return config;
  const { entries, problems } = resolveFrontmatterSchemas(projectDir, slice.schemas);
  if (onProblem) for (const problem of problems) onProblem(problem);
  return {
    ...config,
    plugins: {
      ...config.plugins,
      frontmatter: { ...slice, schemas: entries },
    },
  };
}

export function resolveEffectiveLinterConfig(
  contentDir: string,
  base: LinterConfig,
  opts: ResolveLinterConfigOptions = {},
): LinterConfig {
  return composeFrontmatterSchemasConfig(opts.projectDir ?? contentDir, base, opts.onProblem);
}
