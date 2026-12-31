import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { downloadWebImage } from './web-image-download.ts';

vi.mock('./chat-webhook-guard.ts', () => ({
  admitChatWebhook: async () => ({ ok: true, pinned: { address: '127.0.0.1', family: 4 } }),
}));

let server: Server;
let asked: Array<{ host: string | undefined; accept: string | undefined }>;

beforeEach(async () => {
  asked = [];
  server = createServer((req, res) => {
    asked.push({ host: req.headers.host, accept: req.headers.accept });
    if (req.url === '/slow.svg') {
      res.writeHead(200);
      res.write('<svg');
      return;
    }
    res.end('<svg xmlns="http://www.w3.org/2000/svg"/>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function address(path: string): string {
  return `http://images.example.org:${(server.address() as AddressInfo).port}${path}`;
}

test('connects to the checked address and asks for the original host', async () => {
  const result = await downloadWebImage(address('/a.svg'), {
    maxBytes: 1000,
    signal: AbortSignal.timeout(5000),
  });
  expect(result).toMatchObject({ ok: true, image: { extension: 'svg' } });
  expect(asked[0]?.host).toMatch(/^images\.example\.org:/);
  expect(asked[0]?.accept).toContain('image/');
});

test('stops a download that never finishes', async () => {
  const result = await downloadWebImage(address('/slow.svg'), {
    maxBytes: 1000,
    signal: AbortSignal.timeout(200),
  });
  expect(result).toMatchObject({ ok: false, reason: 'failed' });
});
