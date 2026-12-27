import { titleRenameFor } from '../../gitquire/agent-page-names.ts';
import type { AgentIdentity } from '../agent-identity.ts';
import { agentIdentityFields, httpPost, requestFailureText } from './shared.ts';

export interface PagePath {
  docName: string;
  note?: string;
}

function firstNewDocName(renamed: unknown): string | undefined {
  if (!Array.isArray(renamed)) return undefined;
  const [entry]: unknown[] = renamed;
  if (entry === null || typeof entry !== 'object' || !('toDocName' in entry)) return undefined;
  return typeof entry.toDocName === 'string' ? entry.toDocName : undefined;
}

export async function followTitleWithFileName(args: {
  url: string;
  projectDir: string;
  docName: string;
  result: Awaited<ReturnType<typeof httpPost>>;
  identity: AgentIdentity | undefined;
}): Promise<PagePath> {
  const { url, projectDir, docName, result, identity } = args;
  if (!result.ok) return { docName };
  const wanted = titleRenameFor(projectDir, docName, result.titleChange);
  if (wanted === undefined) return { docName };
  const renamed = await httpPost(url, '/api/rename-path', {
    kind: 'file',
    ...wanted,
    keepTitle: true,
    ...agentIdentityFields(identity),
  });
  if (!renamed.ok) {
    return {
      docName,
      note: `The title changed, but the file keeps its path "${docName}": ${requestFailureText(renamed)}`,
    };
  }
  const now = firstNewDocName(renamed.renamed) ?? wanted.toPath;
  return {
    docName: now,
    note: `The file was renamed to match its new title: "${docName}" is now "${now}". Links to it were updated. Use the new path from now on.`,
  };
}
