import { describe, expect, test } from 'vitest';
import { connectionsApi, namedConnectorUrl, typedAddressName } from './agent-connections';

describe('connectionsApi', () => {
  test('follows the host of the agents page', () => {
    expect(connectionsApi('/auth/forgejo/agents')).toBe('/api/front-door/agents/forgejo');
    expect(connectionsApi('/auth/agents')).toBeNull();
  });
});

describe('the name of a connector address', () => {
  const url = 'https://wiki.example.com/mcp/github';

  test('becomes the end of the address, and nothing is added without one', () => {
    expect(namedConnectorUrl(url, 'work')).toBe(`${url}/work`);
    expect(namedConnectorUrl(url, '')).toBe(url);
    expect(namedConnectorUrl(url, '-')).toBe(url);
  });

  test('always fits what the server accepts', () => {
    expect(typedAddressName('My Work/Notes')).toBe('my-work-notes');
    expect(typedAddressName('work ')).toBe('work-');
    expect(namedConnectorUrl(url, 'work ')).toBe(`${url}/work`);
    expect(typedAddressName('a'.repeat(40))).toHaveLength(32);
  });
});
