import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startAccessSweep } from './agent-access.ts';
import {
  AgentTokenLimitError,
  createAgentTokenStore,
  MAX_PERSONAL_TOKENS_PER_USER,
  parseAgentToken,
} from './agent-tokens.ts';

const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
const DAY = 24 * 60 * 60 * 1000;
const ALICE = { id: 42, login: 'alice', name: 'Alice A', avatarUrl: 'https://a/42' };
const BOB = { id: 7, login: 'bob', name: 'Bob B', avatarUrl: 'https://a/7' };

function tempFile(): string {
  return join(mkdtempSync(join(tmpdir(), 'gq-agent-tokens-')), 'nested', 'agent-tokens.json');
}

function makeStore(file = tempFile(), clock = { t: Date.UTC(2026, 10, 11) }) {
  const store = createAgentTokenStore({ file, log: silentLog, now: () => clock.t });
  return { store, file, clock };
}

describe('agent token store', () => {
  it('creates a personal token that verifies and is stored only as a hash', () => {
    const { store, file } = makeStore();
    const { record, token } = store.createPersonal(ALICE, 'Claude Code on my laptop', 90);
    expect(parseAgentToken(token)?.type).toBe('access');
    expect(store.verify(token)?.owner.login).toBe('alice');
    expect(record.label).toBe('Claude Code on my laptop');
    const saved = readFileSync(file, 'utf8');
    expect(saved).not.toContain(parseAgentToken(token)?.secret);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('rejects wrong, malformed and expired tokens', () => {
    const { store, clock } = makeStore();
    const { token } = store.createPersonal(ALICE, 'x', 1);
    const wrong = `${token.slice(0, -4)}AAAA`;
    expect(store.verify(wrong)).toBeUndefined();
    expect(store.verify('mcp-secret')).toBeUndefined();
    clock.t += 2 * DAY;
    expect(store.verify(token)).toBeUndefined();
    expect(store.list(ALICE.id)).toHaveLength(0);
  });

  it('survives a restart', () => {
    const { store, file, clock } = makeStore();
    const { token } = store.createPersonal(ALICE, 'x', 30);
    const reopened = createAgentTokenStore({ file, log: silentLog, now: () => clock.t });
    expect(reopened.verify(token)?.owner.id).toBe(ALICE.id);
  });

  it('lets only the owner or an admin revoke a token', () => {
    const { store } = makeStore();
    const { record, token } = store.createPersonal(ALICE, 'x', 30);
    expect(store.revoke(record.id, { ownerId: BOB.id })).toBe(false);
    expect(store.verify(token)).toBeDefined();
    expect(store.revoke(record.id, { ownerId: ALICE.id })).toBe(true);
    expect(store.verify(token)).toBeUndefined();
    const second = store.createPersonal(ALICE, 'y', 30);
    expect(store.revoke(second.record.id, 'admin')).toBe(true);
  });

  it('caps personal tokens per person', () => {
    const { store } = makeStore();
    for (let i = 0; i < MAX_PERSONAL_TOKENS_PER_USER; i += 1) {
      store.createPersonal(ALICE, `t${i}`, 30);
    }
    expect(() => store.createPersonal(ALICE, 'one more', 30)).toThrow(AgentTokenLimitError);
    expect(() => store.createPersonal(BOB, 'bob is fine', 30)).not.toThrow();
  });

  it('rotates connector tokens on refresh and keeps one grant per client', () => {
    const { store, clock } = makeStore();
    const first = store.createConnector(ALICE, 'Claude', 'https://claude.ai/client.json', ['w-1']);
    expect(store.verify(first.accessToken)?.kind).toBe('connector');
    expect(store.verify(first.refreshToken)).toBeUndefined();

    clock.t += 2 * 60 * 60 * 1000;
    expect(store.verify(first.accessToken)).toBeUndefined();
    const client = 'https://claude.ai/client.json';
    expect(store.refreshConnector(first.refreshToken, 'https://other.example/c')).toBeUndefined();
    const second = store.refreshConnector(first.refreshToken, client);
    expect(second).toBeDefined();
    expect(store.verify(second?.accessToken ?? '')?.owner.login).toBe('alice');
    expect(store.refreshConnector(first.refreshToken, client)).toBeUndefined();

    store.createConnector(ALICE, 'Claude', client);
    expect(store.list(ALICE.id).filter((r) => r.kind === 'connector')).toHaveLength(1);
  });

  it('keeps the wikis of an agent, lets only its owner change them, and survives a restart', () => {
    const { store, file } = makeStore();
    const reopen = () => makeStore(file).store;
    const { record, token } = store.createPersonal(ALICE, 'x', 30, ['w-1']);
    expect(store.verify(token)?.wikis).toEqual(['w-1']);
    expect(store.setWikis(record.id, BOB.id, undefined)).toBe(false);
    expect(store.setWikis(record.id, ALICE.id, ['w-2'])).toBe(true);
    expect(reopen().verify(token)?.wikis).toEqual(['w-2']);
    expect(store.setWikis(record.id, ALICE.id, undefined)).toBe(true);
    expect(reopen().verify(token)).toBeDefined();
    expect(reopen().verify(token)?.wikis).toBeUndefined();
  });

  it('drops a stored agent whose wikis cannot be read instead of opening all wikis to it', () => {
    const { store, file } = makeStore();
    const { token } = store.createPersonal(ALICE, 'x', 30, ['w-1']);
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(/"wikis": \[[^\]]*\]/, '"wikis": "w-1"'),
    );
    expect(makeStore(file).store.verify(token)).toBeUndefined();
  });

  it('revokes everything a person holds', () => {
    const { store } = makeStore();
    store.createPersonal(ALICE, 'a', 30);
    store.createConnector(ALICE, 'Claude', 'c');
    store.createPersonal(BOB, 'b', 30);
    expect(store.revokeOwner(ALICE.id)).toBe(2);
    expect(store.owners().map((o) => o.login)).toEqual(['bob']);
  });
});

describe('access sweep', () => {
  it('sweeps away tokens of people who lost access', async () => {
    const { store } = makeStore();
    const alice = store.createPersonal(ALICE, 'a', 30);
    const bob = store.createPersonal(BOB, 'b', 30);
    const sweep = startAccessSweep(
      store,
      async (login) => (login === 'bob' ? 'denied' : 'unknown'),
      { log: silentLog, intervalMs: 60_000 },
    );
    expect(await sweep.runOnce()).toBe(1);
    sweep.stop();
    expect(store.verify(alice.token)).toBeDefined();
    expect(store.verify(bob.token)).toBeUndefined();
  });
});
