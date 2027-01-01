import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  AiServerConfigError,
  aiServerFromEnv,
  privateAiHosts,
  type SharedAiKey,
  sharedAiKeyFromEnv,
} from '../chat/ai-server.ts';
import { ChatWebhookHostsError, chatWebhookHosts } from '../chat-webhook-hosts.ts';
import { HostListError, type HostSettings, hostKeys, hostList } from './hosts.ts';
import { refuseOldSettings, refuseTrailingComments } from './old-settings.ts';

type Env = Readonly<Record<string, string | undefined>>;

export class FrontDoorConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FrontDoorConfigError';
  }
}

export class FrontDoorSetupNeeded extends FrontDoorConfigError {
  readonly missing: readonly string[];
  readonly hostKeys: readonly string[];
  readonly externalUrl: URL | undefined;

  constructor(
    missing: readonly string[],
    hostKeys: readonly string[],
    externalUrl: URL | undefined,
  ) {
    super(`GitQuire needs these settings: ${missing.join(', ')}.`);
    this.name = 'FrontDoorSetupNeeded';
    this.missing = missing;
    this.hostKeys = hostKeys;
    this.externalUrl = externalUrl;
  }
}

export interface FrontDoorSettings {
  dataDir: string;
  externalUrl: URL;
  sessionSecret: string;
  sessionMaxAgeSeconds: number;
  agentTokenDays: number;
  mcpConnectors: boolean;
  accessCheckMs: number;
  wikiIdleMs: number;
  wikisKeptAwake: number;
  hosts: readonly HostSettings[];
  sharedAiKey?: SharedAiKey;
}

const MIN_SESSION_SECRET_LENGTH = 32;
const DEFAULT_SESSION_DAYS = 7;
const DEFAULT_AGENT_TOKEN_DAYS = 90;
const DEFAULT_ACCESS_CHECK_SECONDS = 300;
const DEFAULT_WIKI_IDLE_MINUTES = 30;
const DEFAULT_WIKIS_KEPT_AWAKE = 0;

function numberSetting(
  env: Env,
  name: string,
  fallback: number,
  range: { min: number; max: number; what: string; whole?: boolean },
): number {
  const raw = nonEmpty(env[name]);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  const allowed = range.whole === true ? Number.isInteger(value) : Number.isFinite(value);
  if (!allowed || value < range.min || value > range.max) {
    throw new FrontDoorConfigError(`${name} must be ${range.what}, got "${raw}".`);
  }
  return value;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

const SECRETS_ALSO_AS_FILES = [
  'GITQUIRE_SESSION_SECRET',
  'GITQUIRE_SMTP_URL',
  'GITQUIRE_CHAT_WEBHOOK_URL',
  'GITQUIRE_AI_SERVER_KEY',
] as const;

export function withSecretFiles(
  env: Env,
  readFile: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): Env {
  const out: Record<string, string | undefined> = { ...env };
  for (const name of SECRETS_ALSO_AS_FILES) {
    const fileName = `${name}_FILE`;
    const path = nonEmpty(env[fileName]);
    if (path === undefined) continue;
    if (nonEmpty(env[name]) !== undefined) {
      throw new FrontDoorConfigError(`Set either ${name} or ${fileName}, not both.`);
    }
    try {
      out[name] = readFile(path).trim();
    } catch (err) {
      throw new FrontDoorConfigError(
        `Could not read ${fileName} (${path}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (out[name] === '') {
      throw new FrontDoorConfigError(`${fileName} (${path}) is empty.`);
    }
  }
  return out;
}

export function resolveFrontDoorSettings(
  env: Env,
  dataDir: string,
  readFile: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): FrontDoorSettings {
  refuseOldSettings(env);
  refuseTrailingComments(env);
  let listed: ReturnType<typeof hostList>;
  try {
    listed = hostList(env, readFile);
  } catch (err) {
    if (err instanceof HostListError) throw new FrontDoorConfigError(err.message);
    throw err;
  }
  const sessionSecret = nonEmpty(env.GITQUIRE_SESSION_SECRET);
  const externalRaw = nonEmpty(env.GITQUIRE_EXTERNAL_URL);
  const missing: string[] = [];
  if (externalRaw === undefined) missing.push('GITQUIRE_EXTERNAL_URL');
  if (sessionSecret === undefined) missing.push('GITQUIRE_SESSION_SECRET');
  if (hostKeys(env).length === 0) missing.push('GITQUIRE_HOSTS');
  missing.push(...listed.missing);
  if (sessionSecret !== undefined && sessionSecret.length < MIN_SESSION_SECRET_LENGTH) {
    throw new FrontDoorConfigError(
      `GITQUIRE_SESSION_SECRET must be at least ${MIN_SESSION_SECRET_LENGTH} characters. Generate one with: openssl rand -hex 32`,
    );
  }
  try {
    chatWebhookHosts(env);
  } catch (err) {
    if (err instanceof ChatWebhookHostsError) throw new FrontDoorConfigError(err.message);
    throw err;
  }
  let sharedAiKey: SharedAiKey | undefined;
  try {
    aiServerFromEnv(env);
    privateAiHosts(env);
    sharedAiKey = sharedAiKeyFromEnv(env);
  } catch (err) {
    if (err instanceof AiServerConfigError) throw new FrontDoorConfigError(err.message);
    throw err;
  }
  let externalUrl: URL | undefined;
  if (externalRaw !== undefined) {
    try {
      externalUrl = new URL(externalRaw);
    } catch {
      throw new FrontDoorConfigError(`GITQUIRE_EXTERNAL_URL is not a valid URL: "${externalRaw}".`);
    }
    if (externalUrl.protocol !== 'https:' && externalUrl.protocol !== 'http:') {
      throw new FrontDoorConfigError('GITQUIRE_EXTERNAL_URL must start with https:// or http://.');
    }
    if (externalUrl.pathname !== '/' && externalUrl.pathname !== '') {
      throw new FrontDoorConfigError(
        `GITQUIRE_EXTERNAL_URL must be the server's root address (the wikis live under /w/); got the path ${externalUrl.pathname}.`,
      );
    }
  }
  if (missing.length > 0 || externalUrl === undefined || sessionSecret === undefined) {
    throw new FrontDoorSetupNeeded(missing, hostKeys(env), externalUrl);
  }
  const sessionDaysRaw = nonEmpty(env.GITQUIRE_SESSION_DAYS);
  const sessionDays = sessionDaysRaw === undefined ? DEFAULT_SESSION_DAYS : Number(sessionDaysRaw);
  if (!Number.isFinite(sessionDays) || sessionDays <= 0) {
    throw new FrontDoorConfigError(
      `GITQUIRE_SESSION_DAYS must be a positive number, got "${sessionDaysRaw}".`,
    );
  }
  const agentDaysRaw = nonEmpty(env.GITQUIRE_AGENT_TOKEN_DAYS);
  const agentTokenDays =
    agentDaysRaw === undefined ? DEFAULT_AGENT_TOKEN_DAYS : Number(agentDaysRaw);
  if (!Number.isFinite(agentTokenDays) || agentTokenDays <= 0 || agentTokenDays > 3650) {
    throw new FrontDoorConfigError(
      `GITQUIRE_AGENT_TOKEN_DAYS must be a number of days between 1 and 3650, got "${agentDaysRaw}".`,
    );
  }
  const accessCheckSeconds = numberSetting(
    env,
    'GITQUIRE_ACCESS_CHECK_SECONDS',
    DEFAULT_ACCESS_CHECK_SECONDS,
    { min: 1, max: 3600, what: 'a number of seconds between 1 and 3600' },
  );
  const wikiIdleMinutes = numberSetting(
    env,
    'GITQUIRE_WIKI_IDLE_MINUTES',
    DEFAULT_WIKI_IDLE_MINUTES,
    {
      min: 0.01,
      max: 1440,
      what: 'a number of minutes between 0.01 and 1440',
    },
  );
  const wikisKeptAwake = numberSetting(env, 'GITQUIRE_WIKIS_KEPT_AWAKE', DEFAULT_WIKIS_KEPT_AWAKE, {
    min: 0,
    max: 1000,
    what: 'a whole number between 0 and 1000',
    whole: true,
  });
  return {
    dataDir: resolve(dataDir),
    externalUrl,
    sessionSecret,
    sessionMaxAgeSeconds: Math.round(sessionDays * 24 * 60 * 60),
    agentTokenDays,
    mcpConnectors: ['1', 'on', 'true', 'yes'].includes(
      nonEmpty(env.GITQUIRE_MCP_CONNECTORS)?.toLowerCase() ?? '',
    ),
    accessCheckMs: Math.round(accessCheckSeconds * 1000),
    wikiIdleMs: Math.round(wikiIdleMinutes * 60 * 1000),
    wikisKeptAwake,
    hosts: listed.hosts,
    ...(sharedAiKey === undefined ? {} : { sharedAiKey }),
  };
}
