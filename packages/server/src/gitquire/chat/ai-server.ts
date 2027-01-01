import { isListableHostName } from '../chat-webhook-hosts.ts';

type Env = Readonly<Record<string, string | undefined>>;

const URL_ENV = 'GITQUIRE_AI_SERVER_URL';
const MODELS_ENV = 'GITQUIRE_AI_SERVER_MODELS';
const NAME_ENV = 'GITQUIRE_AI_SERVER_NAME';
const MAX_TOKENS_ENV = 'GITQUIRE_AI_SERVER_MAX_TOKENS';
const HOSTS_ENV = 'GITQUIRE_AI_SERVER_HOSTS';
const KEY_ENV = 'GITQUIRE_AI_SERVER_KEY';

const DEFAULT_NAME = 'Self-hosted AI';
const DEFAULT_OWN_NAME = 'My AI server';
const MAX_URL_LENGTH = 2048;
const MAX_NAME_LENGTH = 60;
const MAX_OWN_MODELS = 20;
const MAX_MODEL_LIST_LENGTH = 4000;
const MAX_MODEL_ID_LENGTH = 100;
const MIN_REPLY_TOKENS = 256;
const MAX_REPLY_TOKENS = 1_000_000;
const KEY_PATTERN = /^[\x21-\x7e]+$/;

export interface AiServer {
  baseUrl: string;
  label: string;
  models: readonly { id: string; label: string }[];
  maxTokens?: number;
}

export type SharedAiKey = { kind: 'key'; key: string } | { kind: 'not-needed' };

export class AiServerConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiServerConfigError';
  }
}

function setting(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

interface SettingNames {
  url: string;
  models: string;
  maxTokens: string;
  key: string;
}

const ENV_NAMES: SettingNames = {
  url: URL_ENV,
  models: MODELS_ENV,
  maxTokens: MAX_TOKENS_ENV,
  key: KEY_ENV,
};

const OWN_NAMES: SettingNames = {
  url: 'The address',
  models: 'The model list',
  maxTokens: 'The longest answer',
  key: 'the key field',
};

function baseUrlFrom(raw: string, names: SettingNames): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AiServerConfigError(`${names.url} is not a valid URL.`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new AiServerConfigError(`${names.url} must start with https:// or http://.`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new AiServerConfigError(
      `${names.url} must not contain a user name or password; use ${names.key} for the key.`,
    );
  }
  if (url.search !== '' || url.hash !== '') {
    throw new AiServerConfigError(`${names.url} must not contain "?" or "#".`);
  }
  const base = url.toString().replace(/\/+$/, '');
  if (base.endsWith('/chat/completions')) {
    throw new AiServerConfigError(
      `${names.url} is the address before /chat/completions, for example https://ai.example.org/v1.`,
    );
  }
  return base;
}

function modelsFrom(raw: string, names: SettingNames): AiServer['models'] {
  const models = new Map<string, string>();
  for (const item of raw.split(',')) {
    const entry = item.trim();
    if (entry === '') continue;
    const split = entry.indexOf('=');
    const id = (split === -1 ? entry : entry.slice(0, split)).trim();
    const label = split === -1 ? '' : entry.slice(split + 1).trim();
    if (id === '' || /\s/.test(id) || id.length > MAX_MODEL_ID_LENGTH) {
      throw new AiServerConfigError(
        `${names.models} must list model names separated by commas, each optionally followed by =Label; "${entry}" does not fit.`,
      );
    }
    models.set(id, label === '' ? id : label);
  }
  if (models.size === 0) throw new AiServerConfigError(`${names.models} lists no model.`);
  return [...models].map(([id, label]) => ({ id, label }));
}

function maxTokensFrom(raw: string | undefined, names: SettingNames): number | undefined {
  if (raw === undefined) return undefined;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < MIN_REPLY_TOKENS || limit > MAX_REPLY_TOKENS) {
    throw new AiServerConfigError(
      `${names.maxTokens} must be a whole number between ${MIN_REPLY_TOKENS} and ${MAX_REPLY_TOKENS}, got "${raw.slice(0, 20)}".`,
    );
  }
  return limit;
}

export function ownAiServerFrom(given: Readonly<Record<string, unknown>>): AiServer {
  const text = (name: string): string | undefined => {
    const value = given[name];
    if (typeof value === 'number') return String(value);
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed === '' ? undefined : trimmed;
  };
  const url = text('url');
  const models = text('models');
  if (url === undefined) throw new AiServerConfigError('Enter the address of the AI server.');
  if (url.length > MAX_URL_LENGTH) throw new AiServerConfigError('The address is too long.');
  if (models === undefined) throw new AiServerConfigError('Enter at least one model.');
  if (models.length > MAX_MODEL_LIST_LENGTH) {
    throw new AiServerConfigError('The model list is too long.');
  }
  const baseUrl = baseUrlFrom(url, OWN_NAMES);
  const listed = modelsFrom(models, OWN_NAMES);
  if (listed.length > MAX_OWN_MODELS) {
    throw new AiServerConfigError(`List at most ${MAX_OWN_MODELS} models.`);
  }
  const label = text('name') ?? DEFAULT_OWN_NAME;
  if (label.length > MAX_NAME_LENGTH) throw new AiServerConfigError('The name is too long.');
  const maxTokens = maxTokensFrom(text('maxTokens'), OWN_NAMES);
  return { baseUrl, label, models: listed, ...(maxTokens === undefined ? {} : { maxTokens }) };
}

export function ownAiServerFields(server: AiServer) {
  return {
    url: server.baseUrl,
    name: server.label,
    models: server.models.map(({ id, label }) => (label === id ? id : `${id}=${label}`)).join(', '),
    maxTokens: server.maxTokens ?? null,
  };
}

export function aiServerFromEnv(env: Env): AiServer | undefined {
  const url = setting(env, URL_ENV);
  const models = setting(env, MODELS_ENV);
  const name = setting(env, NAME_ENV);
  const maxTokens = setting(env, MAX_TOKENS_ENV);
  if (url === undefined) {
    const stray = [MODELS_ENV, NAME_ENV, MAX_TOKENS_ENV, KEY_ENV].find(
      (other) => setting(env, other) !== undefined,
    );
    if (stray !== undefined) throw new AiServerConfigError(`${stray} needs ${URL_ENV}.`);
    return undefined;
  }
  const baseUrl = baseUrlFrom(url, ENV_NAMES);
  if (models === undefined) {
    throw new AiServerConfigError(`${URL_ENV} needs ${MODELS_ENV}, the models people can choose.`);
  }
  const limit = maxTokensFrom(maxTokens, ENV_NAMES);
  return {
    baseUrl,
    label: name ?? DEFAULT_NAME,
    models: modelsFrom(models, ENV_NAMES),
    ...(limit === undefined ? {} : { maxTokens: limit }),
  };
}

export function sharedAiKeyFromEnv(env: Env): SharedAiKey | undefined {
  const key = setting(env, KEY_ENV);
  if (key === undefined) return undefined;
  if (key.toLowerCase() === 'none') return { kind: 'not-needed' };
  if (!KEY_PATTERN.test(key)) {
    throw new AiServerConfigError(`${KEY_ENV} must not contain spaces or special characters.`);
  }
  return { kind: 'key', key };
}

export function privateAiHosts(env: Env): ReadonlySet<string> {
  const hosts = new Set<string>();
  for (const item of (env[HOSTS_ENV] ?? '').split(',')) {
    const entry = item.trim().toLowerCase();
    if (entry === '') continue;
    const [host = '', port, ...rest] = entry.split(':');
    const number = Number(port);
    if (
      rest.length > 0 ||
      !isListableHostName(host) ||
      (port !== undefined && (!/^\d{1,5}$/.test(port) || number < 1 || number > 65_535))
    ) {
      throw new AiServerConfigError(
        `${HOSTS_ENV} must list host names separated by commas, each optionally with a port, such as ollama:11434. IP addresses and localhost are not accepted.`,
      );
    }
    if (port === undefined) hosts.add(`${host}:443`).add(`${host}:80`);
    else hosts.add(`${host}:${number}`);
  }
  return hosts;
}
