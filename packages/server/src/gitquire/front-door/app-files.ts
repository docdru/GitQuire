import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, relative, resolve, sep } from 'node:path';
import { createAppShellPolicies } from '@gitquire/core/server';
import { isAppIconPath } from '../app-icons.ts';

const IMMUTABLE = 'public, max-age=31536000, immutable';
const REVALIDATE = 'no-cache';
const HASHED_NAME = /-[A-Za-z0-9_-]{8,}\.(?!html?$)[A-Za-z0-9]+$/;
const SHELL_FIRST_FOLDERS = ['/assets/', '/excalidraw-assets/'];
const MANIFEST = 'precompressed.json';
const ENCODINGS = [
  { name: 'br', suffix: '.br' },
  { name: 'gzip', suffix: '.gz' },
] as const;

type Encoding = (typeof ENCODINGS)[number]['name'];

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

interface AppFile {
  path: string;
  size: number;
  mtimeMs: number;
  etag: string;
  type: string;
  cacheControl: string;
  encoded: Partial<Record<Encoding, { path: string; size: number }>>;
}

export interface AppFiles {
  readonly dir: string;
  isShellFirst(path: string): boolean;
  has(path: string): boolean;
  serve(req: IncomingMessage, res: ServerResponse, path: string): boolean;
}

function listFiles(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

function webPath(root: string, file: string): string {
  return `/${relative(root, file).split(sep).join('/')}`;
}

function contentTypeOf(path: string): string {
  return CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

export function acceptedEncodings(header: string | string[] | undefined): Encoding[] {
  const weighted: Array<{ name: Encoding; q: number; order: number }> = [];
  const text = Array.isArray(header) ? header.join(',') : (header ?? '');
  for (const part of text.split(',')) {
    const [name = '', ...params] = part.trim().toLowerCase().split(';');
    const given = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    const q = given === undefined ? 1 : Number(given.slice(2));
    if (!(q > 0)) continue;
    if (name === 'br' || name === 'gzip') weighted.push({ name, q, order: weighted.length });
  }
  return weighted
    .sort((a, b) => b.q - a.q || (a.name === 'br' ? -1 : b.name === 'br' ? 1 : a.order - b.order))
    .map(({ name }) => name);
}

function etagMatches(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false;
  return header
    .split(',')
    .map((tag) =>
      tag
        .trim()
        .replace(/^W\//, '')
        .replace(/-(?:br|gzip)"$/, '"'),
    )
    .some((tag) => tag === etag || tag === '*');
}

function codedEtag(etag: string, coding: Encoding | undefined): string {
  return coding === undefined ? etag : `${etag.slice(0, -1)}-${coding}"`;
}

function readManifest(path: string): Map<string, string> {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (parsed === null || typeof parsed !== 'object') return new Map();
    return new Map(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  } catch {
    return new Map();
  }
}

export function createAppFiles(
  dir: string,
  onPolicyFailure: (err: unknown, file: string) => void = () => {},
): AppFiles {
  const root = resolve(dir);
  const policyFor = createAppShellPolicies(root, ({ err, file }) => onPolicyFailure(err, file));
  const all = listFiles(root);
  const present = new Set(all);
  const sources = readManifest(join(root, MANIFEST));
  const files = new Map<string, AppFile>();
  for (const file of all) {
    if (file === join(root, MANIFEST)) continue;
    if (
      ENCODINGS.some(
        ({ suffix }) => file.endsWith(suffix) && present.has(file.slice(0, -suffix.length)),
      )
    ) {
      continue;
    }
    const stats = statSync(file);
    const path = webPath(root, file);
    const hashed = path.startsWith('/assets/') && HASHED_NAME.test(path);
    files.set(path, {
      path: file,
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      etag: '',
      type: contentTypeOf(file),
      cacheControl: hashed ? IMMUTABLE : REVALIDATE,
      encoded: {},
    });
  }

  function settled(file: AppFile): AppFile {
    if (file.etag !== '') return file;
    const fullDigest = createHash('sha256').update(readFileSync(file.path)).digest('base64url');
    file.etag = `"${fullDigest.slice(0, 27)}"`;
    if (sources.get(webPath(root, file.path).slice(1)) === fullDigest) {
      for (const { name, suffix } of ENCODINGS) {
        if (!present.has(`${file.path}${suffix}`)) continue;
        file.encoded[name] = {
          path: `${file.path}${suffix}`,
          size: statSync(`${file.path}${suffix}`).size,
        };
      }
    }
    return file;
  }
  const index = files.get('/index.html');
  if (index !== undefined) files.set('/', index);

  function lookup(path: string): AppFile | undefined {
    if (path.includes('\0') || path.includes('\\')) return undefined;
    return files.get(path);
  }

  return {
    dir: root,
    isShellFirst(path) {
      return (
        lookup(path) !== undefined &&
        (SHELL_FIRST_FOLDERS.some((folder) => path.startsWith(folder)) || isAppIconPath(path))
      );
    },
    has(path) {
      return lookup(path) !== undefined;
    },
    serve(req, res, path) {
      const listed = lookup(path);
      if (listed === undefined) return false;
      const file = settled(listed);
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' });
        res.end();
        return true;
      }
      const headers: Record<string, string> = {
        'Content-Type': file.type,
        'Cache-Control': file.cacheControl,
        ETag: file.etag,
        'Last-Modified': new Date(file.mtimeMs).toUTCString(),
        'X-Content-Type-Options': 'nosniff',
      };
      if (file.type.startsWith('text/html')) {
        const policy = policyFor({
          file: file.path,
          stats: { size: file.size, mtimeMs: file.mtimeMs },
        });
        if (policy !== undefined) headers['Content-Security-Policy'] = policy;
      }
      const variants = ENCODINGS.filter(({ name }) => file.encoded[name] !== undefined);
      if (variants.length > 0) headers.Vary = 'Accept-Encoding';
      const accepted = acceptedEncodings(req.headers['accept-encoding']);
      const chosenName = accepted.find((name) => file.encoded[name] !== undefined);
      const chosen = variants.find(({ name }) => name === chosenName);
      const body = chosen === undefined ? undefined : file.encoded[chosen.name];
      if (chosen !== undefined && body !== undefined)
        headers.ETag = codedEtag(file.etag, chosen.name);
      const ifNoneMatch = req.headers['if-none-match'];
      if (etagMatches(typeof ifNoneMatch === 'string' ? ifNoneMatch : undefined, file.etag)) {
        const { 'Content-Type': _type, ...notModified } = headers;
        res.writeHead(304, notModified);
        res.end();
        return true;
      }
      if (chosen !== undefined && body !== undefined) {
        headers['Content-Encoding'] = chosen.name;
        headers['Content-Length'] = String(body.size);
      } else {
        headers['Content-Length'] = String(file.size);
      }
      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        res.end();
        return true;
      }
      const stream = createReadStream(body?.path ?? file.path);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
      return true;
    },
  };
}
