import { type Stats, statSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { createAppShellPolicies } from '@gitquire/core/server';
import { getLogger } from '../logger.ts';

const PRECOMPRESSED_SUFFIX = /\.(?:gz|br)$/;

export function createShellHeaderSetter(distDir: string) {
  const policyFor = createAppShellPolicies(distDir, ({ err, root, file }, message) =>
    getLogger('shell-csp').warn({ err, root, file }, message),
  );
  return (res: ServerResponse, _pathname: string, stats: Stats, file: string): void => {
    const source = file.replace(PRECOMPRESSED_SUFFIX, '');
    let sourceStats: Pick<Stats, 'size' | 'mtimeMs'> = stats;
    if (source !== file) {
      try {
        sourceStats = statSync(source);
      } catch {
        sourceStats = stats;
      }
    }
    const policy = policyFor({ file: source, stats: sourceStats });
    if (policy !== undefined) res.setHeader('Content-Security-Policy', policy);
  };
}
