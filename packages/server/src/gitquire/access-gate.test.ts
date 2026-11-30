import { describe, expect, it } from 'vitest';
import { isInAppAgentPath, isPublicAsset, safeNextPath } from './access-gate.ts';

describe('isPublicAsset', () => {
  it('lets browsers fetch the app manifest and icons without a session', () => {
    expect(isPublicAsset('/manifest.webmanifest', 'GET')).toBe(true);
    expect(isPublicAsset('/icons/gitquire-192.png', 'GET')).toBe(true);
    expect(isPublicAsset('/favicon.svg', 'HEAD')).toBe(true);
    expect(isPublicAsset('/favicon.ico', 'GET')).toBe(true);
    expect(isPublicAsset('/apple-touch-icon.png', 'GET')).toBe(true);
    expect(isPublicAsset('/apple-touch-icon-precomposed.png', 'GET')).toBe(true);
    expect(isPublicAsset('/icons/../api/config', 'GET')).toBe(false);
    expect(isPublicAsset('/manifest.webmanifest', 'POST')).toBe(false);
    expect(isPublicAsset('/api/documents', 'GET')).toBe(false);
  });
});

describe('safeNextPath', () => {
  it.each([
    ['/docs/a?x=1', '/docs/a?x=1'],
    ['//evil.example', '/'],
    ['/\\evil.example', '/'],
    ['https://evil.example', '/'],
    ['/auth/logout', '/'],
    ['/\t/evil.example', '/'],
    ['/\n/evil.example', '/'],
    ['/a b', '/'],
    ['/docs/My%20Page', '/docs/My%20Page'],
    [null, '/'],
  ])('maps %s to %s', (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });
});

describe('in-app agent routes', () => {
  it('recognises the agent socket and routes', () => {
    expect(isInAppAgentPath('/collab/thread')).toBe(true);
    expect(isInAppAgentPath('/api/acp/catalog')).toBe(true);
    expect(isInAppAgentPath('/api/agent-integrations/apply')).toBe(true);
    expect(isInAppAgentPath('/collab')).toBe(false);
    expect(isInAppAgentPath('/collab/keepalive')).toBe(false);
    expect(isInAppAgentPath('/api/agent-write-md')).toBe(false);
    expect(isInAppAgentPath('/mcp')).toBe(false);
  });
});
