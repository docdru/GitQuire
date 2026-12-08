import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type ChatFormat, guessChatFormat, isChatFormat } from './chat-notifier.ts';
import { parseOwnWebhookUrl } from './chat-webhook-guard.ts';
import { createSealer, isSealedText, type SealedText } from './sealing.ts';

const SEAL_INFO = 'gitquire-chat-webhook-v1';
const SEAL_CONTEXT = 'chat-webhook';

export type ChatWebhookMode = 'server' | 'own' | 'off';

interface ChatWebhookSetting {
  mode: ChatWebhookMode;
  setBy: string;
  setAt: string;
  own?: { host: string; masked: string; format: ChatFormat };
}

type ChatWebhookRead =
  | { kind: 'none' }
  | { kind: 'damaged' }
  | { kind: 'set'; setting: ChatWebhookSetting };

interface WebhookFile {
  version: 1;
  mode: ChatWebhookMode;
  setBy: string;
  setAt: string;
  sealedUrl?: SealedText;
  format?: ChatFormat;
  host?: string;
  masked?: string;
}

export class ChatWebhookLockedError extends Error {
  constructor() {
    super('The chat address cannot be sealed right now; try again in a moment.');
    this.name = 'ChatWebhookLockedError';
  }
}

export class ChatWebhookAddressError extends Error {
  constructor() {
    super('Only an https:// chat address without a user name or password can be saved.');
    this.name = 'ChatWebhookAddressError';
  }
}

export interface ChatWebhookStore {
  read(): ChatWebhookRead;
  url(): string | undefined;
  setOwn(url: string, format: ChatFormat | undefined, by: string, now: Date): ChatWebhookSetting;
  setMode(mode: 'server' | 'off', by: string, now: Date): ChatWebhookSetting;
  remove(): void;
}

export function chatWebhookPath(projectDir: string): string {
  return join(projectDir, '.gitquire', 'local', 'gitquire', 'chat-webhook.json');
}

export function maskWebhookUrl(url: URL): string {
  const whole = `${url.pathname}${url.search}`.replace(/^\/+/, '');
  const first = whole.split('/')[0] ?? '';
  const lead =
    first.length > 0 && first.length <= 12 && first.length < whole.length ? `/${first}` : '';
  const tail = whole.length > 8 ? whole.slice(-4) : '';
  return `${url.host}${lead}/…${tail}`;
}

function isMode(value: unknown): value is ChatWebhookMode {
  return value === 'server' || value === 'own' || value === 'off';
}

function parseFile(text: string): WebhookFile | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  if (r.version !== 1 || !isMode(r.mode)) return undefined;
  if (typeof r.setBy !== 'string' || typeof r.setAt !== 'string') return undefined;
  if (r.mode !== 'own') return { version: 1, mode: r.mode, setBy: r.setBy, setAt: r.setAt };
  if (!isSealedText(r.sealedUrl) || !isChatFormat(r.format)) return undefined;
  if (typeof r.host !== 'string' || typeof r.masked !== 'string') return undefined;
  return {
    version: 1,
    mode: 'own',
    setBy: r.setBy,
    setAt: r.setAt,
    sealedUrl: { iv: r.sealedUrl.iv, tag: r.sealedUrl.tag, data: r.sealedUrl.data },
    format: r.format,
    host: r.host,
    masked: r.masked,
  };
}

function settingOf(file: WebhookFile): ChatWebhookSetting {
  const base = { mode: file.mode, setBy: file.setBy, setAt: file.setAt };
  if (file.mode !== 'own' || file.host === undefined || file.masked === undefined) return base;
  return {
    ...base,
    own: { host: file.host, masked: file.masked, format: file.format ?? 'generic' },
  };
}

export function createChatWebhookStore(
  file: string,
  secret: () => string | undefined,
): ChatWebhookStore {
  let cached: { stamp: string; read: ChatWebhookRead; file: WebhookFile | undefined } | undefined;

  function stampOf(): string | undefined {
    try {
      const stat = statSync(file);
      return `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
    } catch {
      return undefined;
    }
  }

  function load(): { read: ChatWebhookRead; file: WebhookFile | undefined } {
    const stamp = stampOf();
    if (stamp === undefined) {
      cached = undefined;
      return { read: { kind: 'none' }, file: undefined };
    }
    if (cached?.stamp === stamp) return cached;
    let parsed: WebhookFile | undefined;
    try {
      parsed = parseFile(readFileSync(file, 'utf8'));
    } catch {
      parsed = undefined;
    }
    const read: ChatWebhookRead =
      parsed === undefined ? { kind: 'damaged' } : { kind: 'set', setting: settingOf(parsed) };
    cached = { stamp, read, file: parsed };
    return cached;
  }

  function write(value: WebhookFile): ChatWebhookSetting {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    renameSync(temporary, file);
    cached = undefined;
    return settingOf(value);
  }

  return {
    read: () => load().read,
    url() {
      const current = load().file;
      if (current?.mode !== 'own' || current.sealedUrl === undefined) return undefined;
      const key = secret();
      if (key === undefined) return undefined;
      return createSealer(key, SEAL_INFO).open(current.sealedUrl, SEAL_CONTEXT);
    },
    setOwn(url, format, by, now) {
      const checked = parseOwnWebhookUrl(url);
      if (!checked.ok) throw new ChatWebhookAddressError();
      const key = secret();
      if (key === undefined) throw new ChatWebhookLockedError();
      const parsed = checked.url;
      return write({
        version: 1,
        mode: 'own',
        setBy: by,
        setAt: now.toISOString(),
        sealedUrl: createSealer(key, SEAL_INFO).seal(parsed.toString(), SEAL_CONTEXT),
        format: format ?? guessChatFormat(parsed),
        host: parsed.host,
        masked: maskWebhookUrl(parsed),
      });
    },
    setMode(mode, by, now) {
      return write({ version: 1, mode, setBy: by, setAt: now.toISOString() });
    },
    remove() {
      rmSync(file, { force: true });
      cached = undefined;
    },
  };
}
