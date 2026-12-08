import type { ChildProcess, StdioOptions } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, fstatSync, readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { posix } from 'node:path';

export const INTERNAL_REQUEST_HEADER = 'x-gitquire-internal';
export const INTERNAL_SECRET_FD_ENV = 'GITQUIRE_INTERNAL_SECRET_FD';
const SECRET_FD = 3;

const MIN_INTERNAL_SECRET_LENGTH = 32;

const handedOnFd = process.env[INTERNAL_SECRET_FD_ENV] === String(SECRET_FD);
delete process.env[INTERNAL_SECRET_FD_ENV];

function closeQuietly(fd: number): void {
  try {
    closeSync(fd);
  } catch {
    return;
  }
}

function readHandedSecret(): string | undefined {
  if (!handedOnFd) return undefined;
  try {
    const kind = fstatSync(SECRET_FD);
    if (!kind.isFIFO() && !kind.isSocket()) return undefined;
    return readFileSync(SECRET_FD, 'utf8').trim();
  } catch {
    return undefined;
  } finally {
    closeQuietly(SECRET_FD);
  }
}

const inherited = readHandedSecret();
const held = {
  given: inherited !== undefined && inherited.length >= MIN_INTERNAL_SECRET_LENGTH,
  secret: Buffer.from(
    inherited !== undefined && inherited.length >= MIN_INTERNAL_SECRET_LENGTH
      ? inherited
      : randomBytes(32).toString('hex'),
  ),
};

function handed(): { given: boolean; secret: Buffer } {
  return held;
}

export function startedByFrontDoor(): boolean {
  return handed().given;
}

export function internalSecret(): string {
  return handed().secret.toString();
}

export function internalRequestHeaders(): Record<string, string> {
  return { [INTERNAL_REQUEST_HEADER]: internalSecret() };
}

export function isInternalRequest(req: Pick<IncomingMessage, 'headers'>): boolean {
  const value = req.headers[INTERNAL_REQUEST_HEADER];
  if (typeof value !== 'string') return false;
  const secret = handed().secret;
  const given = Buffer.from(value);
  return given.length === secret.length && timingSafeEqual(given, secret);
}

export function isDirectInternalRequest(req: Pick<IncomingMessage, 'headers'>): boolean {
  if (!isInternalRequest(req)) return false;
  return !Object.keys(req.headers).some((name) => {
    const lower = name.toLowerCase();
    return lower.startsWith('x-gitquire-') && lower !== INTERNAL_REQUEST_HEADER;
  });
}

export const INTERNAL_ONLY_PATHS: ReadonlySet<string> = new Set([
  '/api/gitquire/stop-state',
  '/api/gitquire/status',
  '/api/gitquire/sync-now',
]);

export function isInternalOnlyPath(path: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return true;
  }
  if (decoded.includes('\\')) return true;
  const normalized = posix.normalize(decoded).replace(/\/+$/, '');
  return INTERNAL_ONLY_PATHS.has(normalized);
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
