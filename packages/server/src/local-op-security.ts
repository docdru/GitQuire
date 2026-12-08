import type { IncomingMessage, ServerResponse } from 'node:http';
import { errorResponse } from './http/error-response.ts';
import { buildIngressPolicy, type IngressPolicy, isPeerAdmitted } from './ingress-policy.ts';
import { getLogger } from './logger.ts';

const _log = getLogger('local-op-security');

export function isLoopbackRequest(req: IncomingMessage): boolean {
  const addr = req.socket.remoteAddress;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export function hasValidLocalOpOrigin(req: IncomingMessage, policy?: IngressPolicy): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const url = new URL(origin);
    const { hostname } = url;
    if (
      hostname === '127.0.0.1' ||
      hostname === 'localhost' ||
      hostname === '[::1]' ||
      hostname === '::1'
    ) {
      return true;
    }
    if (policy === undefined) return false;
    if (
      policy.externalOrigin !== undefined &&
      url.protocol === policy.externalOrigin.protocol &&
      normalizeOriginHost(url.host) === policy.externalOrigin.host
    ) {
      return true;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const bare = hostname.startsWith('[') ? hostname.slice(1, -1) : hostname;
    return policy.bindLiterals.includes(bare.toLowerCase());
  } catch {
    return false;
  }
}

function normalizeOriginHost(host: string): string {
  return host.replace(/:(443|80)$/, '').toLowerCase();
}

export function checkLocalOpSecurity(
  req: IncomingMessage,
  res: ServerResponse,
  options: { handler: string; policy?: IngressPolicy },
): boolean {
  const policy = options.policy ?? buildIngressPolicy({});
  if (!isLoopbackRequest(req) && !isPeerAdmitted(req.socket.remoteAddress, policy)) {
    errorResponse(
      res,
      403,
      'urn:ok:error:loopback-required',
      'Local-op endpoints require a loopback connection.',
      { handler: options.handler },
    );
    return false;
  }
  if (!hasValidLocalOpOrigin(req, policy)) {
    errorResponse(
      res,
      403,
      'urn:ok:error:invalid-origin',
      'Origin header is not a permitted loopback origin.',
      { handler: options.handler },
    );
    return false;
  }
  return true;
}

export interface ConcurrencyGuard {
  tryAcquire(key: string): boolean;
  release(key: string): void;
}

export function createConcurrencyGuard(): ConcurrencyGuard {
  const inFlight = new Set<string>();
  return {
    tryAcquire(key: string): boolean {
      if (inFlight.has(key)) return false;
      inFlight.add(key);
      return true;
    },
    release(key: string): void {
      inFlight.delete(key);
    },
  };
}
