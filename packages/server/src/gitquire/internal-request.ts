import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export const INTERNAL_REQUEST_HEADER = 'x-gitquire-internal';
export const INTERNAL_SECRET_ENV = 'GITQUIRE_INTERNAL_SECRET';

const MIN_INTERNAL_SECRET_LENGTH = 32;

const inherited = process.env[INTERNAL_SECRET_ENV]?.trim();
delete process.env[INTERNAL_SECRET_ENV];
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
