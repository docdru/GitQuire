import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export function pathOf(req: IncomingMessage): { path: string; search: string } {
  const url = new URL(req.url ?? '/', 'http://gitquire.invalid');
  return { path: url.pathname, search: url.search };
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const PAGE_STYLE =
  'body{font-family:system-ui,sans-serif;max-width:40rem;margin:15vh auto;padding:0 1.5rem;line-height:1.5;color:#1f2328}a{color:#0969da}code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.85em}pre{background:#f6f8fa;padding:.75rem;border-radius:6px;overflow-x:auto;white-space:pre-wrap;word-break:break-all}table{border-collapse:collapse;width:100%;font-size:.9em}td,th{text-align:left;padding:.35rem .5rem;border-bottom:1px solid #d0d7de;vertical-align:top}button{font:inherit;padding:.3rem .8rem;cursor:pointer}input[type=text]{font:inherit;padding:.3rem;width:100%;box-sizing:border-box}.muted{color:#59636e;font-size:.9em}.wikis{border:1px solid #d0d7de;border-radius:6px;margin:1rem 0;padding:.5rem 1rem}.wiki-list{margin:.25rem 0 .25rem 1.5rem}.wiki-list label{display:block;overflow-wrap:anywhere}#wikis-only:not(:checked)~.wiki-list{display:none}';

export function htmlDocument(title: string, style: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icons/gitquire-180.png"><meta name="theme-color" content="#0f766e"><title>${escapeHtml(title)} · GitQuire</title><style>${style}</style></head><body>${body}</body></html>`;
}

export function pageSecurityHeaders(inlineScripts: readonly string[] = []): Record<string, string> {
  const scripts = inlineScripts.map(
    (script) => ` 'sha256-${createHash('sha256').update(script).digest('base64')}'`,
  );
  return {
    'Content-Security-Policy': [
      "default-src 'self'",
      `script-src 'self'${scripts.join('')}`,
      "style-src 'self' 'unsafe-inline'",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ].join('; '),
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  };
}

export function sendHtmlDocument(
  res: ServerResponse,
  status: number,
  document: string,
  headers: Record<string, string | string[]> = {},
): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    ...pageSecurityHeaders(),
    ...headers,
  });
  res.end(document);
}

export function sendHtml(
  res: ServerResponse,
  status: number,
  title: string,
  body: string,
  headers: Record<string, string | string[]> = {},
): void {
  sendHtmlDocument(
    res,
    status,
    htmlDocument(title, PAGE_STYLE, `<h1>${escapeHtml(title)}</h1>${body}`),
    headers,
  );
}

export function sendJson(
  res: ServerResponse,
  status: number,
  value: unknown,
  headers: Record<string, string | string[]> = {},
): void {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(value));
}

export function redirect(
  res: ServerResponse,
  location: string,
  headers: Record<string, string | string[]> = {},
): void {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...headers });
  res.end();
}

export function wantsHtml(req: IncomingMessage): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  return (req.headers.accept ?? '').includes('text/html');
}

export function bearerToken(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  if (header === undefined) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match === null ? undefined : match[1].trim();
}

const MAX_FORM_BYTES = 16 * 1024;

async function readSmallBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    size += buffer.length;
    if (size > MAX_FORM_BYTES) throw new Error('form-too-large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  return new URLSearchParams(await readSmallBody(req));
}

export async function readJsonObject(
  req: IncomingMessage,
): Promise<Record<string, unknown> | undefined> {
  const text = await readSmallBody(req);
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function isSameOriginRequest(req: IncomingMessage, externalUrl: URL): boolean {
  const origin = req.headers.origin;
  if (origin === undefined || origin === 'null') {
    const referer = req.headers.referer;
    if (referer === undefined) return false;
    try {
      return new URL(referer).origin === externalUrl.origin;
    } catch {
      return false;
    }
  }
  return origin === externalUrl.origin;
}
