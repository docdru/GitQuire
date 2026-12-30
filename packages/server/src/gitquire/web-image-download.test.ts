import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { describe, expect, test } from 'vitest';
import type { HostResolver, ResolvedAddress } from '../net/resolve-host.ts';
import { downloadWebImage } from './web-image-download.ts';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

interface Answer {
  status?: number;
  headers?: Record<string, string>;
  body?: Buffer;
}

function answer({ status = 200, headers = {}, body = Buffer.alloc(0) }: Answer): IncomingMessage {
  return Object.assign(Readable.from([body]), {
    statusCode: status,
    headers,
  }) as unknown as IncomingMessage;
}

const publicHost: HostResolver = async (host) => [
  { address: host === 'internal.example.org' ? '10.0.0.5' : '93.184.216.34', family: 4 },
];

async function run(address: string, answers: Record<string, Answer>, maxBytes = 1000) {
  const asked: Array<[string, ResolvedAddress | undefined]> = [];
  const result = await downloadWebImage(address, {
    maxBytes,
    signal: AbortSignal.timeout(5000),
    resolve: publicHost,
    request: async (url, pinned) => {
      asked.push([url.href, pinned]);
      return answer(answers[url.href] ?? { status: 404 });
    },
  });
  return { result, asked };
}

describe('downloadWebImage', () => {
  test('takes the type from the bytes and connects to the checked address', async () => {
    const url = 'https://example.org/a.jpg';
    const { result, asked } = await run(url, { [url]: { body: PNG } });
    expect(result).toMatchObject({ ok: true, image: { extension: 'png', bytes: PNG } });
    expect(asked).toEqual([[url, { address: '93.184.216.34', family: 4 }]]);
  });

  test('accepts an SVG with an XML declaration', async () => {
    const url = 'https://example.org/a';
    const body = Buffer.from('<?xml version="1.0"?>\n<!-- made by hand -->\n<svg xmlns="x"/>');
    expect((await run(url, { [url]: { body } })).result).toMatchObject({
      ok: true,
      image: { extension: 'svg' },
    });
  });

  test('follows a redirect', async () => {
    const { result } = await run('http://example.org/a', {
      'http://example.org/a': { status: 302, headers: { location: '/b' } },
      'http://example.org/b': { body: PNG },
    });
    expect(result.ok).toBe(true);
  });

  test.each([
    'https://internal.example.org/a.png',
    'http://127.0.0.1/a.png',
    'http://[::1]/a.png',
    'http://169.254.169.254/latest',
  ])('never connects to %s', async (url) => {
    const { result, asked } = await run(url, {});
    expect(result).toEqual({ ok: false, reason: 'not-allowed' });
    expect(asked).toEqual([]);
  });

  test.each(['https://internal.example.org/x', 'http://127.0.0.1/x', 'file:///etc/passwd'])(
    'does not follow a redirect to %s',
    async (location) => {
      const url = 'https://example.org/a';
      const { result, asked } = await run(url, { [url]: { status: 301, headers: { location } } });
      expect(result).toEqual({ ok: false, reason: 'not-allowed' });
      expect(asked).toHaveLength(1);
    },
  );

  test('stops waiting for a name lookup that never answers', async () => {
    const result = await downloadWebImage('https://example.org/a.png', {
      maxBytes: 1000,
      signal: AbortSignal.timeout(50),
      resolve: () => new Promise(() => {}),
    });
    expect(result).toMatchObject({ ok: false, reason: 'failed' });
  }, 2000);

  test('gives up on a redirect loop', async () => {
    const url = 'https://example.org/a';
    const { result, asked } = await run(url, {
      [url]: { status: 302, headers: { location: url } },
    });
    expect(result).toEqual({ ok: false, reason: 'failed' });
    expect(asked).toHaveLength(6);
  });

  test.each([
    ['a sign-in page', { body: Buffer.from('<!doctype html><svg></svg>') }, 'not-an-image'],
    ['a large body', { body: Buffer.alloc(1001) }, 'too-large'],
    ['a large announced size', { headers: { 'content-length': '1001' }, body: PNG }, 'too-large'],
    ['a missing image', { status: 404 }, 'not-found'],
    ['a refusal', { status: 403 }, 'failed'],
  ] satisfies Array<[string, Answer, string]>)('reports %s', async (_name, reply, reason) => {
    const url = 'https://example.org/a.png';
    expect((await run(url, { [url]: reply })).result).toEqual({ ok: false, reason });
  });
});
