import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { isSameOriginRequest, pageSecurityHeaders, sendHtml } from './http-util.ts';

function capture(): { res: ServerResponse; html: () => string } {
  let body = '';
  const res = {
    writeHead: () => res,
    end: (chunk: string) => {
      body = chunk;
      return res;
    },
  } as unknown as ServerResponse;
  return { res, html: () => body };
}

describe('server pages', () => {
  it('link the app manifest and home-screen icons, so installing from the sign-in page keeps the icon', () => {
    const page = capture();
    sendHtml(page.res, 200, 'Sign in', '<p>Hi</p>');
    expect(page.html()).toContain('<link rel="manifest" href="/manifest.webmanifest">');
    expect(page.html()).toContain('<link rel="apple-touch-icon" href="/icons/gitquire-180.png">');
  });
});

describe('pageSecurityHeaders', () => {
  it('forbids framing and foreign content, and admits only the named inline scripts', () => {
    const headers = pageSecurityHeaders(['run()']);
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Content-Security-Policy']).toContain("frame-ancestors 'none'");
    expect(headers['Content-Security-Policy']).toMatch(/script-src 'self' 'sha256-[^']+';/);
    expect(pageSecurityHeaders()['Content-Security-Policy']).toContain("script-src 'self';");
  });
});

describe('isSameOriginRequest', () => {
  const own = new URL('https://wiki.example.com/');
  const from = (headers: IncomingMessage['headers']) =>
    isSameOriginRequest({ headers } as IncomingMessage, own);

  it('needs an Origin or Referer from the wiki itself', () => {
    expect(from({ origin: 'https://wiki.example.com' })).toBe(true);
    expect(from({ referer: 'https://wiki.example.com/auth/logout' })).toBe(true);
    expect(from({ origin: 'null', referer: 'https://wiki.example.com/x' })).toBe(true);
    expect(from({ origin: 'https://other.example.com' })).toBe(false);
    expect(from({ origin: 'null' })).toBe(false);
    expect(from({})).toBe(false);
  });
});
