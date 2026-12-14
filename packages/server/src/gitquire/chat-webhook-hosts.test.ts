import { describe, expect, it } from 'vitest';
import { ChatWebhookHostsError, chatWebhookHosts } from './chat-webhook-hosts.ts';

describe('chat webhook hosts a server admin allows on a private network', () => {
  it('is empty when unset or blank', () => {
    expect(chatWebhookHosts({}).size).toBe(0);
    expect(chatWebhookHosts({ GITQUIRE_CHAT_WEBHOOK_HOSTS: '  ' }).size).toBe(0);
  });

  it('reads comma-separated host names, lowercased, skipping empty entries and a final dot', () => {
    const hosts = chatWebhookHosts({
      GITQUIRE_CHAT_WEBHOOK_HOSTS: ' Mattermost.Internal ,,rocket_chat, chat.example.org.',
    });
    expect([...hosts]).toEqual(['mattermost.internal', 'rocket_chat', 'chat.example.org']);
  });

  it.each([
    ['chat.example.org:8065', /port/],
    ['[::1]', /IP addresses/],
    ['fc00::1', /IP addresses/],
    ['10.0.0.5', /IP addresses/],
    ['10.0.0.5.', /IP addresses/],
    ['127.1', /IP addresses/],
    ['2130706433', /IP addresses/],
    ['0x7f.1', /IP addresses/],
    ['localhost', /container itself/],
    ['api.localhost', /container itself/],
    ['169.254.169.254', /IP addresses/],
    ['chat example.org', /host name such as/],
    ['-chat.example.org', /host name such as/],
    ['chat..example.org', /host name such as/],
    [`${'a'.repeat(64)}.example.org`, /host name such as/],
  ])('refuses %s and names it', (entry, why) => {
    const read = () =>
      chatWebhookHosts({ GITQUIRE_CHAT_WEBHOOK_HOSTS: `ok.example.org, ${entry}` });
    expect(read).toThrow(ChatWebhookHostsError);
    expect(read).toThrow(`"${entry}"`);
    expect(read).toThrow(why);
  });

  it.each([
    ['https://hooks.slack.com/services/T0/B0/secret-token', /scheme/],
    ['chat.example.org/hooks/secret-token', /path/],
    ['bot:secret-token@chat.example.org', /user name and password/],
    ['bot:secret-token', /port/],
    ['hooks.example.org:secret-token', /port/],
  ])('refuses %s by its position, without quoting it', (entry, why) => {
    const read = () =>
      chatWebhookHosts({ GITQUIRE_CHAT_WEBHOOK_HOSTS: `ok.example.org, ${entry}` });
    expect(read).toThrow(ChatWebhookHostsError);
    expect(read).toThrow('lists entry 2,');
    expect(read).toThrow(why);
    expect(read).not.toThrow(/secret-token/);
  });
});
