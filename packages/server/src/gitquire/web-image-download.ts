import { createHash } from 'node:crypto';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { IMAGE_EXTENSIONS } from '@gitquire/core/constants/upload';
import { type HostResolver, pinnedLookup, type ResolvedAddress } from '../net/resolve-host.ts';
import { detectFileType, SNIFF_HEAD_BYTES } from '../services/assets.ts';
import { admitChatWebhook } from './chat-webhook-guard.ts';

const MAX_REDIRECTS = 5;
const NO_LISTED_HOSTS: ReadonlySet<string> = new Set();

export type WebImageFailure = 'not-allowed' | 'not-found' | 'not-an-image' | 'too-large' | 'failed';

export interface DownloadedImage {
  bytes: Buffer;
  sha: string;
  extension: string;
}

export type WebImageResult =
  | { ok: true; image: DownloadedImage }
  | { ok: false; reason: WebImageFailure; cause?: unknown };

export type WebImageRequest = (
  url: URL,
  pinned: ResolvedAddress | undefined,
  signal: AbortSignal,
) => Promise<IncomingMessage>;

export interface WebImageDownloadOptions {
  maxBytes: number;
  signal: AbortSignal;
  resolve?: HostResolver;
  request?: WebImageRequest;
}

const requestPinned: WebImageRequest = (url, pinned, signal) => {
  const secure = url.protocol === 'https:';
  const options: RequestOptions = {
    agent: false,
    signal,
    headers: {
      Accept: 'image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8',
      'Accept-Encoding': 'identity',
      'User-Agent': 'Mozilla/5.0 (compatible; GitQuire)',
    },
  };
  if (pinned !== undefined) options.lookup = pinnedLookup(pinned);
  return new Promise((resolve, reject) => {
    const req = (secure ? httpsRequest : httpRequest)(url, options, resolve);
    req.on('error', reject);
    req.end();
  });
};

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

async function readBody(res: IncomingMessage, maxBytes: number): Promise<Buffer | undefined> {
  if (Number(res.headers['content-length'] ?? 0) > maxBytes) {
    res.destroy();
    return undefined;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) {
      res.destroy();
      return undefined;
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export async function downloadWebImage(
  address: string,
  options: WebImageDownloadOptions,
): Promise<WebImageResult> {
  const send = options.request ?? requestPinned;
  let url = new URL(address);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      options.signal.throwIfAborted();
      if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        return { ok: false, reason: 'not-allowed' };
      }
      const admitted = await untilAborted(
        admitChatWebhook(url, {
          hosts: NO_LISTED_HOSTS,
          ...(options.resolve ? { resolve: options.resolve } : {}),
        }),
        options.signal,
      );
      if (!admitted.ok) {
        return {
          ok: false,
          reason: admitted.error === 'private-address' ? 'not-allowed' : 'not-found',
        };
      }
      const res = await send(url, admitted.pinned, options.signal);
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (status >= 300 && status < 400 && location !== undefined) {
        res.destroy();
        url = new URL(location, url);
        continue;
      }
      if (status !== 200) {
        res.destroy();
        return { ok: false, reason: status === 404 || status === 410 ? 'not-found' : 'failed' };
      }
      const bytes = await readBody(res, options.maxBytes);
      if (bytes === undefined) return { ok: false, reason: 'too-large' };
      const detected = await detectFileType(bytes.subarray(0, SNIFF_HEAD_BYTES));
      if (!detected?.mime.startsWith('image/') || !IMAGE_EXTENSIONS.has(detected.ext)) {
        return { ok: false, reason: 'not-an-image' };
      }
      const sha = createHash('sha256').update(bytes).digest('hex');
      return { ok: true, image: { bytes, sha, extension: detected.ext } };
    }
    return { ok: false, reason: 'failed' };
  } catch (cause) {
    return { ok: false, reason: 'failed', cause };
  }
}
