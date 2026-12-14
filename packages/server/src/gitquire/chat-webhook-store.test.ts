import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ChatWebhookAddressError,
  ChatWebhookLockedError,
  chatWebhookPath,
  createChatWebhookStore,
  maskWebhookUrl,
} from './chat-webhook-store.ts';

const SECRET = 's'.repeat(64);
const SLACK = 'https://hooks.slack.com/services/T000/B000/abcdefghWXYZ';
const at = new Date('2026-12-08T10:00:00Z');
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gq-webhook-'));
  dirs.push(dir);
  return dir;
}

describe('per-wiki chat webhook store', () => {
  it('reads nothing until a choice is saved', () => {
    const store = createChatWebhookStore(chatWebhookPath(project()), () => SECRET);
    expect(store.read()).toEqual({ kind: 'none' });
    expect(store.url()).toBeUndefined();
  });

  it('keeps its own address sealed, readable only with the secret, in a private file', () => {
    const dir = project();
    const file = chatWebhookPath(dir);
    const store = createChatWebhookStore(file, () => SECRET);
    const saved = store.setOwn(SLACK, undefined, 'alice', at);
    expect(saved).toEqual({
      mode: 'own',
      setBy: 'alice',
      setAt: '2026-12-08T10:00:00.000Z',
      own: { host: 'hooks.slack.com', masked: 'hooks.slack.com/services/…WXYZ', format: 'slack' },
    });
    expect(store.read()).toEqual({ kind: 'set', setting: saved });
    expect(store.url()).toBe(SLACK);
    const text = readFileSync(file, 'utf8');
    expect(text).not.toContain('abcdefgh');
    expect(text).not.toContain('T000/B000');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(file).toBe(join(dir, '.gitquire', 'local', 'gitquire', 'chat-webhook.json'));
    expect(JSON.parse(text)).toMatchObject({ version: 1, mode: 'own', format: 'slack' });

    const reopened = createChatWebhookStore(file, () => SECRET);
    expect(reopened.url()).toBe(SLACK);
    const otherSecret = createChatWebhookStore(file, () => 'o'.repeat(64));
    expect(otherSecret.url()).toBeUndefined();
    expect(otherSecret.read().kind).toBe('set');
    const locked = createChatWebhookStore(file, () => undefined);
    expect(locked.url()).toBeUndefined();
  });

  it('keeps a chosen format and refuses to seal without the secret', () => {
    const file = chatWebhookPath(project());
    const store = createChatWebhookStore(file, () => SECRET);
    expect(store.setOwn('https://chat.acme.com/hooks/abc', 'generic', 'bob', at).own?.format).toBe(
      'generic',
    );
    const locked = createChatWebhookStore(file, () => undefined);
    expect(() => locked.setOwn(SLACK, undefined, 'bob', at)).toThrow(ChatWebhookLockedError);
    expect(store.url()).toBe('https://chat.acme.com/hooks/abc');
  });

  it('refuses to seal an address that is not https or carries credentials', () => {
    const file = chatWebhookPath(project());
    const store = createChatWebhookStore(file, () => SECRET);
    for (const bad of [
      'http://hooks.slack.com/services/T000/B000/abc',
      'https://user:pass@chat.acme.com/hooks/abc',
      'https://user@chat.acme.com/hooks/abc',
      'ftp://chat.acme.com/hooks/abc',
      'not a url',
    ]) {
      expect(() => store.setOwn(bad, undefined, 'bob', at)).toThrow(ChatWebhookAddressError);
    }
    expect(store.read()).toEqual({ kind: 'none' });
  });

  it('switches to the server channel or off, dropping its own address, and removes the file', () => {
    const file = chatWebhookPath(project());
    const store = createChatWebhookStore(file, () => SECRET);
    store.setOwn(SLACK, undefined, 'alice', at);
    expect(store.setMode('off', 'bob', at)).toEqual({
      mode: 'off',
      setBy: 'bob',
      setAt: '2026-12-08T10:00:00.000Z',
    });
    expect(store.url()).toBeUndefined();
    expect(readFileSync(file, 'utf8')).not.toContain('sealedUrl');
    store.setMode('server', 'carol', at);
    expect(store.read()).toMatchObject({
      kind: 'set',
      setting: { mode: 'server', setBy: 'carol' },
    });
    store.remove();
    expect(store.read()).toEqual({ kind: 'none' });
    store.remove();
  });

  it('reports a damaged file instead of guessing', () => {
    const file = chatWebhookPath(project());
    const store = createChatWebhookStore(file, () => SECRET);
    store.setMode('off', 'bob', at);
    for (const broken of [
      '{"version":1,"mode":',
      'null',
      '{"version":2,"mode":"off","setBy":"a","setAt":"x"}',
      '{"version":1,"mode":"loud","setBy":"a","setAt":"x"}',
      '{"version":1,"mode":"own","setBy":"a","setAt":"x","format":"slack"}',
      '{"version":1,"mode":"own","setBy":"a","setAt":"x","sealedUrl":{"iv":"a","tag":"b","data":"c"},"format":"irc","host":"h","masked":"m"}',
    ]) {
      writeFileSync(file, broken);
      utimesSync(file, new Date(), new Date(Date.now() + Math.random() * 1e6));
      expect(store.read()).toEqual({ kind: 'damaged' });
      expect(store.url()).toBeUndefined();
    }
  });

  it('notices a change made by another process', () => {
    const file = chatWebhookPath(project());
    const mine = createChatWebhookStore(file, () => SECRET);
    const theirs = createChatWebhookStore(file, () => SECRET);
    mine.setMode('off', 'a', at);
    expect(theirs.read()).toMatchObject({ kind: 'set', setting: { mode: 'off' } });
    mine.setOwn(SLACK, undefined, 'a', at);
    expect(theirs.url()).toBe(SLACK);
    mine.remove();
    expect(theirs.read()).toEqual({ kind: 'none' });
  });
});

describe('masking the address', () => {
  it('shows the host, a short first path part and the last four characters only', () => {
    expect(maskWebhookUrl(new URL('https://discord.com/api/webhooks/123/tokenABCD'))).toBe(
      'discord.com/api/…ABCD',
    );
    expect(
      maskWebhookUrl(new URL('https://acme.webhook.office.com/webhookb2/aaaa-bbbb@cccc/x/dddd')),
    ).toBe('acme.webhook.office.com/webhookb2/…dddd');
    expect(maskWebhookUrl(new URL('https://chat.acme.com:8443/a-very-long-first-part/zzzz'))).toBe(
      'chat.acme.com:8443/…zzzz',
    );
    expect(maskWebhookUrl(new URL('https://chat.acme.com/hook'))).toBe('chat.acme.com/…');
  });
});
