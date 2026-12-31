import { createServer, request, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedAddress } from '../net/resolve-host.ts';
import {
  createClientMetadataReader,
  getPinned,
  MAX_CLIENT_METADATA_BYTES,
} from './client-metadata.ts';

const PUBLIC: ResolvedAddress = { address: '93.184.215.14', family: 4 };
const LOOPBACK: ResolvedAddress = { address: '127.0.0.1', family: 4 };

describe('createClientMetadataReader', () => {
  it('reads from a public host at the address it looked up', async () => {
    const get = vi.fn(async () => '{}');
    const read = createClientMetadataReader({ resolve: async () => [PUBLIC], get });
    expect(await read(new URL('https://app.example/client.json'))).toBe('{}');
    expect(get).toHaveBeenCalledWith(expect.any(URL), PUBLIC, expect.any(AbortSignal));
  });

  it.each([
    ['a host with a private address', 'https://app.example/c', [PUBLIC, LOOPBACK]],
    ['a host without an address', 'https://app.example/c', []],
    ['an address literal', 'https://93.184.215.14/c', [PUBLIC]],
    ['another port', 'https://app.example:8443/c', [PUBLIC]],
    ['plain http', 'http://app.example/c', [PUBLIC]],
  ])('refuses %s without a request', async (_what, url, addresses) => {
    const get = vi.fn(async () => '{}');
    const read = createClientMetadataReader({ resolve: async () => addresses, get });
    await expect(read(new URL(url))).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
  });
});

describe('getPinned', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
  });

  async function answer(status: number, body: string): Promise<string> {
    const running = createServer((_req, res) => {
      res.writeHead(status, { Location: 'http://app.example/other' });
      res.end(body);
    });
    server = running;
    await new Promise<void>((resolve) => running.listen(0, '127.0.0.1', resolve));
    const address = running.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    return getPinned(
      new URL(`http://app.example:${address.port}/c`),
      LOOPBACK,
      AbortSignal.timeout(5000),
      request,
    );
  }

  it('returns the document', async () => {
    expect(await answer(200, '{"a":1}')).toBe('{"a":1}');
  });

  it('refuses redirects and oversized documents', async () => {
    await expect(answer(302, '')).rejects.toThrow('302');
    server?.close();
    await expect(answer(200, 'x'.repeat(MAX_CLIENT_METADATA_BYTES + 1))).rejects.toThrow(
      'too large',
    );
  });
});
