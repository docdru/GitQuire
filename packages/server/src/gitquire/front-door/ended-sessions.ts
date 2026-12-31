import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GateLogger } from '../access-gate.ts';
import type { DoorAccount } from './door-session.ts';

export interface EndedSessions {
  end: (hostKey: string, account: DoorAccount) => boolean;
  has: (hostKey: string, account: DoorAccount) => boolean;
}

export interface EndedSessionsDeps {
  file?: string;
  log: GateLogger;
  now?: () => number;
  retryMs?: number;
}

const RETRY_MS = 30_000;

export function endedSessionsFile(dataDir: string): string {
  return join(dataDir, 'server', 'ended-sessions.json');
}

function nameOf(hostKey: string, account: DoorAccount): string {
  return `${hostKey}:${account.person.id}:${account.signIn ?? account.exp}`;
}

function load(file: string): Map<string, number> {
  if (!existsSync(file)) return new Map();
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown; ended?: unknown };
  if (parsed.version !== 1 || typeof parsed.ended !== 'object' || parsed.ended === null) {
    throw new Error(`${file} is not a GitQuire list of ended sessions.`);
  }
  return new Map(
    Object.entries(parsed.ended).filter(
      (entry): entry is [string, number] => typeof entry[1] === 'number',
    ),
  );
}

export function openEndedSessions(deps: EndedSessionsDeps): EndedSessions {
  const { file } = deps;
  const now = deps.now ?? Date.now;
  const retryMs = deps.retryMs ?? RETRY_MS;
  let retry: NodeJS.Timeout | undefined;
  const ended = file === undefined ? new Map<string, number>() : load(file);

  function save(): void {
    if (file === undefined) return;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${process.pid}.tmp`;
    const body = { version: 1, ended: Object.fromEntries(ended) };
    writeFileSync(temporary, `${JSON.stringify(body)}\n`, { mode: 0o600 });
    renameSync(temporary, file);
  }

  function trySave(): boolean {
    clearTimeout(retry);
    retry = undefined;
    try {
      save();
      return true;
    } catch (err) {
      deps.log.error({ err }, '[gitquire-door] could not save that a sign-in ended, trying again');
      retry = setTimeout(trySave, retryMs);
      retry.unref();
      return false;
    }
  }

  return {
    end: (hostKey, account) => {
      for (const [name, exp] of ended) if (exp * 1000 <= now()) ended.delete(name);
      ended.set(nameOf(hostKey, account), account.exp);
      return trySave();
    },
    has: (hostKey, account) => ended.has(nameOf(hostKey, account)),
  };
}
