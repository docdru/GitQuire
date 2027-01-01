import type { IncomingMessage } from 'node:http';
import type { SessionUser } from '../access-gate.ts';
import { type AskDoor, DoorUnavailableError } from '../people/door-client.ts';
import { ticketOfRequest } from '../people/ticket.ts';
import type { AiServer } from './ai-server.ts';
import type { StoredKeyInfo } from './key-store.ts';
import type { ChatProvider } from './models.ts';
import type { UsageEntry, UsageReport } from './usage.ts';

export interface ChatKeys {
  info(req: IncomingMessage, user: SessionUser): Promise<Record<ChatProvider, StoredKeyInfo>>;
  get(req: IncomingMessage, user: SessionUser, provider: ChatProvider): Promise<string | undefined>;
  set(
    req: IncomingMessage,
    user: SessionUser,
    provider: ChatProvider,
    key: string,
    now: Date,
  ): Promise<StoredKeyInfo>;
  remove(req: IncomingMessage, user: SessionUser, provider: ChatProvider): Promise<void>;
}

export interface ChatUsage {
  add(req: IncomingMessage, user: SessionUser, entry: UsageEntry): Promise<void>;
  report(req: IncomingMessage, user: SessionUser, now: Date): Promise<UsageReport>;
  purgeExpired(now: Date): number;
}

export interface StoredOwnAiServer {
  server: AiServer;
  key: StoredKeyInfo;
}

export interface OwnAiServers {
  info(req: IncomingMessage, user: SessionUser): Promise<StoredOwnAiServer | undefined>;
  secret(
    req: IncomingMessage,
    user: SessionUser,
  ): Promise<{ server: AiServer; key: string } | undefined>;
  save(
    req: IncomingMessage,
    user: SessionUser,
    server: AiServer,
    key: string,
  ): Promise<StoredOwnAiServer>;
  remove(req: IncomingMessage, user: SessionUser): Promise<void>;
}

function ticket(req: IncomingMessage): string {
  const found = ticketOfRequest(req);
  if (found === undefined) throw new DoorUnavailableError('This request carries no person ticket.');
  return found;
}

async function answered<T>(ask: ReturnType<AskDoor>): Promise<T> {
  const answer = await ask;
  if (answer.status !== 200) {
    throw new DoorUnavailableError(`The front door answered ${answer.status}.`);
  }
  return answer.body as T;
}

export function doorChatKeys(ask: AskDoor): ChatKeys {
  return {
    info: (req) => answered(ask('GET', 'ai-keys', ticket(req))),
    get: async (req, _user, provider) =>
      (await answered<{ key: string | null }>(ask('GET', `ai-keys/${provider}`, ticket(req))))
        .key ?? undefined,
    set: (req, _user, provider, key) =>
      answered(ask('PUT', `ai-keys/${provider}`, ticket(req), { key })),
    remove: async (req, _user, provider) => {
      await answered(ask('DELETE', `ai-keys/${provider}`, ticket(req)));
    },
  };
}

export function doorChatUsage(ask: AskDoor): ChatUsage {
  return {
    add: async (req, _user, entry) => {
      await answered(ask('POST', 'ai-usage', ticket(req), { entry }));
    },
    report: (req) => answered(ask('GET', 'ai-usage', ticket(req))),
    purgeExpired: () => 0,
  };
}

export function doorOwnAiServers(ask: AskDoor): OwnAiServers {
  return {
    info: async (req) =>
      (await answered<StoredOwnAiServer | null>(ask('GET', 'ai-server', ticket(req)))) ?? undefined,
    secret: async (req) =>
      (await answered<{ server: AiServer; key: string } | null>(
        ask('GET', 'ai-server/key', ticket(req)),
      )) ?? undefined,
    save: (req, _user, server, key) =>
      answered(ask('PUT', 'ai-server', ticket(req), { server, key })),
    remove: async (req) => {
      await answered(ask('DELETE', 'ai-server', ticket(req)));
    },
  };
}
