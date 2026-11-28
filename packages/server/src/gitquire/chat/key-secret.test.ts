import { describe, expect, it } from 'vitest';
import { deriveChatKeySecret } from './key-secret.ts';

const SESSION = 's'.repeat(40);
const DERIVED = deriveChatKeySecret(SESSION, 'github-5');

describe('the AI chat key secret', () => {
  it('differs per wiki and per session secret', () => {
    expect(deriveChatKeySecret(SESSION, 'github-6')).not.toBe(DERIVED);
    expect(deriveChatKeySecret('t'.repeat(40), 'github-5')).not.toBe(DERIVED);
    expect(DERIVED).not.toContain(SESSION);
  });
});
