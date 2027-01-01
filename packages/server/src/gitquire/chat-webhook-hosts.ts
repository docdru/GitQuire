type Env = Readonly<Record<string, string | undefined>>;

const CHAT_WEBHOOK_HOSTS_ENV = 'GITQUIRE_CHAT_WEBHOOK_HOSTS';

export class ChatWebhookHostsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChatWebhookHostsError';
  }
}

const LABEL = '[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?';
const HOST_NAME_RE = new RegExp(`^${LABEL}(?:\\.${LABEL})*$`);
const MAX_HOST_NAME_LENGTH = 253;
const NUMERIC_LABEL_RE = /^(?:\d+|0x[0-9a-f]*)$/i;

function looksLikeIp(host: string): boolean {
  const labels = host.replace(/\.$/, '').split('.');
  return NUMERIC_LABEL_RE.test(labels[labels.length - 1] ?? '');
}

function isLocalhost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  return name === 'localhost' || name.endsWith('.localhost');
}

export function isListableHostName(host: string): boolean {
  return (
    host.length <= MAX_HOST_NAME_LENGTH &&
    HOST_NAME_RE.test(host) &&
    !looksLikeIp(host) &&
    !isLocalhost(host)
  );
}

function whatIsWrong(entry: string): string {
  if (entry.includes('://')) return 'leave out the scheme (https://)';
  if (entry.includes('@')) return 'leave out the user name and password';
  if (entry.startsWith('[') || entry.split(':').length > 2 || looksLikeIp(entry)) {
    return 'IP addresses are not accepted';
  }
  if (isLocalhost(entry)) {
    return 'the container itself is not accepted; use GITQUIRE_CHAT_WEBHOOK_URL for a local service';
  }
  if (entry.includes('/')) return 'leave out the path';
  if (entry.includes(':')) return 'leave out the port';
  return 'use a host name such as chat.example.org';
}

const QUOTABLE_ENTRY_RE = /^(?:[a-z0-9._ -]{1,253}(?::\d{1,5})?|\[?[0-9a-f:.]{2,45}\]?)$/i;

function nameEntry(entry: string, position: number): string {
  return QUOTABLE_ENTRY_RE.test(entry) ? `"${entry}"` : `entry ${position}`;
}

export function chatWebhookHosts(env: Env): ReadonlySet<string> {
  const raw = env[CHAT_WEBHOOK_HOSTS_ENV]?.trim() ?? '';
  const hosts = new Set<string>();
  if (raw === '') return hosts;
  for (const [index, item] of raw.split(',').entries()) {
    const entry = item.trim();
    if (entry === '') continue;
    const host = entry.toLowerCase().replace(/\.$/, '');
    if (!isListableHostName(host)) {
      throw new ChatWebhookHostsError(
        `${CHAT_WEBHOOK_HOSTS_ENV} lists ${nameEntry(entry, index + 1)}, which is not a host name: ${whatIsWrong(host)}. List host names only, separated by commas.`,
      );
    }
    hosts.add(host);
  }
  return hosts;
}
