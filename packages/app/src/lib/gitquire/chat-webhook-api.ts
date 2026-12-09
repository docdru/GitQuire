import { gitquireRequest } from './branch-api';

export type ChatFormat = 'slack' | 'teams' | 'discord' | 'generic';

export type ChatWebhookMode = 'server' | 'own' | 'off';

export interface ChatWebhook {
  mode: ChatWebhookMode;
  canEdit: boolean;
  server: { set: boolean; host?: string; format?: ChatFormat };
  own?: { host: string; masked: string; format: ChatFormat; setBy: string; setAt: string };
  last?: { at: string; ok: boolean; text: string; failingSince?: string };
}

interface ChatWebhookTestResult {
  ok: boolean;
  text: string;
}

const URL_PATH = '/api/gitquire/chat-webhook';
const MODES: readonly string[] = ['server', 'own', 'off'];

export function isChatWebhook(value: unknown): value is ChatWebhook {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { mode?: unknown; canEdit?: unknown; server?: unknown };
  return (
    typeof candidate.mode === 'string' &&
    MODES.includes(candidate.mode) &&
    typeof candidate.canEdit === 'boolean' &&
    typeof candidate.server === 'object' &&
    candidate.server !== null
  );
}

export function fetchChatWebhook(): Promise<unknown> {
  return gitquireRequest(URL_PATH, {}, {});
}

export function saveChatWebhook(
  body: { mode: 'server' | 'off' } | { mode: 'own'; url: string; format?: ChatFormat },
): Promise<unknown> {
  return gitquireRequest(URL_PATH, { method: 'PUT', body }, {});
}

export function removeChatWebhook(): Promise<unknown> {
  return gitquireRequest(URL_PATH, { method: 'DELETE' }, {});
}

export function testChatWebhook(target: {
  url?: string;
  format?: ChatFormat;
}): Promise<ChatWebhookTestResult> {
  return gitquireRequest(`${URL_PATH}/test`, { method: 'POST', body: target }, {});
}

export function guessChatFormat(address: string): ChatFormat | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (host === 'hooks.slack.com') return 'slack';
  if (
    ['discord.com', 'discordapp.com'].some((name) => host === name || host.endsWith(`.${name}`))
  ) {
    return 'discord';
  }
  if (
    host.endsWith('.webhook.office.com') ||
    host.endsWith('.logic.azure.com') ||
    host.endsWith('.powerplatform.com')
  ) {
    return 'teams';
  }
  if (url.pathname.includes('/hooks/')) return 'slack';
  return 'generic';
}
