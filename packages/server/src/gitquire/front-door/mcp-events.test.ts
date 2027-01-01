import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { ServerBusyError } from '../process-pool/memory.ts';
import { createStatusEvents } from '../status/events.ts';
import { createDoorMcp } from './mcp.ts';
import { openWikiTable } from './wiki-table.ts';

const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
const alice = { id: 11, login: 'alice', name: 'Alice', avatarUrl: '' };

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function rig(maxSessions: number) {
  const dir = mkdtempSync(join(tmpdir(), 'gq-mcp-events-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const table = openWikiTable(join(dir, 'wikis.json'));
  table.add({ host: 'github', id: 1, owner: 'team', ownerId: 7, name: 'a' }, 'alice', 0);
  const events = createStatusEvents();
  const server: Server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  const mcp = createDoorMcp({
    externalUrl: new URL(`http://127.0.0.1:${port}`),
    table,
    access: { decide: async () => ({ open: true, admin: false }) },
    processes: {
      ensure: async () => {
        throw new ServerBusyError();
      },
      touch: () => {},
      secretOf: () => undefined,
    },
    events,
    log: silentLog,
    maxSessions,
  });
  server.on('request', (req, res) => {
    void mcp.handle(req, res, { id: 'agent-1', owner: alice });
  });
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  cleanup.push(() => mcp.close());
  return { base: `http://127.0.0.1:${port}`, events };
}

async function connect(base: string): Promise<Client> {
  const client = new Client({ name: 'test-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  cleanup.push(() => client.close());
  return client;
}

describe('busy answers of /mcp in the event log', () => {
  it('records the busy answer when a wiki cannot start for an agent', async () => {
    const r = await rig(10);
    const client = await connect(r.base);
    await client.listTools();
    const busy = r.events.list().filter((event) => event.kind === 'busy');
    expect(busy[0]).toMatchObject({
      kind: 'busy',
      wiki: 'github-1',
      text: 'Answered "server busy" to an AI assistant of alice calling github/team/a.',
    });
    expect(r.events.busy().today).toBe(busy.length);
  });

  it('records "too many active MCP sessions"', async () => {
    const r = await rig(0);
    await expect(connect(r.base)).rejects.toThrow();
    expect(r.events.list()).toEqual([
      expect.objectContaining({
        kind: 'busy',
        text: 'Answered "too many active MCP sessions" (0) to an AI assistant.',
      }),
    ]);
    expect(r.events.list()[0]?.wiki).toBeUndefined();
  });
});
