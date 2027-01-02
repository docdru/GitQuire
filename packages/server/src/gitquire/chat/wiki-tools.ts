import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { targetPaths } from '../../mcp/tools/target-paths.ts';
import type { SessionUser } from '../access-gate.ts';
import { EDITS_HEADER, type EditTarget } from '../drafts/model.ts';
import { internalRequestHeaders } from '../internal-request.ts';
import { encodeProxiedUser, PROXIED_PRINCIPAL_HEADER } from '../request-person.ts';
import type { ToolSpec } from './providers.ts';

const WIKI_TOOL_NAMES = [
  'search',
  'exec',
  'links',
  'history',
  'write',
  'edit',
  'move',
  'delete',
  'palette',
] as const;

const WORKSPACE_TOOL = 'workspace';

const ALLOWED_ARGUMENTS: Readonly<Record<string, ReadonlySet<string>>> = {
  write: new Set(['document', 'documents', 'folder', 'summary']),
  edit: new Set(['document', 'folder', 'summary']),
  move: new Set(['from', 'to', 'summary']),
  delete: new Set(['document']),
  exec: new Set(['command']),
};
const PAGES_ONLY_TOOLS: ReadonlySet<string> = new Set(['delete']);
const CHAT_DESCRIPTIONS: Readonly<Record<string, string>> = {
  delete:
    "Delete one page, or several with an array of paths. Links to a deleted page stay behind and point nowhere, so call links({kind:'backlinks',document}) before deleting.",
};
const HIDDEN_PATH_RE = /(^|[\s/'"=(|:])\.(?!\.?(?:[\s/'"|)]|$))/;
const MAX_TOOL_OUTPUT_CHARS = 20_000;

interface WikiToolResult {
  output: string;
  isError: boolean;
}

export interface WikiTools {
  specs: readonly ToolSpec[];
  workspace?: string;
  call(name: string, input: Record<string, unknown>): Promise<WikiToolResult>;
  close(): Promise<void>;
}

export type OpenWikiTools = (
  user: SessionUser,
  port: number,
  signal?: AbortSignal,
  edits?: EditTarget,
) => Promise<WikiTools>;

export function pagePaths(document: unknown): string[] {
  const value =
    typeof document === 'object' && document !== null && !Array.isArray(document)
      ? (document as { path?: unknown }).path
      : document;
  const paths = typeof value === 'string' ? targetPaths(value) : value;
  return (Array.isArray(paths) ? paths : [paths]).filter(
    (path): path is string => typeof path === 'string',
  );
}

function isHiddenPath(path: string): boolean {
  return path.split(/[\\/]/).some((segment) => segment.trim().startsWith('.'));
}

export function refusedArguments(name: string, input: Record<string, unknown>): string | undefined {
  const allowed = ALLOWED_ARGUMENTS[name];
  if (allowed !== undefined) {
    const refused = Object.keys(input).filter((key) => !allowed.has(key));
    if (refused.length > 0) {
      const targets = PAGES_ONLY_TOOLS.has(name) ? 'pages' : 'pages and folders';
      return `In this chat, ${name} only works on ${targets} (not ${refused.join(', ')}).`;
    }
  }
  if (name === 'exec' && typeof input.command === 'string' && HIDDEN_PATH_RE.test(input.command)) {
    return 'In this chat, exec cannot look into hidden folders such as .gitquire or .git.';
  }
  if (name === 'delete' && pagePaths(input.document).some(isHiddenPath)) {
    return 'In this chat, delete cannot touch hidden folders such as .gitquire or .git. Nothing was deleted.';
  }
  return undefined;
}

export function truncateOutput(text: string): string {
  if (text.length <= MAX_TOOL_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…(output shortened: ${text.length - MAX_TOOL_OUTPUT_CHARS} more characters)`;
}

function resultText(result: unknown): string {
  const record = (result ?? {}) as Record<string, unknown>;
  const parts: string[] = [];
  if (Array.isArray(record.content)) {
    for (const part of record.content as Record<string, unknown>[]) {
      if (part.type === 'text' && typeof part.text === 'string') parts.push(part.text);
    }
  }
  if (parts.length === 0 && record.structuredContent !== undefined) {
    parts.push(JSON.stringify(record.structuredContent));
  }
  return parts.join('\n');
}

function restrictedSchema(name: string, schema: Record<string, unknown>): Record<string, unknown> {
  const allowed = ALLOWED_ARGUMENTS[name];
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  const kept = Object.entries(properties).filter(([key]) =>
    allowed === undefined ? key !== 'cwd' : allowed.has(key),
  );
  const required = PAGES_ONLY_TOOLS.has(name)
    ? ['document']
    : Array.isArray(schema.required)
      ? (schema.required as unknown[]).filter((key) => kept.some(([name]) => name === key))
      : undefined;
  return {
    ...schema,
    properties: Object.fromEntries(kept),
    ...(required === undefined ? {} : { required }),
  };
}

export function createLoopbackWikiTools(options: {
  clientName: string;
  version: string;
}): OpenWikiTools {
  return async (user, port, signal, edits) => {
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: {
        headers: {
          ...internalRequestHeaders(),
          [PROXIED_PRINCIPAL_HEADER]: encodeProxiedUser(user),
          ...(edits === undefined ? {} : { [EDITS_HEADER]: edits }),
        },
      },
    });
    const client = new Client({ name: options.clientName, version: options.version });
    await client.connect(transport);
    try {
      const listed = await client.listTools(undefined, { signal });
      const allowed = new Set<string>(WIKI_TOOL_NAMES);
      const specs: ToolSpec[] = listed.tools
        .filter((tool) => allowed.has(tool.name))
        .map((tool) => ({
          name: tool.name,
          description: CHAT_DESCRIPTIONS[tool.name] ?? tool.description ?? tool.name,
          inputSchema: restrictedSchema(tool.name, tool.inputSchema as Record<string, unknown>),
        }));
      const workspace = listed.tools.some((tool) => tool.name === WORKSPACE_TOOL)
        ? await client
            .callTool({ name: WORKSPACE_TOOL, arguments: {} }, undefined, { signal })
            .then((result) =>
              (result as { isError?: unknown }).isError === true ? undefined : resultText(result),
            )
            .catch(() => undefined)
        : undefined;
      return {
        specs,
        ...(workspace ? { workspace } : {}),
        async call(name, input) {
          if (!allowed.has(name) || !specs.some((spec) => spec.name === name)) {
            return { output: `There is no tool called ${name}.`, isError: true };
          }
          const refused = refusedArguments(name, input);
          if (refused !== undefined) return { output: refused, isError: true };
          try {
            const args = PAGES_ONLY_TOOLS.has(name) ? { ...input, pagesOnly: true } : input;
            const result = await client.callTool({ name, arguments: args }, undefined, { signal });
            return {
              output: truncateOutput(resultText(result)),
              isError: (result as { isError?: unknown }).isError === true,
            };
          } catch (err) {
            if (signal?.aborted) throw err;
            return {
              output: err instanceof Error ? err.message : String(err),
              isError: true,
            };
          }
        },
        close: () => client.close(),
      };
    } catch (err) {
      await client.close().catch(() => undefined);
      throw err;
    }
  };
}
