import { request } from 'node:http';
import type { SessionUser } from '../access-gate.ts';
import { BOARD_CLIENT_NAME } from '../board-identity.ts';
import { internalRequestHeaders } from '../internal-request.ts';
import {
  encodeProxiedUser,
  PROXIED_CO_AUTHOR_HEADER,
  PROXIED_PRINCIPAL_HEADER,
} from '../request-person.ts';

export interface TextSpan {
  start: number;
  end: number;
}

export interface PageReplacement {
  path: string;
  by: SessionUser;
  coAuthor?: SessionUser;
  locate: (text: string) => TextSpan | undefined;
  replace: string;
  summary: string;
}

export type PageEditOutcome =
  | { kind: 'applied' }
  | { kind: 'outdated' }
  | { kind: 'failed'; message: string };

export interface InstanceAnswer {
  status: number;
  body: string;
}

export type InstanceRequest = (
  socket: string,
  method: 'GET' | 'POST',
  path: string,
  headers: Record<string, string>,
  body?: string,
) => Promise<InstanceAnswer>;

const INSTANCE_TIMEOUT_MS = 30_000;
const PAGE_EXTENSION_RE = /\.mdx?$/i;

export function isMarkdownPage(path: string): boolean {
  return PAGE_EXTENSION_RE.test(path);
}

export function socketRequest(
  socket: string,
  method: 'GET' | 'POST',
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<InstanceAnswer> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: socket, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
      );
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(INSTANCE_TIMEOUT_MS, () => req.destroy(new Error('The draft did not answer.')));
    req.end(body);
  });
}

function parsed(body: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(body);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function failure(answer: InstanceAnswer): PageEditOutcome {
  const body = parsed(answer.body);
  const detail = [body.detail, body.title, body.message].find(
    (value): value is string => typeof value === 'string' && value !== '',
  );
  return { kind: 'failed', message: detail ?? `The draft answered ${answer.status}.` };
}

export function applySpan(text: string, span: TextSpan, replace: string): string {
  return `${text.slice(0, span.start)}${replace}${text.slice(span.end)}`;
}

export async function replaceThroughInstance(
  socket: string,
  edit: PageReplacement,
  send: InstanceRequest = socketRequest,
): Promise<PageEditOutcome> {
  const docName = edit.path.replace(PAGE_EXTENSION_RE, '');
  const headers: Record<string, string> = {
    ...internalRequestHeaders(),
    [PROXIED_PRINCIPAL_HEADER]: encodeProxiedUser(edit.by),
    ...(edit.coAuthor === undefined
      ? {}
      : { [PROXIED_CO_AUTHOR_HEADER]: encodeProxiedUser(edit.coAuthor) }),
  };
  const read = await send(
    socket,
    'GET',
    `/api/document?docName=${encodeURIComponent(docName)}`,
    headers,
  );
  if (read.status === 404) return { kind: 'outdated' };
  if (read.status !== 200) return failure(read);
  const content = parsed(read.body).content;
  if (typeof content !== 'string')
    return { kind: 'failed', message: 'The page could not be read.' };
  const span = edit.locate(content);
  if (span === undefined) return { kind: 'outdated' };
  const patch = await send(
    socket,
    'POST',
    '/api/agent-patch',
    { ...headers, 'content-type': 'application/json' },
    JSON.stringify({
      docName,
      find: content.slice(span.start, span.end),
      replace: edit.replace,
      offset: span.start,
      summary: edit.summary,
      clientName: BOARD_CLIENT_NAME,
    }),
  );
  if (patch.status >= 200 && patch.status < 300) return { kind: 'applied' };
  if (patch.status === 404 || patch.status === 409) return { kind: 'outdated' };
  return failure(patch);
}
