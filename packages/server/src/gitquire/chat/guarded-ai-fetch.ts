import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { Readable, Transform } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { type HostResolver, pinnedLookup, type ResolvedAddress } from '../../net/resolve-host.ts';
import { admitChatWebhook } from '../chat-webhook-guard.ts';
import { type Fetch, ProviderError } from './providers.ts';

const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_ANSWER_BYTES = 20 * 1024 * 1024;

export interface GuardedAiFetchOptions {
  hosts: ReadonlySet<string>;
  resolve?: HostResolver;
  maxAnswerBytes?: number;
}

function notAllowed(message: string): ProviderError {
  return new ProviderError('address-not-allowed', message);
}

async function admit(
  url: URL,
  options: GuardedAiFetchOptions,
): Promise<ResolvedAddress | undefined> {
  const host = url.hostname.replace(/\.$/, '');
  const port = url.port === '' ? (url.protocol === 'https:' ? '443' : '80') : url.port;
  const listed = options.hosts.has(`${host}:${port}`);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && listed)) {
    throw notAllowed('The address must start with https://.');
  }
  const admitted = await admitChatWebhook(url, {
    hosts: listed ? new Set([host]) : new Set(),
    ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
  });
  if (admitted.ok) return admitted.pinned;
  if (admitted.error === 'unresolvable') {
    throw new ProviderError('network', `The host ${url.hostname} was not found.`);
  }
  throw notAllowed(
    'This address is on a private or local network, which the wiki server does not call. Whoever runs the server can allow it with GITQUIRE_AI_SERVER_HOSTS.',
  );
}

function capped(maxBytes: number): Transform {
  let size = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > maxBytes) done(new Error('The answer is too large.'));
      else done(null, chunk);
    },
  });
}

function send(
  url: URL,
  pinned: ResolvedAddress | undefined,
  init: RequestInit,
): Promise<IncomingMessage> {
  const secure = url.protocol === 'https:';
  const options: RequestOptions = {
    method: init.method ?? 'GET',
    agent: false,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      'accept-encoding': 'identity',
    },
    ...(init.signal ? { signal: init.signal } : {}),
    ...(pinned === undefined ? {} : { lookup: pinnedLookup(pinned) }),
  };
  return new Promise((resolve, reject) => {
    const req = (secure ? httpsRequest : httpRequest)(url, options, resolve);
    req.setTimeout(IDLE_TIMEOUT_MS, () => req.destroy(new Error('No answer in time.')));
    req.on('error', reject);
    req.end(init.body ?? undefined);
  });
}

export function createGuardedAiFetch(options: GuardedAiFetchOptions): Fetch {
  const guarded = async (address: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(address);
    const pinned = await admit(url, options);
    init.signal?.throwIfAborted();
    const res = await send(url, pinned, init);
    const status = res.statusCode ?? 0;
    if (status < 200 || status > 599 || (status >= 300 && status < 400)) {
      res.destroy();
      throw new ProviderError(
        'network',
        `The AI server answered with HTTP ${status}, which GitQuire does not follow.`,
      );
    }
    const contentType = res.headers['content-type'];
    const headers = contentType === undefined ? undefined : { 'content-type': contentType };
    if (status === 204 || status === 205) {
      res.resume();
      return new Response(null, { status, headers });
    }
    const body = capped(options.maxAnswerBytes ?? MAX_ANSWER_BYTES);
    res.on('error', (err) => body.destroy(err));
    body.on('close', () => res.destroy());
    res.pipe(body);
    return new Response(Readable.toWeb(body) as ReadableStream<Uint8Array> as never, {
      status,
      headers,
    });
  };
  return guarded as unknown as Fetch;
}
