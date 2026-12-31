import type { IncomingMessage } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { type HostResolver, pinnedLookup, type ResolvedAddress } from '../net/resolve-host.ts';
import { admitChatWebhook } from './chat-webhook-guard.ts';

export const MAX_CLIENT_METADATA_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = 5000;
const NO_LISTED_HOSTS: ReadonlySet<string> = new Set();

export type ReadClientMetadata = (url: URL) => Promise<string>;

type Get = (
  url: URL,
  options: RequestOptions,
  answer: (res: IncomingMessage) => void,
) => {
  on: (event: 'error', listener: (err: Error) => void) => unknown;
  end: () => unknown;
};

export function getPinned(
  url: URL,
  pinned: ResolvedAddress,
  signal: AbortSignal,
  get: Get = httpsRequest,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = get(
      url,
      {
        method: 'GET',
        agent: false,
        signal,
        servername: url.hostname,
        lookup: pinnedLookup(pinned),
        headers: { Accept: 'application/json', 'User-Agent': 'GitQuire' },
      },
      (res) => {
        const refuse = (message: string): void => {
          res.destroy();
          reject(new Error(message));
        };
        if (res.statusCode !== 200) {
          refuse(`The client metadata answered ${res.statusCode ?? 0}.`);
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_CLIENT_METADATA_BYTES) refuse('The client metadata is too large.');
          else chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function orAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    work.then(resolve, reject);
  });
}

export function createClientMetadataReader(
  options: { resolve?: HostResolver; get?: typeof getPinned } = {},
): ReadClientMetadata {
  const get = options.get ?? getPinned;
  return async (url) => {
    if (url.protocol !== 'https:' || url.port !== '') {
      throw new Error('Client metadata is read over https on the standard port only.');
    }
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const admitted = await orAborted(
      admitChatWebhook(url, { hosts: NO_LISTED_HOSTS, resolve: options.resolve }),
      signal,
    );
    if (!admitted.ok || admitted.pinned === undefined) {
      throw new Error('The client metadata address is not a public host.');
    }
    return get(url, admitted.pinned, signal);
  };
}
