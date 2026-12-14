import { createHmac } from 'node:crypto';

export function deriveChatKeySecret(sessionSecret: string, wikiKey: string): string {
  return createHmac('sha256', sessionSecret)
    .update(`gitquire-ai-chat-keys:${wikiKey}`, 'utf8')
    .digest('hex');
}

export function derivePeopleKeySecret(sessionSecret: string): string {
  return createHmac('sha256', sessionSecret)
    .update('gitquire-ai-chat-keys:people', 'utf8')
    .digest('hex');
}

export function deriveChatWebhookSecret(sessionSecret: string, wikiKey: string): string {
  return createHmac('sha256', sessionSecret)
    .update(`gitquire-chat-webhook:${wikiKey}`, 'utf8')
    .digest('hex');
}
