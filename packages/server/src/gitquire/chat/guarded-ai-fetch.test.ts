import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGuardedAiFetch } from './guarded-ai-fetch.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function listen(handler: RequestListener): Promise<number> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

const loopback = async () => [{ address: '127.0.0.1', family: 4 as const }];

describe('calls to an AI server a person added', () => {
  it.each([
    'https://127.0.0.1/v1',
    'https://169.254.169.254/latest',
    'https://[::1]/v1',
    'https://[::ffff:10.0.0.1]/v1',
    'https://2130706433/v1',
  ])('refuses the private address %s', async (url) => {
    const call = createGuardedAiFetch({ hosts: new Set() });
    await expect(call(url)).rejects.toMatchObject({ code: 'address-not-allowed' });
  });

  it('refuses a public name that points to a private address, at every call', async () => {
    const resolve = vi.fn(loopback);
    const call = createGuardedAiFetch({ hosts: new Set(), resolve });
    for (let i = 0; i < 2; i++) {
      await expect(call('https://ai.example.org/v1')).rejects.toMatchObject({
        code: 'address-not-allowed',
      });
    }
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it('refuses http and other ports of an allowed host', async () => {
    const resolve = vi.fn(loopback);
    const call = createGuardedAiFetch({ hosts: new Set(['ollama:11434']), resolve });
    for (const url of ['http://ai.example.org/v1', 'http://ollama/v1', 'https://ollama:22/']) {
      await expect(call(url)).rejects.toMatchObject({ code: 'address-not-allowed' });
    }
  });

  it('posts to an allowed private host and streams the answer', async () => {
    const seen: string[] = [];
    const port = await listen((req, res) => {
      req.on('data', (chunk) => seen.push(String(chunk)));
      req.on('end', () => {
        seen.push(String(req.headers.authorization), String(req.headers.host));
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: 1\n\n');
        setTimeout(() => res.end('data: 2\n\n'), 20);
      });
    });
    const call = createGuardedAiFetch({ hosts: new Set([`ollama:${port}`]), resolve: loopback });
    const response = await call(`http://ollama:${port}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k' },
      body: '{}',
    });
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(await response.text()).toBe('data: 1\n\ndata: 2\n\n');
    expect(seen).toEqual(['{}', 'Bearer k', `ollama:${port}`]);
  });

  it('follows no redirect, and stops at the size limit and on abort', async () => {
    let calls = 0;
    const port = await listen((req, res) => {
      calls++;
      if (req.url === '/redirect') {
        res.writeHead(302, { location: '/big' });
        res.end();
      } else if (req.url === '/big') res.end('x'.repeat(5000));
      else res.write('start');
    });
    const call = createGuardedAiFetch({
      hosts: new Set([`ollama:${port}`]),
      resolve: loopback,
      maxAnswerBytes: 1000,
    });
    await expect(call(`http://ollama:${port}/redirect`)).rejects.toThrow('HTTP 302');
    expect(calls).toBe(1);
    await expect((await call(`http://ollama:${port}/big`)).text()).rejects.toThrow('too large');
    const controller = new AbortController();
    const open = await call(`http://ollama:${port}/hang`, { signal: controller.signal });
    const text = open.text();
    controller.abort();
    await expect(text).rejects.toThrow();
  });
});
