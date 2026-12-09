import { request } from 'node:http';
import type { HostResolver } from '../link-preview/guarded-fetch.ts';
import {
  type ChatConfigResult,
  type ChatFormat,
  type ChatPost,
  type ChatTargetProvider,
  chatMessageContext,
  resolveChatConfig,
} from './chat-notifier.ts';
import {
  type ChatWebhookUrlError,
  chatWebhookHostsFromEnv,
  checkChatWebhookUrl,
  createGuardedChatPost,
} from './chat-webhook-guard.ts';
import {
  type ChatWebhookStore,
  chatWebhookPath,
  createChatWebhookStore,
} from './chat-webhook-store.ts';
import { CHAT_WEBHOOK_KEY_PATH, DOOR_TOKEN_SOCKET_ENV } from './door-token.ts';
import { internalRequestHeaders } from './internal-request.ts';
import { MIN_SEAL_SECRET_LENGTH } from './sealing.ts';

type Env = Readonly<Record<string, string | undefined>>;

const KEY_RETRY_MS = 60_000;

export const UNREADABLE_WEBHOOK_TEXT =
  "The wiki's own chat address can no longer be read; replace it in Wiki administration.";
export const KEY_UNAVAILABLE_TEXT =
  "GitQuire could not get the key that opens the wiki's chat address; it tries again in a minute.";
export const DAMAGED_WEBHOOK_TEXT =
  "The wiki's chat setting is damaged, so nothing is posted; set it again in Wiki administration.";

export interface ChatWebhookKey {
  current(): string | undefined;
  problem(): string | undefined;
  ready(): Promise<string | undefined>;
}

export function createChatWebhookKey(
  fetchKey: (() => Promise<string>) | undefined,
  now: () => number = Date.now,
): ChatWebhookKey {
  let key: string | undefined;
  let loading: Promise<string | undefined> | undefined;
  let failedAt: number | undefined;
  let failure: string | undefined;

  function ready(): Promise<string | undefined> {
    if (key !== undefined) return Promise.resolve(key);
    if (fetchKey === undefined) return Promise.resolve(undefined);
    if (loading !== undefined) return loading;
    if (failedAt !== undefined && now() - failedAt < KEY_RETRY_MS)
      return Promise.resolve(undefined);
    loading = fetchKey()
      .then((value) => {
        if (value.length < MIN_SEAL_SECRET_LENGTH) throw new Error('the key is too short');
        key = value;
        failure = undefined;
        failedAt = undefined;
        return value;
      })
      .catch(() => {
        failedAt = now();
        failure = KEY_UNAVAILABLE_TEXT;
        return undefined;
      })
      .finally(() => {
        loading = undefined;
      });
    return loading;
  }

  return {
    current: () => key,
    problem: () =>
      fetchKey === undefined
        ? 'This wiki cannot keep its own chat address, because it was not started by the front door.'
        : failure,
    ready,
  };
}

export function fetchChatWebhookKey(socket: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath: socket,
        path: CHAT_WEBHOOK_KEY_PATH,
        method: 'GET',
        headers: internalRequestHeaders(),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { key?: unknown };
            if (res.statusCode === 200 && typeof body.key === 'string') {
              resolve(body.key);
              return;
            }
          } catch {}
          reject(new Error(`the front door answered ${res.statusCode ?? 0}`));
        });
        res.on('error', reject);
      },
    );
    req.on('error', (err) => reject(new Error(`Could not reach the front door: ${err.message}`)));
    req.setTimeout(30_000, () => req.destroy(new Error('No answer in time.')));
    req.end();
  });
}

function chatWebhookKeyFromEnv(env: Env): ChatWebhookKey {
  const socket = env[DOOR_TOKEN_SOCKET_ENV]?.trim() ?? '';
  return createChatWebhookKey(socket === '' ? undefined : () => fetchChatWebhookKey(socket));
}

export interface ServerChatInfo {
  set: boolean;
  host?: string;
  format?: ChatFormat;
}

export function serverChatInfo(server: ChatConfigResult): ServerChatInfo {
  if (server.kind !== 'on') return { set: false };
  return { set: true, host: new URL(server.config.url).host, format: server.config.format };
}

export interface ChatTargetDeps {
  env: Env;
  store: ChatWebhookStore;
  key: ChatWebhookKey;
  ownPost: ChatPost;
  server?: ChatConfigResult;
  serverPost?: ChatPost;
}

export function createChatTargetProvider(deps: ChatTargetDeps): ChatTargetProvider {
  const server = deps.server ?? resolveChatConfig(deps.env);
  const context = chatMessageContext(deps.env);
  return () => {
    const read = deps.store.read();
    if (read.kind === 'damaged') return { kind: 'wait', problem: DAMAGED_WEBHOOK_TEXT };
    const setting = read.kind === 'set' ? read.setting : undefined;
    if (setting?.mode === 'off') return { kind: 'none' };
    if (setting?.mode === 'own') {
      if (deps.key.current() === undefined) {
        void deps.key.ready();
        const problem = deps.key.problem();
        return problem === undefined ? { kind: 'wait' } : { kind: 'wait', problem };
      }
      const url = deps.store.url();
      if (url === undefined || setting.own === undefined) {
        return { kind: 'wait', problem: UNREADABLE_WEBHOOK_TEXT };
      }
      return {
        kind: 'post',
        config: { url, format: setting.own.format, ...context },
        post: deps.ownPost,
      };
    }
    if (server.kind !== 'on') return { kind: 'none' };
    return {
      kind: 'post',
      config: server.config,
      ...(deps.serverPost === undefined ? {} : { post: deps.serverPost }),
    };
  };
}

export interface ChatWebhooks {
  store: ChatWebhookStore;
  key: ChatWebhookKey;
  hosts: ReadonlySet<string>;
  server: ChatConfigResult;
  ownPost: ChatPost;
  target: ChatTargetProvider;
  check: (
    raw: unknown,
  ) => Promise<{ ok: true; url: string } | { ok: false; error: ChatWebhookUrlError }>;
}

export function createChatWebhooks(options: {
  env: Env;
  projectDir: string;
  key?: ChatWebhookKey;
  resolve?: HostResolver;
  ownPost?: ChatPost;
  serverPost?: ChatPost;
}): ChatWebhooks {
  const key = options.key ?? chatWebhookKeyFromEnv(options.env);
  const hosts = chatWebhookHostsFromEnv(options.env);
  const guard = { hosts, ...(options.resolve === undefined ? {} : { resolve: options.resolve }) };
  const store = createChatWebhookStore(chatWebhookPath(options.projectDir), () => key.current());
  const server = resolveChatConfig(options.env);
  const ownPost = options.ownPost ?? createGuardedChatPost(guard);
  return {
    store,
    key,
    hosts,
    server,
    ownPost,
    target: createChatTargetProvider({
      env: options.env,
      store,
      key,
      ownPost,
      server,
      ...(options.serverPost === undefined ? {} : { serverPost: options.serverPost }),
    }),
    check: (raw) => checkChatWebhookUrl(raw, guard),
  };
}
