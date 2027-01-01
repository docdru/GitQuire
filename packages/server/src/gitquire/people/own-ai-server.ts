import { type AiServer, ownAiServerFields, ownAiServerFrom } from '../chat/ai-server.ts';
import { keyHint, normalizeApiKey, type StoredKeyInfo } from '../chat/key-store.ts';
import type { StoredOwnAiServer } from '../chat/person-data.ts';
import type { PersonAnswer, PersonQuestion } from '../front-door/person-socket.ts';
import { createSealer, isSealedText, type SealedText } from '../sealing.ts';
import type { PeopleStore } from './store.ts';

const SEAL_INFO = 'gitquire-own-ai-server-v1';
const FILE = 'ai-server.json';

interface StoredFile {
  server: AiServer;
  savedAt: string;
  key?: SealedText & { hint: string };
}

function serverFrom(raw: unknown): AiServer | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const server = raw as AiServer;
  if (!Array.isArray(server.models)) return undefined;
  try {
    return ownAiServerFrom(ownAiServerFields(server));
  } catch {
    return undefined;
  }
}

function parseFile(raw: unknown): StoredFile | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const file = raw as Record<string, unknown>;
  const server = serverFrom(file.server);
  if (server === undefined) return undefined;
  const savedAt = typeof file.savedAt === 'string' ? file.savedAt : '';
  if (file.key === undefined) return { server, savedAt };
  const hint = (file.key as { hint?: unknown } | null)?.hint;
  if (!isSealedText(file.key) || typeof hint !== 'string') return undefined;
  const { iv, tag, data } = file.key;
  return { server, savedAt, key: { iv, tag, data, hint } };
}

export function ownAiServerAnswers(
  store: PeopleStore,
  secret: string,
  now: () => Date = () => new Date(),
): (question: PersonQuestion) => PersonAnswer {
  const sealer = createSealer(secret, SEAL_INFO);
  const context = (person: string, server: AiServer) => `${person}:${server.baseUrl}`;

  function keyOf(person: string, file: StoredFile): string | undefined {
    return file.key === undefined ? '' : sealer.open(file.key, context(person, file.server));
  }

  function infoOf(person: string, file: StoredFile): StoredOwnAiServer {
    const readable = keyOf(person, file) !== undefined;
    const key: StoredKeyInfo = {
      configured: readable,
      hint: file.key?.hint ?? null,
      savedAt: file.savedAt,
      ...(readable ? {} : { unreadable: true }),
    };
    return { server: file.server, key };
  }

  return ({ person, method, path, body }) => {
    if (path !== 'ai-server' && path !== 'ai-server/key') return undefined;
    const file = store.readJson(person, FILE, parseFile);
    if (method === 'GET') {
      if (file === undefined) return { status: 200, body: null };
      if (path === 'ai-server') return { status: 200, body: infoOf(person, file) };
      const key = keyOf(person, file);
      return { status: 200, body: key === undefined ? null : { server: file.server, key } };
    }
    if (path !== 'ai-server') return undefined;
    if (method === 'DELETE') {
      store.remove(person, FILE);
      return { status: 200, body: { removed: true } };
    }
    if (method !== 'PUT') return undefined;
    const server = serverFrom(body.server);
    if (server === undefined || typeof body.key !== 'string') {
      return { status: 400, body: { error: 'invalid-server' } };
    }
    const key = body.key === '' ? '' : normalizeApiKey(body.key);
    const next: StoredFile = {
      server,
      savedAt: now().toISOString(),
      ...(key === ''
        ? {}
        : { key: { ...sealer.seal(key, context(person, server)), hint: keyHint(key) } }),
    };
    store.updateJson<StoredFile | undefined>(person, FILE, parseFile, () => next);
    return { status: 200, body: infoOf(person, next) };
  };
}
