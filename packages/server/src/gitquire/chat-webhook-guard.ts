import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import {
  type HostResolver,
  pinnedLookup,
  type ResolvedAddress,
  resolveHostAddresses,
} from '../link-preview/guarded-fetch.ts';
import { classifyHost, isPublicUnicastIp } from '../link-preview/ip-classifier.ts';
import { type ChatPost, ChatPostError } from './chat-notifier.ts';

type Env = Readonly<Record<string, string | undefined>>;

const CHAT_WEBHOOK_HOSTS_ENV = 'GITQUIRE_CHAT_WEBHOOK_HOSTS';
const MAX_URL_LENGTH = 2048;
const POST_TIMEOUT_MS = 10_000;
const HOST_PATTERN = /^[a-z0-9.:-]+$/;

export type ChatWebhookUrlError = 'invalid-url' | 'not-https' | 'private-address' | 'unresolvable';

export interface ChatWebhookGuardOptions {
  hosts: ReadonlySet<string>;
  resolve?: HostResolver;
}

export type ChatWebhookAdmission =
  | { ok: true; pinned: ResolvedAddress | undefined }
  | { ok: false; error: 'private-address' | 'unresolvable' };

function bareHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
}

export function chatWebhookHostsFromEnv(env: Env): ReadonlySet<string> {
  const raw = env[CHAT_WEBHOOK_HOSTS_ENV] ?? '';
  return new Set(
    raw
      .split(/[\s,]+/)
      .map(bareHost)
      .filter((host) => host !== '' && HOST_PATTERN.test(host)),
  );
}

export function parseOwnWebhookUrl(
  raw: unknown,
): { ok: true; url: URL } | { ok: false; error: 'invalid-url' | 'not-https' } {
  if (typeof raw !== 'string') return { ok: false, error: 'invalid-url' };
  const text = raw.trim();
  if (text === '' || text.length > MAX_URL_LENGTH) return { ok: false, error: 'invalid-url' };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: 'invalid-url' };
  }
  if (url.username !== '' || url.password !== '' || url.hostname === '') {
    return { ok: false, error: 'invalid-url' };
  }
  if (url.protocol !== 'https:') return { ok: false, error: 'not-https' };
  return { ok: true, url };
}

export async function admitChatWebhook(
  url: URL,
  options: ChatWebhookGuardOptions,
): Promise<ChatWebhookAdmission> {
  const host = bareHost(url.hostname);
  const listed = options.hosts.has(host);
  const literal = classifyHost(host);
  if (literal.kind === 'ip-literal') {
    return listed || literal.allowed
      ? { ok: true, pinned: undefined }
      : { ok: false, error: 'private-address' };
  }
  let records: ResolvedAddress[];
  try {
    records = await (options.resolve ?? resolveHostAddresses)(host);
  } catch {
    return { ok: false, error: 'unresolvable' };
  }
  const first = records[0];
  if (first === undefined) return { ok: false, error: 'unresolvable' };
  if (!listed && records.some((record) => !isPublicUnicastIp(record.address))) {
    return { ok: false, error: 'private-address' };
  }
  return {
    ok: true,
    pinned: { address: first.address, family: first.address.includes(':') ? 6 : 4 },
  };
}

export async function checkChatWebhookUrl(
  raw: unknown,
  options: ChatWebhookGuardOptions,
): Promise<{ ok: true; url: string } | { ok: false; error: ChatWebhookUrlError }> {
  const parsed = parseOwnWebhookUrl(raw);
  if (!parsed.ok) return parsed;
  const admitted = await admitChatWebhook(parsed.url, options);
  if (!admitted.ok) return admitted;
  return { ok: true, url: parsed.url.toString() };
}

function readText(res: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    res.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= 4096) chunks.push(chunk);
    });
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    res.on('error', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

export function postPinned(
  url: URL,
  pinned: ResolvedAddress | undefined,
  payload: unknown,
  timeoutMs = POST_TIMEOUT_MS,
): Promise<void> {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const secure = url.protocol === 'https:';
  const options: RequestOptions = {
    method: 'POST',
    agent: false,
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'Content-Type': 'application/json', 'Content-Length': String(body.length) },
  };
  if (pinned !== undefined) {
    options.lookup = pinnedLookup(pinned);
    if (secure) options.servername = url.hostname;
  }
  return new Promise((resolve, reject) => {
    const req = (secure ? httpsRequest : httpRequest)(url, options, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 200 && status < 300) {
        res.resume();
        res.on('end', () => resolve());
        res.on('error', () => resolve());
        return;
      }
      if (status >= 300 && status < 400) {
        res.resume();
        reject(
          new ChatPostError(
            `The chat webhook answered ${status} with a redirect, which GitQuire does not follow.`,
            status,
          ),
        );
        return;
      }
      readText(res).then((text) => {
        const detail = text.trim().slice(0, 200);
        reject(
          new ChatPostError(
            `The chat webhook answered ${status}${detail === '' ? '' : `: ${detail}`}.`,
            status,
          ),
        );
      });
    });
    req.on('error', (err) => {
      const code = (err as { code?: unknown }).code;
      reject(
        new ChatPostError(typeof code === 'string' ? `${err.message} (${code})` : err.message),
      );
    });
    req.end(body);
  });
}

export function createGuardedChatPost(
  options: ChatWebhookGuardOptions & {
    send?: (url: URL, pinned: ResolvedAddress | undefined, payload: unknown) => Promise<void>;
  },
): ChatPost {
  const send = options.send ?? ((url, pinned, payload) => postPinned(url, pinned, payload));
  return async (raw, payload) => {
    const parsed = parseOwnWebhookUrl(raw);
    if (!parsed.ok) {
      throw new ChatPostError('The chat address is not a valid https:// address.');
    }
    const admitted = await admitChatWebhook(parsed.url, options);
    if (!admitted.ok) {
      throw new ChatPostError(
        admitted.error === 'private-address'
          ? 'The chat address points to a private or local network address, which is not allowed.'
          : `The chat address ${parsed.url.host} could not be looked up.`,
      );
    }
    await send(parsed.url, admitted.pinned, payload);
  };
}
