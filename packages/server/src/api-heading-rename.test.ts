import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { filesystemIdentity } from '@gitquire/core/server';
import { Hocuspocus } from '@hocuspocus/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type * as Y from 'yjs';
import { createApiExtension } from './api-extension.test-helper.ts';
import { BacklinkIndex } from './backlink-index.ts';
import type { FileIndexEntry } from './file-watcher.ts';

function makeReq(url: string, method: string, body: unknown): IncomingMessage {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const readable = Readable.from(Buffer.from(raw)) as unknown as IncomingMessage;
  readable.method = method;
  readable.url = url;
  readable.headers = { host: 'localhost' };
  return readable;
}

interface CapturedResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

function makeRes(): { res: ServerResponse; captured: CapturedResponse } {
  const captured: CapturedResponse = { status: 0, headers: {}, body: '' };
  const res = {
    writeHead(status: number, headers?: Record<string, string>) {
      captured.status = status;
      if (headers) Object.assign(captured.headers, headers);
    },
    end(body?: string) {
      captured.body = body ?? '';
    },
  } as unknown as ServerResponse;
  return { res, captured };
}

function buildFileIndex(contentDir: string): ReadonlyMap<string, FileIndexEntry> {
  const index = new Map<string, FileIndexEntry>();

  function walk(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;

      const stat = statSync(fullPath);

      const statIdentity = filesystemIdentity(statSync(fullPath, { bigint: true }));
      const docName = fullPath.slice(contentDir.length + 1).replace(/\.md$/, '');
      index.set(docName, {
        size: stat.size,
        modified: stat.mtime.toISOString(),
        canonicalPath: fullPath,
        inode: statIdentity,
        aliases: [],
      });
    }
  }

  walk(contentDir);
  return index;
}

type HocuspocusOption = Parameters<typeof createApiExtension>[0]['hocuspocus'];

async function renameHeading(
  contentDir: string,
  body: unknown,
  hocuspocus?: HocuspocusOption,
  afterIndex?: () => void,
): Promise<CapturedResponse> {
  const backlinkIndex = new BacklinkIndex({ projectDir: contentDir, contentDir });
  await backlinkIndex.rebuildFromDisk();
  afterIndex?.();
  const ext = createApiExtension({
    hocuspocus:
      hocuspocus ??
      ({
        documents: new Map(),
        closeConnections() {},
        unloadDocument: async () => {},
      } as unknown as HocuspocusOption),
    sessionManager: {
      closeSession: async () => {},
      closeAllForDoc: async () => {},
    } as unknown as Parameters<typeof createApiExtension>[0]['sessionManager'],
    contentDir,
    getFileIndex: () => buildFileIndex(contentDir),
    getFolderIndex: () => new Map(),
    backlinkIndex,
  });
  const { res, captured } = makeRes();
  await (
    ext as {
      onRequest: (ctx: { request: IncomingMessage; response: ServerResponse }) => Promise<void>;
    }
  ).onRequest({ request: makeReq('/api/rename-heading', 'POST', body), response: res });
  return captured;
}

let dir = '';

beforeEach(() => {
  vi.stubEnv('GITQUIRE_NAMING', 'off');
  dir = mkdtempSync(join(tmpdir(), 'gq-heading-rename-'));
  return () => vi.unstubAllEnvs();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('/api/rename-heading', () => {
  test('rewrites links to the renamed heading in other pages and reports them', async () => {
    mkdirSync(join(dir, 'guides'), { recursive: true });
    writeFileSync(join(dir, 'guides/setup.md'), '# Setup\n\n## Install the app\n', 'utf-8');
    writeFileSync(
      join(dir, 'plan.md'),
      'See [[guides/setup#install]] and [how](guides/setup.md#install).\n',
      'utf-8',
    );
    writeFileSync(join(dir, 'other.md'), 'Nothing about [[guides/setup#faq]].\n', 'utf-8');

    const result = await renameHeading(dir, {
      docName: 'guides/setup',
      renames: [{ fromSlug: 'install', toSlug: 'install-the-app', toText: 'Install the app' }],
    });

    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toMatchObject({
      rewrittenDocs: [{ docName: 'plan', rewrites: 2 }],
    });
    expect(readFileSync(join(dir, 'plan.md'), 'utf-8')).toBe(
      'See [[guides/setup#install-the-app]] and [how](guides/setup.md#install-the-app).\n',
    );
    expect(readFileSync(join(dir, 'other.md'), 'utf-8')).toBe(
      'Nothing about [[guides/setup#faq]].\n',
    );
  });

  test('rewrites an open page in memory and on disk', async () => {
    writeFileSync(join(dir, 'setup.md'), '# Setup\n\n## Install the app\n', 'utf-8');
    const body = 'See [[setup#install]].\n';
    writeFileSync(join(dir, 'plan.md'), body, 'utf-8');
    const hocuspocus = new Hocuspocus({ quiet: true });
    const conn = await hocuspocus.openDirectConnection('plan');
    const document = (conn as unknown as { document: Y.Doc }).document;
    document.transact(() => {
      document.getText('source').insert(0, body);
    });

    const result = await renameHeading(
      dir,
      {
        docName: 'setup',
        renames: [{ fromSlug: 'install', toSlug: 'install-the-app', toText: 'Install the app' }],
      },
      hocuspocus as unknown as HocuspocusOption,
    );

    expect(result.status).toBe(200);
    expect(document.getText('source').toString()).toBe('See [[setup#install-the-app]].\n');
    expect(readFileSync(join(dir, 'plan.md'), 'utf-8')).toBe('See [[setup#install-the-app]].\n');
    await conn.disconnect();
  });

  test('finds pages the link index has not seen yet', async () => {
    writeFileSync(join(dir, 'setup.md'), '# Setup\n\n## Install the app\n', 'utf-8');
    writeFileSync(join(dir, 'old.md'), 'Nothing here.\n', 'utf-8');
    const result = await renameHeading(
      dir,
      {
        docName: 'setup',
        renames: [{ fromSlug: 'install', toSlug: 'install-the-app', toText: 'Install the app' }],
      },
      undefined,
      () => {
        writeFileSync(join(dir, 'new.md'), 'See [[setup#install]].\n', 'utf-8');
        writeFileSync(join(dir, 'old.md'), 'Now [[setup#install]].\n', 'utf-8');
        utimesSync(join(dir, 'old.md'), new Date(), new Date(Date.now() + 5_000));
      },
    );
    expect(result.status).toBe(200);
    expect(readFileSync(join(dir, 'new.md'), 'utf-8')).toBe('See [[setup#install-the-app]].\n');
    expect(readFileSync(join(dir, 'old.md'), 'utf-8')).toBe('Now [[setup#install-the-app]].\n');
  });

  test('refuses slugs that are not heading slugs', async () => {
    writeFileSync(join(dir, 'a.md'), '# A\n', 'utf-8');
    writeFileSync(join(dir, 'b.md'), 'See [[a#x]].\n', 'utf-8');
    const result = await renameHeading(dir, {
      docName: 'a',
      renames: [{ fromSlug: 'x', toSlug: 'y]] [[evil', toText: 'Y' }],
    });
    expect(result.status).toBe(400);
    expect(readFileSync(join(dir, 'b.md'), 'utf-8')).toBe('See [[a#x]].\n');
  });

  test('refuses a rename to the same slug', async () => {
    writeFileSync(join(dir, 'a.md'), '# A\n', 'utf-8');
    const result = await renameHeading(dir, {
      docName: 'a',
      renames: [{ fromSlug: 'x', toSlug: 'x', toText: 'X' }],
    });
    expect(result.status).toBe(400);
  });

  test('leaves the renamed page itself alone by default', async () => {
    const setup = '## Install the app\n\nSee [[#install]].\n';
    writeFileSync(join(dir, 'setup.md'), setup, 'utf-8');
    writeFileSync(join(dir, 'plan.md'), 'See [[setup#install]].\n', 'utf-8');
    const result = await renameHeading(dir, {
      docName: 'setup',
      renames: [{ fromSlug: 'install', toSlug: 'install-the-app', toText: 'Install the app' }],
    });
    expect(JSON.parse(result.body)).toMatchObject({ rewrittenDocs: [{ docName: 'plan' }] });
    expect(readFileSync(join(dir, 'setup.md'), 'utf-8')).toBe(setup);
  });

  test('with includeSourcePage rewrites the renamed page on disk in the same run', async () => {
    writeFileSync(
      join(dir, 'setup.md'),
      '## Install the app\n\nSee [[#install]], [[setup#install]], [a](#install) and [b](setup.md#install).\n',
      'utf-8',
    );
    writeFileSync(join(dir, 'plan.md'), 'See [[setup#install]].\n', 'utf-8');
    const result = await renameHeading(dir, {
      docName: 'setup',
      renames: [{ fromSlug: 'install', toSlug: 'install-the-app', toText: 'Install the app' }],
      includeSourcePage: true,
      origin: 'editor',
    });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toMatchObject({
      rewrittenDocs: [
        { docName: 'plan', rewrites: 1 },
        { docName: 'setup', rewrites: 4 },
      ],
    });
    expect(readFileSync(join(dir, 'setup.md'), 'utf-8')).toBe(
      '## Install the app\n\nSee [[#install-the-app]], [[setup#install-the-app]], [a](#install-the-app) and [b](setup.md#install-the-app).\n',
    );
    expect(readFileSync(join(dir, 'plan.md'), 'utf-8')).toBe('See [[setup#install-the-app]].\n');
  });

  test('with includeSourcePage rewrites the open renamed page in memory', async () => {
    const body = '## Install the app\n\nSee [[#install]].\n';
    writeFileSync(join(dir, 'setup.md'), body, 'utf-8');
    const hocuspocus = new Hocuspocus({ quiet: true });
    const conn = await hocuspocus.openDirectConnection('setup');
    const document = (conn as unknown as { document: Y.Doc }).document;
    document.transact(() => {
      document.getText('source').insert(0, body);
    });

    const result = await renameHeading(
      dir,
      {
        docName: 'setup',
        renames: [{ fromSlug: 'install', toSlug: 'install-the-app', toText: 'Install the app' }],
        includeSourcePage: true,
        origin: 'source-mode',
      },
      hocuspocus as unknown as HocuspocusOption,
    );

    expect(result.status).toBe(200);
    const expected = '## Install the app\n\nSee [[#install-the-app]].\n';
    expect(document.getText('source').toString()).toBe(expected);
    expect(readFileSync(join(dir, 'setup.md'), 'utf-8')).toBe(expected);
    await conn.disconnect();
  });

  test.each(['agent', 'git', 'disk'])('refuses the %s origin from a client', async (origin) => {
    writeFileSync(join(dir, 'a.md'), '# A\n', 'utf-8');
    const result = await renameHeading(dir, {
      docName: 'a',
      renames: [{ fromSlug: 'x', toSlug: 'y', toText: 'Y' }],
      origin,
    });
    expect(result.status).toBe(400);
  });
});
