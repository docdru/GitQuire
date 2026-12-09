import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, test } from 'vitest';
import { buildIngressPolicy } from './ingress-policy.ts';
import {
  checkLocalOpSecurity,
  createConcurrencyGuard,
  hasValidLocalOpOrigin,
  isLoopbackRequest,
} from './local-op-security.ts';

function makeReq(remoteAddress: string, origin?: string): IncomingMessage {
  const req = new EventEmitter() as unknown as IncomingMessage;
  req.socket = { remoteAddress } as IncomingMessage['socket'];
  req.headers = origin ? { origin } : {};
  return req;
}

interface CapturedResponse {
  status: number;
  contentType: string | undefined;
  body: unknown;
}

function makeRes(): {
  res: ServerResponse;
  calls: CapturedResponse[];
} {
  const calls: CapturedResponse[] = [];
  let lastStatus = 0;
  let lastHeaders: Record<string, string> = {};
  const res = {
    writeHead(status: number, headers: Record<string, string>) {
      lastStatus = status;
      lastHeaders = headers;
    },
    end(body: string) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = body;
      }
      calls.push({
        status: lastStatus,
        contentType: lastHeaders['Content-Type'],
        body: parsed,
      });
    },
  } as unknown as ServerResponse;
  return { res, calls };
}

describe('isLoopbackRequest', () => {
  test('allows 127.0.0.1', () => {
    expect(isLoopbackRequest(makeReq('127.0.0.1'))).toBe(true);
  });
  test('allows ::1', () => {
    expect(isLoopbackRequest(makeReq('::1'))).toBe(true);
  });
  test('allows ::ffff:127.0.0.1', () => {
    expect(isLoopbackRequest(makeReq('::ffff:127.0.0.1'))).toBe(true);
  });
  test('rejects external IPv4', () => {
    expect(isLoopbackRequest(makeReq('192.168.1.100'))).toBe(false);
  });
  test('rejects external IPv6', () => {
    expect(isLoopbackRequest(makeReq('2001:db8::1'))).toBe(false);
  });
});

describe('hasValidLocalOpOrigin', () => {
  test('allows absent origin', () => {
    expect(hasValidLocalOpOrigin(makeReq('127.0.0.1'))).toBe(true);
  });
  test('allows http://127.0.0.1:PORT', () => {
    expect(hasValidLocalOpOrigin(makeReq('127.0.0.1', 'http://127.0.0.1:3000'))).toBe(true);
  });
  test('allows http://localhost:PORT', () => {
    expect(hasValidLocalOpOrigin(makeReq('127.0.0.1', 'http://localhost:5173'))).toBe(true);
  });
  test('allows http://[::1]:PORT', () => {
    expect(hasValidLocalOpOrigin(makeReq('::1', 'http://[::1]:3000'))).toBe(true);
  });
  test('rejects external origin', () => {
    expect(hasValidLocalOpOrigin(makeReq('127.0.0.1', 'https://evil.example.com'))).toBe(false);
  });
  test('rejects non-loopback origin even on loopback socket', () => {
    expect(hasValidLocalOpOrigin(makeReq('127.0.0.1', 'http://192.168.1.1:3000'))).toBe(false);
  });
});

describe('checkLocalOpSecurity', () => {
  test('allows loopback request with no origin', () => {
    const { res, calls } = makeRes();
    const result = checkLocalOpSecurity(makeReq('127.0.0.1'), res, { handler: 'test-handler' });
    expect(result).toBe(true);
    expect(calls).toHaveLength(0);
  });

  test('allows loopback request with valid origin', () => {
    const { res, calls } = makeRes();
    const result = checkLocalOpSecurity(makeReq('127.0.0.1', 'http://localhost:5173'), res, {
      handler: 'test-handler',
    });
    expect(result).toBe(true);
    expect(calls).toHaveLength(0);
  });

  test('rejects non-loopback request with RFC 9457 problem+json 403', () => {
    const { res, calls } = makeRes();
    const result = checkLocalOpSecurity(makeReq('10.0.0.5'), res, { handler: 'test-handler' });
    expect(result).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0].status).toBe(403);
    expect(calls[0].contentType).toBe('application/problem+json');
    const body = calls[0].body as { type: string; title: string; status: number };
    expect(body.type).toBe('urn:ok:error:loopback-required');
    expect(body.title).toContain('loopback');
    expect(body.status).toBe(403);
  });

  test('rejects invalid origin with RFC 9457 problem+json 403', () => {
    const { res, calls } = makeRes();
    const result = checkLocalOpSecurity(makeReq('127.0.0.1', 'https://evil.example.com'), res, {
      handler: 'test-handler',
    });
    expect(result).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0].status).toBe(403);
    expect(calls[0].contentType).toBe('application/problem+json');
    const body = calls[0].body as { type: string; title: string; status: number };
    expect(body.type).toBe('urn:ok:error:invalid-origin');
    expect(body.title).toContain('Origin');
    expect(body.status).toBe(403);
  });
});

describe('createConcurrencyGuard', () => {
  test('tryAcquire succeeds first time', () => {
    const guard = createConcurrencyGuard();
    expect(guard.tryAcquire('key1')).toBe(true);
  });

  test('tryAcquire fails when key already held', () => {
    const guard = createConcurrencyGuard();
    guard.tryAcquire('key1');
    expect(guard.tryAcquire('key1')).toBe(false);
  });

  test('tryAcquire succeeds again after release', () => {
    const guard = createConcurrencyGuard();
    guard.tryAcquire('key1');
    guard.release('key1');
    expect(guard.tryAcquire('key1')).toBe(true);
  });

  test('different keys are independent', () => {
    const guard = createConcurrencyGuard();
    guard.tryAcquire('key1');
    expect(guard.tryAcquire('key2')).toBe(true);
  });

  test('release of non-held key is a no-op', () => {
    const guard = createConcurrencyGuard();
    expect(() => guard.release('never-acquired')).not.toThrow();
  });
});

describe('hasValidLocalOpOrigin with a remote public host', () => {
  const reqWithOrigin = (origin: string) =>
    ({ headers: { origin }, socket: { remoteAddress: '127.0.0.1' } }) as never;

  const tunnelPolicy = () =>
    buildIngressPolicy({
      serverRuntime: {
        port: undefined,
        bind: ['127.0.0.1'],
        externalUrl: 'https://myproject.ngrok.app',
        allowExternal: true,
        idleShutdown: 'off',
        loopbackOnly: true,
      },
    });

  test('admits the https tunnel origin only when the policy carries it', () => {
    expect(
      hasValidLocalOpOrigin(reqWithOrigin('https://myproject.ngrok.app'), tunnelPolicy()),
    ).toBe(true);
    expect(hasValidLocalOpOrigin(reqWithOrigin('https://myproject.ngrok.app'))).toBe(false);
  });

  test('still refuses foreign origins with the tunnel policy supplied', () => {
    expect(hasValidLocalOpOrigin(reqWithOrigin('https://evil.example.com'), tunnelPolicy())).toBe(
      false,
    );
  });

  test('loopback origins keep working alongside the remote host', () => {
    expect(hasValidLocalOpOrigin(reqWithOrigin('http://localhost:5173'), tunnelPolicy())).toBe(
      true,
    );
  });

  test('a bind-literal origin admits over http/https only — parity with isOriginAdmitted', () => {
    const bound = buildIngressPolicy({
      serverRuntime: {
        port: undefined,
        bind: ['100.64.0.7'],
        externalUrl: undefined,
        allowExternal: true,
        idleShutdown: 'off',
        loopbackOnly: false,
      },
    });
    expect(hasValidLocalOpOrigin(reqWithOrigin('http://100.64.0.7:55222'), bound)).toBe(true);
    expect(hasValidLocalOpOrigin(reqWithOrigin('https://100.64.0.7'), bound)).toBe(true);
    expect(hasValidLocalOpOrigin(reqWithOrigin('ftp://100.64.0.7'), bound)).toBe(false);
  });
});
