import { describe, expect, it } from 'vitest';
import { deriveChatKeySecret, deriveChatWebhookSecret } from './key-secret.ts';

const SESSION = 's'.repeat(40);
const DERIVED = deriveChatKeySecret(SESSION, 'github-5');

describe('the AI chat key secret', () => {
  it('differs per wiki and per session secret', () => {
    expect(deriveChatKeySecret(SESSION, 'github-6')).not.toBe(DERIVED);
    expect(deriveChatKeySecret('t'.repeat(40), 'github-5')).not.toBe(DERIVED);
    expect(DERIVED).not.toContain(SESSION);
  });
});

describe('the chat webhook secret', () => {
  const webhook = deriveChatWebhookSecret(SESSION, 'github-5');

  it('differs per wiki and per session secret', () => {
    expect(deriveChatWebhookSecret(SESSION, 'github-6')).not.toBe(webhook);
    expect(deriveChatWebhookSecret('t'.repeat(40), 'github-5')).not.toBe(webhook);
    expect(webhook).not.toContain(SESSION);
  });

  it('differs from the AI chat key secret of the same wiki', () => {
    expect(webhook).not.toBe(DERIVED);
    expect(webhook).toMatch(/^[0-9a-f]{64}$/);
  });
});
