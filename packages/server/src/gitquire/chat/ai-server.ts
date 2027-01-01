type Env = Readonly<Record<string, string | undefined>>;

const URL_ENV = 'GITQUIRE_AI_SERVER_URL';
const MODELS_ENV = 'GITQUIRE_AI_SERVER_MODELS';
const NAME_ENV = 'GITQUIRE_AI_SERVER_NAME';
const MAX_TOKENS_ENV = 'GITQUIRE_AI_SERVER_MAX_TOKENS';
const KEY_ENV = 'GITQUIRE_AI_SERVER_KEY';

const DEFAULT_NAME = 'Self-hosted AI';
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

function baseUrlFrom(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AiServerConfigError(`${URL_ENV} is not a valid URL.`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new AiServerConfigError(`${URL_ENV} must start with https:// or http://.`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new AiServerConfigError(
      `${URL_ENV} must not contain a user name or password; use ${KEY_ENV} for the key.`,
    );
  }
  if (url.search !== '' || url.hash !== '') {
    throw new AiServerConfigError(`${URL_ENV} must not contain "?" or "#".`);
  }
  const base = url.toString().replace(/\/+$/, '');
  if (base.endsWith('/chat/completions')) {
    throw new AiServerConfigError(
      `${URL_ENV} is the address before /chat/completions, for example https://ai.example.org/v1.`,
    );
  }
  return base;
}

function modelsFrom(raw: string): AiServer['models'] {
  const models = new Map<string, string>();
  for (const item of raw.split(',')) {
    const entry = item.trim();
    if (entry === '') continue;
    const split = entry.indexOf('=');
    const id = (split === -1 ? entry : entry.slice(0, split)).trim();
    const label = split === -1 ? '' : entry.slice(split + 1).trim();
    if (id === '' || /\s/.test(id) || id.length > MAX_MODEL_ID_LENGTH) {
      throw new AiServerConfigError(
        `${MODELS_ENV} must list model names separated by commas, each optionally followed by =Label; "${entry}" does not fit.`,
      );
    }
    models.set(id, label === '' ? id : label);
  }
  if (models.size === 0) throw new AiServerConfigError(`${MODELS_ENV} lists no model.`);
  return [...models].map(([id, label]) => ({ id, label }));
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
  const baseUrl = baseUrlFrom(url);
  if (models === undefined) {
    throw new AiServerConfigError(`${URL_ENV} needs ${MODELS_ENV}, the models people can choose.`);
  }
  const limit = maxTokens === undefined ? undefined : Number(maxTokens);
  if (
    limit !== undefined &&
    (!Number.isInteger(limit) || limit < MIN_REPLY_TOKENS || limit > MAX_REPLY_TOKENS)
  ) {
    throw new AiServerConfigError(
      `${MAX_TOKENS_ENV} must be a whole number between ${MIN_REPLY_TOKENS} and ${MAX_REPLY_TOKENS}, got "${maxTokens}".`,
    );
  }
  return {
    baseUrl,
    label: name ?? DEFAULT_NAME,
    models: modelsFrom(models),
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
