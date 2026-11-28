import type { ChildProcess, StdioOptions } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';

export const INTERNAL_REQUEST_HEADER = 'x-gitquire-internal';
export const INTERNAL_SECRET_FD_ENV = 'GITQUIRE_INTERNAL_SECRET_FD';
const SECRET_FD = 3;

const MIN_INTERNAL_SECRET_LENGTH = 32;

function readHandedSecret(): string | undefined {
  const fd = process.env[INTERNAL_SECRET_FD_ENV];
  delete process.env[INTERNAL_SECRET_FD_ENV];
  if (fd !== String(SECRET_FD)) return undefined;
  let value: string | undefined;
  try {
    value = readFileSync(SECRET_FD, 'utf8').trim();
    closeSync(SECRET_FD);
  } catch {
    value = undefined;
  }
  return value;
}

const inherited = readHandedSecret();
const given = inherited !== undefined && inherited.length >= MIN_INTERNAL_SECRET_LENGTH;
const secret = Buffer.from(given ? (inherited as string) : randomBytes(32).toString('hex'));

export function startedByFrontDoor(): boolean {
  return given;
}

export function internalSecret(): string {
  return secret.toString();
}

export function internalRequestHeaders(): Record<string, string> {
  return { [INTERNAL_REQUEST_HEADER]: secret.toString() };
}

export function isInternalRequest(req: Pick<IncomingMessage, 'headers'>): boolean {
  const value = req.headers[INTERNAL_REQUEST_HEADER];
  if (typeof value !== 'string') return false;
  const given = Buffer.from(value);
  return given.length === secret.length && timingSafeEqual(given, secret);
}

export const SECRET_PIPE_STDIO: StdioOptions = ['inherit', 'inherit', 'inherit', 'pipe'];

export function secretPipeEnv<T extends Record<string, string | undefined>>(env: T): T {
  return { ...env, [INTERNAL_SECRET_FD_ENV]: String(SECRET_FD) };
}

export function handSecret(child: ChildProcess, value: string): void {
  const pipe = child.stdio?.[SECRET_FD];
  if (pipe === null || pipe === undefined || !('end' in pipe)) return;
  pipe.on('error', () => {});
  pipe.end(value);
}
