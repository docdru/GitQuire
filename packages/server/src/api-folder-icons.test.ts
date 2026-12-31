import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createApiExtension } from './api-extension.test-helper.ts';
import type { FolderIndexEntry } from './file-watcher.ts';

interface CapturedResponse {
  status: number;
  body: string;
}

function makeReq(url: string, method: string, body?: unknown): IncomingMessage {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const readable = Readable.from(Buffer.from(raw)) as unknown as IncomingMessage;
  readable.method = method;
  readable.url = url;
  readable.headers = { host: 'localhost' };
  return readable;
}

function makeRes(): { res: ServerResponse; captured: CapturedResponse } {
  const captured: CapturedResponse = { status: 0, body: '' };
  const res = {
    writeHead(status: number) {
      captured.status = status;
    },
    end(body?: string) {
      captured.body = body ?? '';
    },
  } as unknown as ServerResponse;
  return { res, captured };
}

function folderEntry(path: string): FolderIndexEntry {
  return {
    size: 0,
    modified: '2026-12-15T00:00:00.000Z',
    canonicalPath: path,
    inode: '1',
    born: '1',
  };
}

describe('GET /api/folder-icons', () => {
  let tmpDir: string;
  let contentDir: string;
  let signals: string[];

  function buildExt(folders: string[]) {
    return createApiExtension({
      hocuspocus: {} as Parameters<typeof createApiExtension>[0]['hocuspocus'],
      sessionManager: {} as Parameters<typeof createApiExtension>[0]['sessionManager'],
      contentDir,
      serverInstanceId: 'test-server',
      getFileIndex: () => new Map(),
      getFolderIndex: () => new Map(folders.map((path) => [path, folderEntry(path)] as const)),
      signalChannel: (channel) => {
        signals.push(channel);
      },
    }) as {
      onRequest: (ctx: { request: IncomingMessage; response: ServerResponse }) => Promise<void>;
    };
  }

  async function dispatch(
    ext: ReturnType<typeof buildExt>,
    url: string,
    method: string,
    body?: unknown,
  ): Promise<CapturedResponse> {
    const { res, captured } = makeRes();
    await ext.onRequest({ request: makeReq(url, method, body), response: res });
    return captured;
  }

  function writeFolderFrontmatter(folder: string, yaml: string): void {
    mkdirSync(join(contentDir, folder, '.gitquire'), { recursive: true });
    writeFileSync(join(contentDir, folder, '.gitquire', 'frontmatter.yml'), yaml);
  }

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'ok-folder-icons-'));
    contentDir = join(tmpDir, 'content');
    mkdirSync(join(contentDir, 'plain'), { recursive: true });
    signals = [];
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test('lists the icon of every folder that sets one, and only those', async () => {
    writeFolderFrontmatter('docs', 'icon: "📚"\ntitle: Docs\n');
    writeFolderFrontmatter('docs/guides', 'icon: " 🧭 "\n');
    writeFolderFrontmatter('notes', 'title: Notes\n');
    writeFolderFrontmatter('blank', 'icon: ""\n');
    writeFolderFrontmatter('numeric', 'icon: 7\n');
    writeFolderFrontmatter('broken', 'icon: [unclosed\n');
    const ext = buildExt(['docs', 'docs/guides', 'notes', 'blank', 'numeric', 'broken', 'plain']);
    const captured = await dispatch(ext, '/api/folder-icons', 'GET');
    expect(captured.status).toBe(200);
    expect(JSON.parse(captured.body)).toEqual({ icons: { docs: '📚', 'docs/guides': '🧭' } });
  });

  test('skips a folder whose frontmatter.yml is a symlink', async () => {
    const secret = join(tmpDir, 'secret.yml');
    writeFileSync(secret, 'icon: "🔑"\n');
    mkdirSync(join(contentDir, 'linked', '.gitquire'), { recursive: true });
    symlinkSync(secret, join(contentDir, 'linked', '.gitquire', 'frontmatter.yml'));
    const ext = buildExt(['linked']);
    const captured = await dispatch(ext, '/api/folder-icons', 'GET');
    expect(JSON.parse(captured.body)).toEqual({ icons: {} });
  });

  test('a folder-config PUT signals the files channel so trees refetch icons', async () => {
    const ext = buildExt(['plain']);
    const put = await dispatch(ext, '/api/folder-config', 'PUT', {
      path: 'plain',
      frontmatter: { icon: '🗂️' },
    });
    expect(put.status).toBe(200);
    expect(signals).toContain('files');
    const captured = await dispatch(ext, '/api/folder-icons', 'GET');
    expect(JSON.parse(captured.body)).toEqual({ icons: { plain: '🗂️' } });
  });
});
