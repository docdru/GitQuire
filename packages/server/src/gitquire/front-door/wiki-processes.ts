import { type ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import type { GateLogger } from '../access-gate.ts';
import { DOOR_TOKEN_SOCKET_ENV, resolveDoorSyncConfig } from '../door-token.ts';
import { HOST_KEY_ENV, HOST_LABEL_ENV } from '../host/names.ts';
import { repoChange } from '../host/renames.ts';
import type { DoorHost, Refusal } from '../host/types.ts';
import {
  handSecret,
  INTERNAL_REQUEST_HEADER,
  SECRET_PIPE_STDIO,
  secretPipeEnv,
} from '../internal-request.ts';
import { BOT_LOGIN_ENV } from '../people.ts';
import {
  containerMemory,
  freeMemory,
  makeRoom,
  type ReadMemory,
  type Sleeper,
} from '../process-pool/memory.ts';
import {
  createProcessPool,
  type ProcessPool,
  type SocketAnswer,
  type SocketGet,
  type SpawnFn,
  socketGet,
  socketPost,
} from '../process-pool/pool.ts';
import { resumeCheckout } from '../repo-bootstrap.ts';
import { REPO_ID_ENV } from '../repo-pin.ts';
import { safeEqual } from '../signed-cookie.ts';
import { memoryPercent, type StatusEventSink, wikiLabel } from '../status/events.ts';
import { WIKI_SYNC_NOW_PATH } from '../status/report.ts';
import { WIKI_NAME_ENV } from '../wiki-name.ts';
import { type AllowedOwners, ownerAllowed } from './allowed-owners.ts';
import type { HostSettings } from './hosts.ts';
import { type WikiRecord, type WikiTable, wikiDir, wikiName, wikiPrefix } from './wiki-table.ts';

type Env = Readonly<Record<string, string | undefined>>;

export const WIKI_IDLE_MS = 30 * 60 * 1000;
const WIKI_STOP_GRACE_MS = 55_000;
const SWEEP_MS = 60_000;
export const MEMORY_CHECK_MS = 15_000;

const PASSED_SETTINGS = new Set([
  'GITQUIRE_GIT_NAME',
  'GITQUIRE_GIT_EMAIL',
  'GITQUIRE_AI_CHAT',
  'GITQUIRE_ANTHROPIC_BASE_URL',
  'GITQUIRE_MISTRAL_BASE_URL',
  'GITQUIRE_AI_SERVER_URL',
  'GITQUIRE_AI_SERVER_MODELS',
  'GITQUIRE_AI_SERVER_NAME',
  'GITQUIRE_AI_SERVER_MAX_TOKENS',
  'GITQUIRE_AI_SERVER_HOSTS',
  'GITQUIRE_CHAT_WEBHOOK_URL',
  'GITQUIRE_CHAT_FORMAT',
  'GITQUIRE_CHAT_WEBHOOK_HOSTS',
  'GITQUIRE_NAMING',
  'GITQUIRE_AGENTS_FILE',
  'GITQUIRE_LANG',
  'GITQUIRE_LOG_LEVEL',
  'GITQUIRE_CONSOLE_LEVEL',
  'GITQUIRE_FILE_LEVEL',
  'GITQUIRE_GIT_TIMEOUT_MS',
  'GITQUIRE_SEARCH_MAX_ENTRIES',
  'GITQUIRE_SHOWALL_MAX_ENTRIES',
  'GITQUIRE_CHANNEL',
  'GITQUIRE_PROCESS_HEAP_MB',
  'GITQUIRE_DRAFT_IDLE_MINUTES',
  'GITQUIRE_UPLOAD_MAX_MB',
]);

const PASSED_SYSTEM = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LANGUAGE',
  'TZ',
  'TMPDIR',
  'TERM',
  'NODE_ENV',
  'NODE_COMPILE_CACHE',
  'NODE_EXTRA_CA_CERTS',
  'NODE_USE_ENV_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'GIT_SSL_CAINFO',
  'GIT_SSL_CAPATH',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'CI',
]);

function isPassed(name: string): boolean {
  const upper = name.toUpperCase();
  if (upper.startsWith('GITQUIRE_')) return PASSED_SETTINGS.has(upper);
  if (upper.startsWith('LC_')) return true;
  return PASSED_SYSTEM.has(upper);
}

function hostEnv(host: HostSettings): Record<string, string> {
  const addresses: Record<string, string> =
    host.kind === 'forgejo'
      ? { GITQUIRE_HOST_URL: host.webUrl, GITQUIRE_HOST_API_URL: host.apiUrl }
      : { GITQUIRE_GITHUB_WEB_URL: host.webUrl, GITQUIRE_GITHUB_API_URL: host.apiUrl };
  return {
    GITQUIRE_HOST: host.kind,
    ...addresses,
    [HOST_KEY_ENV]: host.key,
    [HOST_LABEL_ENV]: host.label,
    ...(host.commitEmailFormat === undefined
      ? {}
      : { GITQUIRE_COMMIT_EMAIL_FORMAT: host.commitEmailFormat }),
    ...(host.serverAdmins.size === 0 ? {} : { GITQUIRE_ADMINS: [...host.serverAdmins].join(',') }),
  };
}

export function wikiEnv(
  base: Env,
  wiki: WikiRecord,
  options: { externalUrl: URL; tokenSocket: string; host?: HostSettings; botLogin?: string },
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined || !isPassed(name)) continue;
    env[name] = value;
  }
  if (options.host !== undefined) Object.assign(env, hostEnv(options.host));
  return {
    ...env,
    GITQUIRE_REPO: `${wiki.owner}/${wiki.name}`,
    [WIKI_NAME_ENV]: wikiName(wiki),
    [REPO_ID_ENV]: String(wiki.id),
    GITQUIRE_EXTERNAL_URL: `${options.externalUrl.origin}${wikiPrefix(wiki)}`,
    GITQUIRE_ALLOW_EXTERNAL: '1',
    GITQUIRE_BIND: '127.0.0.1',
    [DOOR_TOKEN_SOCKET_ENV]: options.tokenSocket,
    ...(options.botLogin === undefined ? {} : { [BOT_LOGIN_ENV]: options.botLogin }),
  };
}

type WikiCheck = 'runnable' | 'closed' | 'unreachable';

export interface LiveWiki {
  key: string;
  state: 'running' | 'starting';
  lastUsedAt: number | undefined;
  holds: number;
  pid: number | undefined;
  socket: string;
}
export type SleepOutcome = 'slept' | 'refused' | 'not-running';
export type SyncNowOutcome = 'synced' | 'refused' | 'asleep' | 'starting' | 'failed';

export interface WikiProcesses {
  ensure: (wiki: WikiRecord) => Promise<string>;
  check: (wiki: WikiRecord) => Promise<WikiCheck>;
  secretOf: (key: string) => string | undefined;
  wikiOfSecret: (secret: string) => string | undefined;
  touch: (key: string) => void;
  hold: (key: string) => () => void;
  isRunning: (key: string) => boolean;
  sweep: () => Promise<void>;
  wakeKept: () => Promise<void>;
  relieveMemory: () => Promise<void>;
  sleep: (key: string) => Promise<SleepOutcome>;
  syncNow: (key: string) => Promise<SyncNowOutcome>;
  stopAll: () => Promise<void>;
  retire: (key: string) => Promise<void>;
  snapshot: () => LiveWiki[];
  lastUsedAt: (key: string) => number | undefined;
}

export interface WikiHost {
  host: Pick<DoorHost, 'repoById' | 'health'>;
  owners: AllowedOwners;
  settings?: HostSettings;
  botLogin?: () => Promise<string | undefined>;
}

export interface WikiProcessesDeps {
  dataDir: string;
  externalUrl: URL;
  env: Env;
  cli: readonly string[];
  hostOf: (wiki: WikiRecord) => WikiHost | undefined;
  table: WikiTable;
  tokenSocket: () => string;
  log: GateLogger;
  spawn?: SpawnFn;
  get?: (socket: string, path: string, headers: Record<string, string>) => Promise<SocketAnswer>;
  post?: (socket: string, path: string, headers: Record<string, string>) => Promise<SocketAnswer>;
  bootstrap?: (dir: string, env: Record<string, string>, secret: string) => Promise<void>;
  socketDir?: string;
  idleMs?: number;
  keptAwake?: number;
  heapMb?: number;
  memory?: ReadMemory;
  events?: StatusEventSink;
  now?: () => number;
}

export class WikiClosedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WikiClosedError';
  }
}

function runBootstrap(
  cli: readonly string[],
): (dir: string, env: Record<string, string>, secret: string) => Promise<void> {
  return (dir, env, secret) =>
    new Promise((resolve, reject) => {
      const [command, ...args] = cli;
      if (command === undefined) {
        reject(new Error('GitQuire does not know how to set up a wiki folder.'));
        return;
      }
      const child: ChildProcess = nodeSpawn(command, [...args, 'gitquire-bootstrap', dir], {
        cwd: dir,
        env: secretPipeEnv(env),
        stdio: SECRET_PIPE_STDIO,
      });
      handSecret(child, secret);
      child.once('error', reject);
      child.once('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Setting up the wiki folder ${dir} failed (exit ${code}).`));
      });
    });
}

export function createWikiProcesses(deps: WikiProcessesDeps): WikiProcesses {
  const now = deps.now ?? Date.now;
  const idleMs = deps.idleMs ?? WIKI_IDLE_MS;
  const memory = deps.memory ?? (() => containerMemory());
  const secrets = new Map<string, string>();
  const bySocket = new Map<string, string>();
  const lastUsed = new Map<string, number>();
  const lastVisited = new Map<string, number>();
  const keptAwake = deps.keptAwake ?? 0;
  const holds = new Map<string, number>();
  const startedAs = new Map<string, string>();
  const starting = new Set<string>();
  const opening = new Map<string, number>();
  const bootstrap = deps.bootstrap ?? runBootstrap(deps.cli);
  const plainGet = deps.get ?? socketGet;

  const get: SocketGet = (socket, path) => {
    const key = bySocket.get(socket);
    const secret = key === undefined ? undefined : secrets.get(key);
    return plainGet(
      socket,
      path,
      secret === undefined ? {} : { [INTERNAL_REQUEST_HEADER]: secret },
    );
  };

  const pool: ProcessPool = createProcessPool({
    label: 'wikis',
    cli: deps.cli,
    log: deps.log,
    socketDir: deps.socketDir,
    spawn: deps.spawn,
    get,
    idleMs: Number.POSITIVE_INFINITY,
    stopGraceMs: WIKI_STOP_GRACE_MS,
    heapMb: deps.heapMb,
    now,
  });

  async function check(wiki: WikiRecord): Promise<WikiCheck> {
    const entry = deps.hostOf(wiki);
    if (entry === undefined) return 'closed';
    const healthUnderStoredName = entry.host.health(wiki);
    healthUnderStoredName.catch(() => undefined);
    const change = repoChange(wiki, await entry.host.repoById(wiki.id));
    if (change.change === 'unreachable') return wiki.state === 'on' ? 'unreachable' : 'closed';
    if (change.change === 'gone' || change.change === 'mismatch') {
      deps.table.disconnect(wiki.key, 'gone');
      return 'closed';
    }
    if (change.change === 'refused') {
      deps.table.disconnect(wiki.key, change.refusal);
      return 'closed';
    }
    if (change.change === 'renamed') {
      deps.log.info({ wiki: wiki.key, to: change.to }, '[gitquire-wikis] repository renamed');
      deps.table.rename(wiki.key, change.to);
    }
    if (change.change === 'moved') {
      deps.log.info({ wiki: wiki.key, to: change.to }, '[gitquire-wikis] repository moved');
      deps.table.rename(wiki.key, change.to, change.ownerId);
    }
    if (!ownerAllowed(entry.owners, wiki)) {
      deps.table.disconnect(wiki.key, 'owner-not-allowed');
      return 'closed';
    }
    const health = await (change.change === 'same'
      ? healthUnderStoredName
      : entry.host.health(wiki));
    if (health === 'unreachable') return wiki.state === 'on' ? 'unreachable' : 'closed';
    if (health !== 'ok') {
      deps.table.disconnect(wiki.key, health.slice('refused:'.length) as Refusal);
      return 'closed';
    }
    if (wiki.state !== 'on') {
      deps.log.info({ wiki: wiki.key }, '[gitquire-wikis] wiki reconnected');
      deps.table.connect(wiki.key);
    }
    return 'runnable';
  }

  function live(key: string): boolean {
    return starting.has(key) || pool.isRunning(key);
  }

  function forgetStopped(): void {
    for (const key of secrets.keys()) {
      if (live(key)) continue;
      const secret = secrets.get(key);
      secrets.delete(key);
      for (const [socket, owner] of bySocket) if (owner === key) bySocket.delete(socket);
      if (secret !== undefined) startedAs.delete(key);
    }
  }

  function ownerConfirmed(wiki: WikiRecord): boolean {
    const owners = deps.hostOf(wiki)?.owners;
    if (owners === undefined) return false;
    const pinned = owners.pinned();
    return [...owners.names].some((name) => pinned[name] === wiki.ownerId);
  }

  function sleepers(except?: string): Sleeper[] {
    return pool
      .running()
      .filter((key) => key !== except && (holds.get(key) ?? 0) === 0)
      .map((key) => ({ id: key, idleSinceMs: lastUsed.get(key) ?? 0 }));
  }

  function nameOf(key: string): string {
    const wiki = deps.table.byKey(key);
    return wiki === undefined ? key : wikiLabel(wiki);
  }

  let relieving: Promise<void> | undefined;

  function relieveMemory(): Promise<void> {
    relieving ??= freeMemory({
      memory,
      candidates: () => sleepers(),
      sleep: (key) => stopIfStoppable(key, 'memory is tight'),
      now,
      onSlept: (key, use) => {
        deps.log.info(
          { wiki: key, usedMb: Math.round(use.usedBytes / 1048576) },
          '[gitquire-wikis] memory is tight: put an idle wiki to sleep',
        );
        deps.events?.record(
          'sleep',
          `Put ${nameOf(key)} to sleep: memory was at ${memoryPercent(use)}%.`,
          key,
        );
      },
    })
      .then(() => undefined)
      .catch((err: unknown) =>
        deps.log.warn({ err }, '[gitquire-wikis] making room while running failed'),
      )
      .finally(() => {
        relieving = undefined;
      });
    return relieving;
  }

  function ensure(wiki: WikiRecord): Promise<string> {
    lastUsed.set(wiki.key, now());
    const key = wiki.key;
    opening.set(key, (opening.get(key) ?? 0) + 1);
    const done = () => {
      const left = (opening.get(key) ?? 1) - 1;
      if (left > 0) opening.set(key, left);
      else opening.delete(key);
    };
    const started = open(wiki);
    started.then(done, done);
    return started;
  }

  function snapshot(): LiveWiki[] {
    const keys = new Set([...opening.keys(), ...starting, ...pool.running()]);
    return [...keys].map((key) => ({
      key,
      state: starting.has(key) || opening.has(key) ? 'starting' : 'running',
      lastUsedAt: lastUsed.get(key),
      holds: holds.get(key) ?? 0,
      pid: pool.pid(key),
      socket: pool.socketPath(key),
    }));
  }

  function open(wiki: WikiRecord): Promise<string> {
    let startedAt: number | undefined;
    const ready = pool.ensure(wiki.key, async () => {
      const verdict = await check(wiki);
      if (verdict === 'closed' || wiki.state !== 'on') {
        throw new WikiClosedError(`The wiki ${wiki.owner}/${wiki.name} is disconnected.`);
      }
      if (verdict === 'unreachable' && !ownerConfirmed(wiki)) {
        throw new Error(
          `The host cannot be reached, and the owner of ${wiki.owner}/${wiki.name} was never confirmed by id.`,
        );
      }
      await makeRoom({
        memory,
        candidates: () => sleepers(wiki.key),
        sleep: (key) => stopIfStoppable(key, 'making room'),
        now,
        onSlept: (key, use) => {
          deps.log.info(
            { wiki: key, for: wiki.key, usedMb: Math.round(use.usedBytes / 1048576) },
            '[gitquire-wikis] memory is tight: put an idle wiki to sleep',
          );
          deps.events?.record(
            'sleep',
            `Put ${nameOf(key)} to sleep to make room for ${wikiLabel(wiki)}: memory was at ${memoryPercent(use)}%.`,
            key,
          );
        },
      });
      starting.add(wiki.key);
      startedAt = now();
      try {
        return await prepare(wiki);
      } finally {
        starting.delete(wiki.key);
      }
    });
    if (deps.events === undefined) return ready;
    const events = deps.events;
    return ready.then((socket) => {
      if (startedAt !== undefined) {
        const seconds = ((now() - startedAt) / 1000).toFixed(1);
        events.record('start', `Started ${wikiLabel(wiki)} in ${seconds} s.`, wiki.key);
      }
      return socket;
    });
  }

  async function prepare(
    wiki: WikiRecord,
  ): Promise<{ cwd: string; env: Record<string, string>; secret: string }> {
    const dir = wikiDir(deps.dataDir, wiki);
    mkdirSync(dir, { recursive: true });
    const secret = randomBytes(32).toString('hex');
    secrets.set(wiki.key, secret);
    bySocket.set(pool.socketPath(wiki.key), wiki.key);
    const host = deps.hostOf(wiki);
    const botLogin = await host?.botLogin?.().catch((err: unknown) => {
      deps.log.warn(
        { err, wiki: wiki.key },
        "[gitquire-wikis] could not look up GitQuire's account",
      );
      return undefined;
    });
    const env = wikiEnv(deps.env, wiki, {
      externalUrl: deps.externalUrl,
      tokenSocket: deps.tokenSocket(),
      host: host?.settings,
      ...(botLogin === undefined ? {} : { botLogin }),
    });
    const door = resolveDoorSyncConfig(env);
    const resumed = door !== undefined && (await resumeCheckout(dir, door));
    if (!resumed) await bootstrap(dir, env, secret);
    startedAs.set(wiki.key, `${wiki.owner}/${wiki.name}`);
    return { cwd: dir, env, secret };
  }

  async function stopIfStoppable(key: string, why: string): Promise<boolean> {
    const state = await pool.stopState(key);
    if (state?.pushedAndClean !== true) {
      deps.log.info({ wiki: key, why }, '[gitquire-wikis] not stopping: not pushed and clean yet');
      return false;
    }
    if ((holds.get(key) ?? 0) > 0) {
      deps.log.info({ wiki: key, why }, '[gitquire-wikis] not stopping: people are connected');
      return false;
    }
    deps.log.info({ wiki: key, why }, '[gitquire-wikis] stopping a wiki process');
    await pool.stop(key);
    return true;
  }

  async function sleep(key: string): Promise<SleepOutcome> {
    if (!pool.isRunning(key) || starting.has(key)) return 'not-running';
    if ((holds.get(key) ?? 0) > 0) {
      deps.log.info(
        { wiki: key, why: 'an admin asked' },
        '[gitquire-wikis] not stopping: people are connected',
      );
      return 'refused';
    }
    return (await stopIfStoppable(key, 'an admin asked')) ? 'slept' : 'refused';
  }

  async function syncNow(key: string): Promise<SyncNowOutcome> {
    const secret = secrets.get(key);
    if (starting.has(key)) return 'starting';
    if (!pool.isRunning(key) || secret === undefined) return 'asleep';
    const post = deps.post ?? socketPost;
    try {
      const answer = await post(pool.socketPath(key), WIKI_SYNC_NOW_PATH, {
        [INTERNAL_REQUEST_HEADER]: secret,
      });
      if (answer.status !== 200) return 'failed';
      const value = JSON.parse(answer.body) as { started?: unknown };
      return value.started === true ? 'synced' : 'refused';
    } catch (err) {
      deps.log.warn({ err, wiki: key }, '[gitquire-wikis] asking a wiki to sync failed');
      return 'failed';
    }
  }

  function keptKeys(): Set<string> {
    const visited = (key: string) => lastVisited.get(key) ?? 0;
    return new Set(
      pool
        .running()
        .filter((key) => deps.table.byKey(key)?.state === 'on')
        .sort((a, b) => visited(b) - visited(a))
        .slice(0, keptAwake),
    );
  }

  async function wakeKept(): Promise<void> {
    const wikis = deps.table.list().filter((wiki) => wiki.state === 'on');
    if (wikis.length > keptAwake) return;
    for (const wiki of wikis) {
      await ensure(wiki).catch((err: unknown) =>
        deps.log.warn({ err, wiki: wiki.key }, '[gitquire-wikis] could not wake a kept wiki'),
      );
    }
  }

  async function sweep(): Promise<void> {
    forgetStopped();
    const kept = keptKeys();
    for (const key of pool.running()) {
      if ((holds.get(key) ?? 0) > 0) continue;
      const wiki = deps.table.byKey(key);
      const renamed = wiki !== undefined && startedAs.get(key) !== `${wiki.owner}/${wiki.name}`;
      const closed = wiki === undefined || wiki.state !== 'on';
      const idle = !kept.has(key) && now() - (lastUsed.get(key) ?? 0) > idleMs;
      if (renamed || closed || idle) {
        const why = renamed ? 'renamed' : closed ? 'disconnected' : 'idle';
        const idleMinutes = Math.round((now() - (lastUsed.get(key) ?? 0)) / 60_000);
        const stopped = await stopIfStoppable(key, why).catch((err: unknown) => {
          deps.log.warn({ err, wiki: key }, '[gitquire-wikis] stop failed');
          return false;
        });
        if (stopped && why === 'idle') {
          deps.events?.record(
            'sleep',
            `Put ${nameOf(key)} to sleep: unused for ${idleMinutes} minutes.`,
            key,
          );
        }
      }
    }
  }

  const timer = setInterval(
    () => {
      void sweep();
    },
    Math.min(SWEEP_MS, idleMs),
  );
  timer.unref();
  const memoryTimer = setInterval(() => {
    void relieveMemory();
  }, MEMORY_CHECK_MS);
  memoryTimer.unref();

  return {
    ensure,
    check,
    secretOf: (key) => (live(key) ? secrets.get(key) : undefined),
    wikiOfSecret: (secret) => {
      for (const [key, value] of secrets) {
        if (live(key) && safeEqual(value, secret)) return key;
      }
      return undefined;
    },
    touch: (key) => {
      lastUsed.set(key, now());
      lastVisited.set(key, now());
    },
    hold: (key) => {
      holds.set(key, (holds.get(key) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds.set(key, Math.max(0, (holds.get(key) ?? 1) - 1));
        lastUsed.set(key, now());
        lastVisited.set(key, now());
      };
    },
    isRunning: pool.isRunning,
    snapshot,
    lastUsedAt: (key) => lastUsed.get(key),
    sweep,
    wakeKept,
    relieveMemory,
    sleep,
    syncNow,
    stopAll: async () => {
      clearInterval(timer);
      clearInterval(memoryTimer);
      await pool.stopAll();
    },
    retire: async (key) => {
      if (pool.isRunning(key)) {
        deps.log.info({ wiki: key }, '[gitquire-wikis] stopping a wiki process: removed');
        await pool.stop(key);
      }
      secrets.delete(key);
      bySocket.delete(pool.socketPath(key));
      startedAs.delete(key);
      lastUsed.delete(key);
      lastVisited.delete(key);
      holds.delete(key);
    },
  };
}
