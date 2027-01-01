import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SharedAiKey } from '../chat/ai-server.ts';
import { doorChatKeys, doorChatUsage, doorOwnAiServers } from '../chat/person-data.ts';
import { createPersonSocketHandler } from '../front-door/person-socket.ts';
import { listenTokenSocket } from '../front-door/token-socket.ts';
import { INTERNAL_REQUEST_HEADER, internalSecret } from '../internal-request.ts';
import { personChatData, personKeyStore } from './chat-data.ts';
import { doorAsker } from './door-client.ts';
import { ownAiServerAnswers } from './own-ai-server.ts';
import { personSettings } from './settings.ts';
import { createPeopleStore } from './store.ts';
import { createPersonTickets, PERSON_TICKET_HEADER } from './ticket.ts';

const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';

async function door(options: { open?: () => boolean; sharedKey?: SharedAiKey } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gq-chat-data-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = createPeopleStore(join(dir, 'people'));
  const clock = { at: Date.parse('2026-11-25T10:00:00Z') };
  const tickets = createPersonTickets({ now: () => clock.at });
  const state = { wiki: 'github-1' };
  const data = personChatData(store, personKeyStore(store, 'p'.repeat(64)), {
    now: () => new Date('2026-11-25T10:00:00Z'),
    sharedKey: options.sharedKey,
  });
  const socket = await listenTokenSocket({
    person: createPersonSocketHandler({
      tickets,
      mayAsk: async () => options.open?.() ?? true,
      settings: personSettings(store),
      handlers: [data.answer, ownAiServerAnswers(store, 'p'.repeat(64))],
      log: silentLog,
    }),
    wikiOfSecret: (secret) => (secret === internalSecret() ? state.wiki : undefined),
    repoOf: () => undefined,
    tokenFor: async () => undefined,
    log: silentLog,
  });
  cleanups.push(() => socket.close());
  const ask = doorAsker(socket.path);
  const request = (wiki: string, person: string, from = wiki) => {
    state.wiki = from;
    return {
      headers: {
        [INTERNAL_REQUEST_HEADER]: internalSecret(),
        [PERSON_TICKET_HEADER]: tickets.issue(wiki, person, 'anna'),
      },
    } as unknown as IncomingMessage;
  };
  return {
    dir,
    store,
    data,
    clock,
    keys: doorChatKeys(ask),
    usage: doorChatUsage(ask),
    own: doorOwnAiServers(ask),
    request,
    state,
  };
}

const anna = { id: 5, login: 'anna', name: 'Anna', avatarUrl: '' };

describe('AI keys and token usage per person', () => {
  it('works in every wiki of the account once the key is entered in one', async () => {
    const { keys, request } = await door();
    await keys.set(request('github-1', 'github-5'), anna, 'claude', KEY, new Date());
    expect(await keys.get(request('github-2', 'github-5'), anna, 'claude')).toBe(KEY);
    const info = await keys.info(request('github-2', 'github-5'), anna);
    expect(info.claude).toMatchObject({ configured: true, hint: `…${KEY.slice(-4)}` });
    expect(JSON.stringify(info)).not.toContain(KEY);
  });

  it('gives a wiki process only the key of the person whose request it serves (P8)', async () => {
    const { keys, request } = await door();
    await keys.set(request('github-1', 'github-5'), anna, 'claude', KEY, new Date());
    expect(await keys.get(request('github-1', 'github-6'), anna, 'claude')).toBeUndefined();
    expect(await keys.get(request('github-1', 'forgejo-5'), anna, 'claude')).toBeUndefined();
    const unticketed = {
      headers: { [INTERNAL_REQUEST_HEADER]: internalSecret() },
    } as unknown as IncomingMessage;
    await expect(keys.get(unticketed, anna, 'claude')).rejects.toThrow('no person ticket');
  });

  it('writes the key only sealed, in the person’s own folder (P8)', async () => {
    const { dir, keys, request } = await door();
    await keys.set(request('github-1', 'github-5'), anna, 'claude', KEY, new Date());
    expect(readdirSync(join(dir, 'people', 'github-5'))).toEqual(['ai-keys.json']);
    expect(readFileSync(join(dir, 'people', 'github-5', 'ai-keys.json'), 'utf8')).not.toContain(
      KEY,
    );
    await keys.remove(request('github-2', 'github-5'), anna, 'claude');
    expect(await keys.get(request('github-1', 'github-5'), anna, 'claude')).toBeUndefined();
  });

  it('hands out the key the server provides, never shows it and lets nobody change it', async () => {
    const { keys, request, store } = await door({ sharedKey: { kind: 'key', key: 'shared-1234' } });
    const req = request('github-1', 'github-5');
    expect(await keys.get(req, anna, 'custom')).toBe('shared-1234');
    const info = await keys.info(req, anna);
    expect(info.custom).toEqual({ configured: true, hint: null, savedAt: null, shared: true });
    expect(info.claude.configured).toBe(false);
    await expect(keys.set(req, anna, 'custom', 'mine', new Date())).rejects.toThrow('409');
    await expect(keys.remove(req, anna, 'custom')).rejects.toThrow('409');
    expect(store.people()).toEqual([]);
  });

  it('says that no key is needed when the AI server takes none', async () => {
    const { keys, request } = await door({ sharedKey: { kind: 'not-needed' } });
    expect(await keys.get(request('github-1', 'github-5'), anna, 'custom')).toBe('');
  });

  it('counts usage over all wikis but lists chats only of the wiki it is asked in (P9)', async () => {
    const { usage, request } = await door();
    const entry = (chatId: string, title: string) => ({
      day: '2026-11-25',
      chatId,
      title,
      provider: 'claude' as const,
      model: 'claude-sonnet',
      inputTokens: 100,
      outputTokens: 10,
    });
    await usage.add(
      request('github-1', 'github-5'),
      anna,
      entry('chatAAAAAAAAAAAA', 'Budget in A'),
    );
    await usage.add(
      request('github-2', 'github-5'),
      anna,
      entry('chatBBBBBBBBBBBB', 'Secret plan in B'),
    );
    const inA = await usage.report(request('github-1', 'github-5'), anna, new Date());
    expect(inA.total).toEqual({ inputTokens: 200, outputTokens: 20 });
    expect(inA.chats.map((chat) => chat.title)).toEqual(['Budget in A']);
    expect(JSON.stringify(inA)).not.toContain('Secret plan');
  });

  it('refuses a ticket of another wiki and a person who lost access (P8)', async () => {
    let open = true;
    const { keys, request } = await door({ open: () => open });
    await keys.set(request('github-1', 'github-5'), anna, 'claude', KEY, new Date());
    await expect(
      keys.get(request('github-1', 'github-5', 'github-2'), anna, 'claude'),
    ).rejects.toThrow('403');
    open = false;
    await expect(keys.get(request('github-1', 'github-5'), anna, 'claude')).rejects.toThrow('403');
  });

  it('still records the usage of a long chat after the ticket ran out, but no key', async () => {
    const { keys, usage, request, clock } = await door();
    const inA = request('github-1', 'github-5');
    clock.at += 20 * 60 * 1000;
    await usage.add(inA, anna, {
      day: '2026-11-25',
      chatId: 'chatAAAAAAAAAAAA',
      title: 'Long',
      provider: 'claude',
      model: 'claude-sonnet',
      inputTokens: 5,
      outputTokens: 1,
    });
    await expect(keys.get(inA, anna, 'claude')).rejects.toThrow('403');
    expect((await usage.report(request('github-1', 'github-5'), anna, new Date())).total).toEqual({
      inputTokens: 5,
      outputTokens: 1,
    });
  });

  it('refuses usage dated in the future and drops expired usage on a purge', async () => {
    const { usage, request, data } = await door();
    const entry = {
      chatId: 'chatAAAAAAAAAAAA',
      title: 'x',
      provider: 'claude' as const,
      model: 'm',
      inputTokens: 1,
      outputTokens: 1,
    };
    await expect(
      usage.add(request('github-1', 'github-5'), anna, { ...entry, day: '2099-01-01' }),
    ).rejects.toThrow('400');
    data.addUsage(
      'github-5',
      'github-1',
      { ...entry, day: '2026-01-01' },
      new Date('2026-01-01T10:00:00Z'),
    );
    expect(data.purgeUsage(new Date('2026-11-25T10:00:00Z'))).toBe(1);
  });
});

describe('the AI server a person adds for themselves', () => {
  const server = {
    baseUrl: 'https://ai.example.org/v1',
    label: 'Mine',
    models: [
      { id: 'org/small:4b', label: 'Small' },
      { id: 'big', label: 'big' },
    ],
    maxTokens: 4000,
  };

  it('works in every wiki of that person, and is invisible to everyone else', async () => {
    const { own, request } = await door();
    const alice = (wiki = 'github-1') => request(wiki, 'github-5');
    expect(await own.info(alice(), anna)).toBeUndefined();
    const saved = await own.save(alice(), anna, server, KEY);
    expect(saved).toMatchObject({ server, key: { configured: true, hint: `…${KEY.slice(-4)}` } });
    expect(await own.secret(alice('github-2'), anna)).toEqual({ server, key: KEY });
    expect(JSON.stringify(await own.info(alice(), anna))).not.toContain(KEY);
    expect(await own.info(request('github-1', 'github-6'), anna)).toBeUndefined();
    expect(await own.secret(request('github-1', 'github-6'), anna)).toBeUndefined();
    await own.remove(alice(), anna);
    expect(await own.secret(alice(), anna)).toBeUndefined();
  });

  it('works without a key', async () => {
    const { own, request } = await door();
    await own.save(request('github-1', 'github-5'), anna, server, '');
    expect(await own.secret(request('github-1', 'github-5'), anna)).toEqual({ server, key: '' });
    expect((await own.info(request('github-1', 'github-5'), anna))?.key).toMatchObject({
      configured: true,
      hint: null,
    });
  });

  it('seals the key to its person and address', async () => {
    const { dir, own, request } = await door();
    await own.save(request('github-1', 'github-5'), anna, server, KEY);
    const file = join(dir, 'people', 'github-5', 'ai-server.json');
    const text = readFileSync(file, 'utf8');
    expect(text).not.toContain(KEY);
    writeFileSync(file, text.replace('ai.example.org', 'evil.example.org'));
    const answer = ownAiServerAnswers(createPeopleStore(join(dir, 'people')), 'p'.repeat(64));
    const ask = (path: string) =>
      answer({ person: 'github-5', login: 'anna', wikiKey: 'w', method: 'GET', path, body: {} });
    expect(ask('ai-server/key')).toEqual({ status: 200, body: null });
    expect(ask('ai-server')).toMatchObject({
      body: { key: { configured: false, unreadable: true } },
    });
  });

  it('keeps its key out of the keys of the other providers', async () => {
    const { keys, request } = await door();
    await expect(
      keys.set(request('github-1', 'github-5'), anna, 'own', KEY, new Date()),
    ).rejects.toThrow('400');
  });
});
