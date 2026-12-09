import { request } from 'node:http';
import type { SessionUser } from '../access-gate.ts';
import { DRAFT_INSTANCE_ENV, LIVE_SOCKET_ENV } from '../drafts/instances.ts';
import { internalRequestHeaders } from '../internal-request.ts';
import { SOCKET_ENV } from '../process-pool/pool.ts';
import { encodeProxiedUser, PROXIED_PRINCIPAL_HEADER } from '../request-person.ts';
import { REVIEW_AGENT_HEADER } from './http.ts';

type Env = Readonly<Record<string, string | undefined>>;

export interface ReviewApiAnswer {
  status: number;
  body: unknown;
}

export type ReviewApi = (
  method: 'GET' | 'POST',
  path: string,
  person: SessionUser,
  body?: unknown,
) => Promise<ReviewApiAnswer>;

const TIMEOUT_MS = 30_000;

export function agentReviewHeaders(person: SessionUser): Record<string, string> {
  return {
    ...internalRequestHeaders(),
    [PROXIED_PRINCIPAL_HEADER]: encodeProxiedUser(person),
    [REVIEW_AGENT_HEADER]: '1',
  };
}

function setting(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

export function liveSocketOf(env: Env): string | undefined {
  if (setting(env, DRAFT_INSTANCE_ENV) !== undefined) return setting(env, LIVE_SOCKET_ENV);
  return setting(env, SOCKET_ENV);
}

export function liveReviewApi(env: Env): ReviewApi | undefined {
  const socket = liveSocketOf(env);
  if (socket === undefined) return undefined;
  return (method, path, person, body) =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
      const req = request(
        {
          socketPath: socket,
          path,
          method,
          headers: {
            ...agentReviewHeaders(person),
            host: '127.0.0.1',
            accept: 'application/json',
            ...(payload === undefined
              ? {}
              : { 'content-type': 'application/json', 'content-length': String(payload.length) }),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let parsed: unknown;
            try {
              parsed = text === '' ? undefined : JSON.parse(text);
            } catch {
              parsed = undefined;
            }
            resolve({ status: res.statusCode ?? 0, body: parsed });
          });
          res.on('error', reject);
        },
      );
      req.on('error', reject);
      req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error('The wiki did not answer in time.')));
      req.end(payload);
    });
}
