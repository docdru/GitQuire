import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CHAT_KEY_SECRET_ENV, deriveChatKeySecret } from '../chat/key-secret.ts';
import type { DoorHost, HostHealth, RepoLookup } from '../host/types.ts';
import { BOT_LOGIN_ENV } from '../people.ts';
import {
  type MemoryUse,
  MIN_IDLE_BEFORE_MAKING_ROOM_MS,
  ServerBusyError,
} from '../process-pool/memory.ts';
import { runGitSync } from '../repo-bootstrap.ts';
import { createStatusEvents, type StatusEvents } from '../status/events.ts';
import type { AllowedOwners } from './allowed-owners.ts';
import { createWikiProcesses, WIKI_IDLE_MS, WikiClosedError, wikiEnv } from './wiki-processes.ts';
import { openWikiTable, type WikiRecord } from './wiki-table.ts';

const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

const CHILD = `
const http = require('node:http');
const handed = process.env.GITQUIRE_INTERNAL_SECRET_FD === '3' ? require('node:fs').readFileSync(3, 'utf8') : '';
require('node:fs').writeFileSync('HANDED', JSON.stringify({ handed, inEnv: Object.keys(process.env).filter((k) => k.includes('INTERNAL_SECRET') && k !== 'GITQUIRE_INTERNAL_SECRET_FD') }));
const server = http.createServer((req, res) => {
  if (req.url === '/api/gitquire/stop-state') {
    const ok = req.headers['x-gitquire-internal'] === handed;
    res.writeHead(ok ? 200 : 403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ pushedAndClean: !require('node:fs').existsSync('DIRTY') }));
    return;
  }
  if (req.url === '/api/gitquire/sync-now' && req.method === 'POST') {
    const ok = req.headers['x-gitquire-internal'] === handed;
    res.writeHead(ok ? 200 : 403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ started: !require('node:fs').existsSync('NO_SYNC') }));
    return;
  }
  res.writeHead(200);
  res.end('ok');
});
const socket = process.env.GITQUIRE_SOCKET;
server.listen(socket);
process.on('SIGTERM', () => server.close(() => process.exit(0)));
`;

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gq-wikis-test-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const repo = { host: 'github' as const, id: 5, owner: 'team', ownerId: 7, name: 'wiki' };

function record(): WikiRecord {
  return { ...repo, key: 'github-5', state: 'on', formerNames: [], addedBy: 'a', addedAt: '' };
}

describe('wiki process environment (R12)', () => {
  it('passes only the settings a wiki needs, with its own repo, address and token socket, never the secret (it goes over a pipe) nor a host setting of the operator (O3)', () => {
    const env = wikiEnv(
      {
        PATH: '/bin',
        HOME: '/home/gq',
        NODE_EXTRA_CA_CERTS: '/ca.pem',
        GITHUB_APP_ID: '1',
        GITHUB_APP_PRIVATE_KEY: 'key',
        GITHUB_APP_CLIENT_SECRET: 'oauth',
        GITQUIRE_HOST_TOKEN: 'bot',
        GITQUIRE_HOST_TOKEN_FILE: '/run/bot',
        GITQUIRE_HOST_REPO_TOKEN: 'limited',
        GITQUIRE_HOST_CLIENT_SECRET: 'oauth',
        GITQUIRE_SESSION_SECRET: 'session',
        GITQUIRE_WIKIS: 'on',
        GITQUIRE_ALLOWED_OWNERS: 'team',
        GITQUIRE_REPO: 'team/other',
        GITQUIRE_DRAFTS_DIR: '/data/drafts',
        GITQUIRE_MCP_CONNECTORS: 'on',
        GITQUIRE_INTERNAL_SECRET: 'front-door-secret',
        PORT: '8080',
        NODE_OPTIONS: '--require /tmp/x.js',
        LD_PRELOAD: '/tmp/x.so',
        LC_ALL: 'C.UTF-8',
        HTTPS_PROXY: 'http://proxy:3128',
        SOMETHING_ELSE: 'x',
        GITQUIRE_HOST: 'forgejo',
        GITQUIRE_HOST_URL: 'https://code.example.org',
        GITQUIRE_AI_CHAT: 'off',
        GITQUIRE_ADMINS: 'alice',
        GITQUIRE_SMTP_URL: 'smtps://user:password@mail.example.org',
        GITQUIRE_MAIL_FROM: 'wiki@example.org',
        GITQUIRE_MAIL_DOMAINS: 'example.org',
        GITQUIRE_SYNC_MODE: 'off',
        GITQUIRE_AUTO_SYNC_MODE: 'off',
        GITQUIRE_COMMIT_EMAIL_FORMAT: '{login}@x.org',
        GITQUIRE_GITHUB_API_URL: 'https://elsewhere.example',
        GITQUIRE_PROCESS_HEAP_MB: '384',
        GITQUIRE_UPLOAD_MAX_MB: '40',
      },
      record(),
      {
        externalUrl: new URL('https://wiki.example.org'),
        tokenSocket: '/tmp/d/door.sock',
      },
    );
    expect(env).toEqual({
      PATH: '/bin',
      HOME: '/home/gq',
      NODE_EXTRA_CA_CERTS: '/ca.pem',
      LC_ALL: 'C.UTF-8',
      HTTPS_PROXY: 'http://proxy:3128',
      GITQUIRE_AI_CHAT: 'off',
      GITQUIRE_PROCESS_HEAP_MB: '384',
      GITQUIRE_UPLOAD_MAX_MB: '40',
      GITQUIRE_REPO: 'team/wiki',
      GITQUIRE_WIKI_NAME: 'github/team/wiki',
      GITQUIRE_REPO_ID: '5',
      GITQUIRE_EXTERNAL_URL: 'https://wiki.example.org/w/github/team/wiki',
      GITQUIRE_ALLOW_EXTERNAL: '1',
      GITQUIRE_BIND: '127.0.0.1',
      GITQUIRE_DOOR_TOKEN_SOCKET: '/tmp/d/door.sock',
    });
  });
});

describe('wiki settings the operator sets once for all wikis', () => {
  it('passes the AGENTS.md switch to each wiki, where the file is written', () => {
    const env = wikiEnv({ PATH: '/bin', GITQUIRE_AGENTS_FILE: 'off' }, record(), {
      externalUrl: new URL('https://wiki.example.org'),
      tokenSocket: '/tmp/d/door.sock',
    });
    expect(env.GITQUIRE_AGENTS_FILE).toBe('off');
  });

  it('passes the chat webhook hosts the server admin allows on a private network', () => {
    const env = wikiEnv(
      { PATH: '/bin', GITQUIRE_CHAT_WEBHOOK_HOSTS: 'mattermost.internal, chat.example.org' },
      record(),
      { externalUrl: new URL('https://wiki.example.org'), tokenSocket: '/tmp/d/door.sock' },
    );
    expect(env.GITQUIRE_CHAT_WEBHOOK_HOSTS).toBe('mattermost.internal, chat.example.org');
  });

  it('passes the AI server on, but keeps its key in the front door', () => {
    const env = wikiEnv(
      {
        PATH: '/bin',
        GITQUIRE_AI_SERVER_URL: 'https://ai.example.org/v1',
        GITQUIRE_AI_SERVER_MODELS: 'small',
        GITQUIRE_AI_SERVER_HOSTS: 'ollama:11434',
        GITQUIRE_AI_SERVER_KEY: 'shared-1234',
        GITQUIRE_AI_SERVER_KEY_FILE: '/run/secrets/ai',
      },
      record(),
      { externalUrl: new URL('https://wiki.example.org'), tokenSocket: '/tmp/d/door.sock' },
    );
    expect(env.GITQUIRE_AI_SERVER_URL).toBe('https://ai.example.org/v1');
    expect(env.GITQUIRE_AI_SERVER_MODELS).toBe('small');
    expect(env.GITQUIRE_AI_SERVER_HOSTS).toBe('ollama:11434');
    expect(env.GITQUIRE_AI_SERVER_KEY).toBeUndefined();
    expect(env.GITQUIRE_AI_SERVER_KEY_FILE).toBeUndefined();
  });

  it("tells each wiki GitQuire's own account, so people cannot mention it", () => {
    const options = {
      externalUrl: new URL('https://wiki.example.org'),
      tokenSocket: '/tmp/d/door.sock',
    };
    const told = wikiEnv({ PATH: '/bin' }, record(), { ...options, botLogin: 'gitquire-bot' });
    expect(told[BOT_LOGIN_ENV]).toBe('gitquire-bot');
    const passedOn = wikiEnv({ PATH: '/bin', [BOT_LOGIN_ENV]: 'x' }, record(), options);
    expect(passedOn[BOT_LOGIN_ENV]).toBeUndefined();
  });
});

describe('AI chat key inside a wiki', () => {
  const base = { PATH: '/bin', GITQUIRE_SESSION_SECRET: 'x'.repeat(40) };
  const options = {
    externalUrl: new URL('https://wiki.example.org'),
    tokenSocket: '/tmp/d/door.sock',
  };

  it('passes no chat key secret and never the session secret: keys come from the front door (P8)', () => {
    const env = wikiEnv(base, record(), options);
    expect(env.GITQUIRE_SESSION_SECRET).toBeUndefined();
    expect(env[CHAT_KEY_SECRET_ENV]).toBeUndefined();
    expect(Object.values(env)).not.toContain('x'.repeat(40));
    expect(Object.values(env)).not.toContain(deriveChatKeySecret('x'.repeat(40), 'github-5'));
  });
});

function kindsAndTexts(events: StatusEvents): [string, string | undefined, string][] {
  return events.list().map((event) => [event.kind, event.wiki, event.text]);
}

function setup(
  options: {
    dirty?: boolean;
    lookup?: RepoLookup;
    health?: HostHealth | Promise<HostHealth>;
    memory?: () => MemoryUse | undefined;
    keptAwake?: number;
  } = {},
) {
  const data = tempDir();
  const script = join(tempDir(), 'child.cjs');
  writeFileSync(script, CHILD);
  const table = openWikiTable(join(data, 'server', 'wikis.json'));
  const wiki = table.add(repo, 'alice', 0);
  const owners: AllowedOwners = {
    names: new Set(['team']),
    ...table.pinsOn('github'),
  };
  let time = 1_000_000;
  const answers = {
    lookup: options.lookup ?? ({ state: 'found', repo } as RepoLookup),
    health: options.health ?? ('ok' as HostHealth | Promise<HostHealth>),
  };
  const host: Pick<DoorHost, 'repoById' | 'health'> = {
    repoById: async (id) =>
      id === repo.id
        ? answers.lookup
        : ({ state: 'found', repo: { ...repo, id, name: `wiki${id}` } } as RepoLookup),
    health: async () => answers.health,
  };
  const bootstrapped: string[] = [];
  const events = createStatusEvents({ now: () => time });
  const processes = createWikiProcesses({
    dataDir: data,
    externalUrl: new URL('https://wiki.example.org'),
    env: { PATH: process.env.PATH },
    cli: [process.execPath, script],
    hostOf: () => ({ host, owners }),
    table,
    tokenSocket: () => '/tmp/door.sock',
    log: silentLog,
    bootstrap: async (dir) => {
      bootstrapped.push(dir);
      if (options.dirty) writeFileSync(join(dir, 'DIRTY'), '');
    },
    memory: options.memory ?? (() => undefined),
    keptAwake: options.keptAwake,
    events,
    now: () => time,
  });
  cleanup.push(() => processes.stopAll());
  return {
    data,
    table,
    wiki,
    processes,
    answers,
    bootstrapped,
    events,
    another: (id: number) => table.add({ ...repo, id, name: `wiki${id}` }, 'alice', 0),
    advance: (ms: number) => {
      time += ms;
    },
  };
}

describe('wiki processes', () => {
  it('sets up the folder /data/wikis/<host>-<id>/ and starts the wiki on its socket', async () => {
    const { data, wiki, processes, bootstrapped } = setup();
    const socket = await processes.ensure(wiki);
    expect(socket.endsWith('github-5.sock')).toBe(true);
    expect(bootstrapped).toEqual([join(data, 'wikis', 'github-5')]);
    expect(existsSync(join(data, 'wikis', 'github-5'))).toBe(true);
    expect(processes.secretOf('github-5')).toMatch(/^[0-9a-f]{64}$/);
    expect(processes.wikiOfSecret(processes.secretOf('github-5') ?? '')).toBe('github-5');
    expect(processes.wikiOfSecret('x')).toBeUndefined();
    const handed = JSON.parse(readFileSync(join(data, 'wikis', 'github-5', 'HANDED'), 'utf8'));
    expect(handed).toEqual({ handed: processes.secretOf('github-5'), inEnv: [] });
  });

  it('wakes a wiki that is already checked out without setting it up again', async () => {
    const { data, wiki, processes, bootstrapped } = setup();
    const dir = join(data, 'wikis', 'github-5');
    mkdirSync(join(dir, '.gitquire'), { recursive: true });
    writeFileSync(join(dir, '.gitquire', 'config.yml'), '');
    runGitSync(['init', '--initial-branch', 'main'], dir);
    runGitSync(['remote', 'add', 'origin', 'https://github.com/team/before.git'], dir);
    runGitSync(['commit', '--allow-empty', '--no-gpg-sign', '-m', 'first'], dir, {
      GIT_AUTHOR_NAME: 'alice',
      GIT_AUTHOR_EMAIL: 'alice@example.org',
      GIT_COMMITTER_NAME: 'alice',
      GIT_COMMITTER_EMAIL: 'alice@example.org',
    });
    await processes.ensure(wiki);
    expect(processes.isRunning('github-5')).toBe(true);
    expect(bootstrapped).toEqual([]);
    expect(runGitSync(['config', '--get', 'remote.origin.url'], dir).trim()).toBe(
      'https://github.com/team/wiki.git',
    );
  });

  it('disconnects a repository that is gone without waiting for the health answer', async () => {
    const { wiki, table, processes } = setup({
      lookup: { state: 'gone' },
      health: new Promise<HostHealth>(() => {}),
    });
    expect(await processes.check(wiki)).toBe('closed');
    expect(table.byKey(wiki.key)?.reason).toBe('gone');
  });

  it('stops an idle wiki only when it says it is pushed and clean (R6)', async () => {
    const clean = setup();
    await clean.processes.ensure(clean.wiki);
    await clean.processes.sweep();
    expect(clean.processes.isRunning('github-5')).toBe(true);
    clean.advance(WIKI_IDLE_MS + 1);
    await clean.processes.sweep();
    expect(clean.processes.isRunning('github-5')).toBe(false);
    expect(kindsAndTexts(clean.events)).toEqual([
      [
        'sleep',
        'github-5',
        `Put github/team/wiki to sleep: unused for ${Math.round((WIKI_IDLE_MS + 1) / 60_000)} minutes.`,
      ],
      ['start', 'github-5', 'Started github/team/wiki in 0.0 s.'],
    ]);

    const dirty = setup({ dirty: true });
    await dirty.processes.ensure(dirty.wiki);
    dirty.advance(WIKI_IDLE_MS + 1);
    await dirty.processes.sweep();
    expect(dirty.processes.isRunning('github-5')).toBe(true);
  });

  it('keeps the most recently visited wikis awake however long nobody uses them', async () => {
    const { wiki, processes, advance, another } = setup({ keptAwake: 1 });
    const visited = another(6);
    const wokenByGit = another(7);
    await processes.ensure(wiki);
    processes.touch(wiki.key);
    advance(1000);
    await processes.ensure(visited);
    processes.touch(visited.key);
    advance(1000);
    await processes.ensure(wokenByGit);
    advance(10 * WIKI_IDLE_MS);
    await processes.sweep();
    expect(processes.isRunning('github-5')).toBe(false);
    expect(processes.isRunning('github-6')).toBe(true);
    expect(processes.isRunning('github-7')).toBe(false);
    await processes.sweep();
    expect(processes.isRunning('github-6')).toBe(true);
  });

  it('still puts a kept wiki to sleep when memory is tight or it is disconnected', async () => {
    const use = { usedBytes: 0, limitBytes: 1000 };
    const { wiki, table, processes, advance } = setup({ keptAwake: 1, memory: () => use });
    await processes.ensure(wiki);
    advance(MIN_IDLE_BEFORE_MAKING_ROOM_MS);
    use.usedBytes = 900;
    await processes.relieveMemory();
    expect(processes.isRunning('github-5')).toBe(false);
    use.usedBytes = 0;
    await processes.ensure(wiki);
    table.disconnect(wiki.key, 'removed');
    await processes.sweep();
    expect(processes.isRunning('github-5')).toBe(false);
  });

  it('starts the wikis at server start only when all of them stay awake', async () => {
    const all = setup({ keptAwake: 2 });
    all.another(6);
    await all.processes.wakeKept();
    expect(all.processes.isRunning('github-5')).toBe(true);
    expect(all.processes.isRunning('github-6')).toBe(true);

    const some = setup({ keptAwake: 1 });
    some.another(6);
    await some.processes.wakeKept();
    expect(some.processes.isRunning('github-5')).toBe(false);
    expect(some.processes.isRunning('github-6')).toBe(false);
  });

  it('puts the longest-idle wiki to sleep before waking another when memory is above 80 %', async () => {
    const state = { tight: false, running: (_key: string) => false };
    const memory = () => ({
      usedBytes: state.tight && state.running('github-5') ? 850 : 500,
      limitBytes: 1000,
    });
    const { wiki, processes, advance, another, events } = setup({ memory });
    state.running = processes.isRunning;
    const second = another(6);
    const third = another(7);
    await processes.ensure(wiki);
    advance(1000);
    await processes.ensure(second);
    advance(MIN_IDLE_BEFORE_MAKING_ROOM_MS);
    state.tight = true;
    await processes.ensure(third);
    expect(processes.isRunning('github-5')).toBe(false);
    expect(processes.isRunning('github-6')).toBe(true);
    expect(processes.isRunning('github-7')).toBe(true);
    expect(kindsAndTexts(events).slice(0, 2)).toEqual([
      ['start', 'github-7', 'Started github/team/wiki7 in 0.0 s.'],
      [
        'sleep',
        'github-5',
        'Put github/team/wiki to sleep to make room for github/team/wiki7: memory was at 85%.',
      ],
    ]);
  });

  it('puts running wikis idle for a minute to sleep while memory stays above 80 %', async () => {
    const use = { usedBytes: 0, limitBytes: 1000 };
    const { wiki, processes, advance, another, events } = setup({
      memory: () => ({
        ...use,
        usedBytes: use.usedBytes - (processes.isRunning('github-5') ? 0 : 200),
      }),
    });
    const second = another(6);
    const third = another(7);
    await processes.ensure(wiki);
    await processes.ensure(second);
    await processes.ensure(third);
    const release = processes.hold('github-7');
    use.usedBytes = 900;
    await processes.relieveMemory();
    expect(processes.isRunning('github-5')).toBe(true);

    advance(MIN_IDLE_BEFORE_MAKING_ROOM_MS);
    await processes.ensure(second);
    await processes.relieveMemory();
    expect(processes.isRunning('github-5')).toBe(false);
    expect(processes.isRunning('github-6')).toBe(true);
    expect(processes.isRunning('github-7')).toBe(true);
    expect(kindsAndTexts(events)[0]).toEqual([
      'sleep',
      'github-5',
      'Put github/team/wiki to sleep: memory was at 90%.',
    ]);
    release();
  });

  it('leaves running wikis alone while memory is below 80 % or every wiki is in use', async () => {
    const use = { usedBytes: 700, limitBytes: 1000 };
    const { wiki, processes, advance, another } = setup({ memory: () => use });
    const second = another(6);
    await processes.ensure(wiki);
    await processes.ensure(second);
    advance(MIN_IDLE_BEFORE_MAKING_ROOM_MS);
    await processes.relieveMemory();
    expect(processes.isRunning('github-5')).toBe(true);
    expect(processes.isRunning('github-6')).toBe(true);

    const releases = [processes.hold('github-5'), processes.hold('github-6')];
    use.usedBytes = 950;
    await processes.relieveMemory();
    expect(processes.isRunning('github-5')).toBe(true);
    expect(processes.isRunning('github-6')).toBe(true);
    for (const release of releases) release();
  });

  it('answers busy instead of starting a wiki when no idle wiki can make room', async () => {
    const use = { usedBytes: 0, limitBytes: 1000 };
    const { wiki, processes, advance, another } = setup({ memory: () => use });
    const second = another(6);
    const third = another(7);
    await processes.ensure(wiki);
    await processes.ensure(second);
    const release = processes.hold('github-6');
    advance(10);
    use.usedBytes = 900;
    await expect(processes.ensure(third)).rejects.toBeInstanceOf(ServerBusyError);
    expect(processes.isRunning('github-7')).toBe(false);
    expect(processes.isRunning('github-6')).toBe(true);
    advance(MIN_IDLE_BEFORE_MAKING_ROOM_MS);
    await expect(processes.ensure(third)).rejects.toBeInstanceOf(ServerBusyError);
    expect(processes.isRunning('github-5')).toBe(false);
    expect(processes.isRunning('github-6')).toBe(true);
    release();
    use.usedBytes = 100;
    await processes.ensure(third);
    expect(processes.isRunning('github-7')).toBe(true);
  });

  it('puts a wiki to sleep when an admin asks, only when pushed and clean and nobody is connected', async () => {
    const clean = setup();
    expect(await clean.processes.sleep('github-5')).toBe('not-running');
    await clean.processes.ensure(clean.wiki);
    const release = clean.processes.hold('github-5');
    expect(await clean.processes.sleep('github-5')).toBe('refused');
    expect(clean.processes.isRunning('github-5')).toBe(true);
    release();
    expect(await clean.processes.sleep('github-5')).toBe('slept');
    expect(clean.processes.isRunning('github-5')).toBe(false);

    const dirty = setup({ dirty: true });
    await dirty.processes.ensure(dirty.wiki);
    expect(await dirty.processes.sleep('github-5')).toBe('refused');
    expect(dirty.processes.isRunning('github-5')).toBe(true);
  });

  it('asks a running wiki to sync over its socket with its secret, and never wakes an asleep one', async () => {
    const { data, wiki, processes, bootstrapped } = setup();
    expect(await processes.syncNow('github-5')).toBe('asleep');
    expect(processes.isRunning('github-5')).toBe(false);
    expect(bootstrapped).toEqual([]);
    await processes.ensure(wiki);
    expect(await processes.syncNow('github-5')).toBe('synced');
    writeFileSync(join(data, 'wikis', 'github-5', 'NO_SYNC'), '');
    expect(await processes.syncNow('github-5')).toBe('refused');
  });

  it('keeps a wiki with an open live-editing connection running', async () => {
    const { wiki, processes, advance } = setup();
    await processes.ensure(wiki);
    const release = processes.hold('github-5');
    advance(WIKI_IDLE_MS + 1);
    await processes.sweep();
    expect(processes.isRunning('github-5')).toBe(true);
    release();
    advance(WIKI_IDLE_MS + 1);
    await processes.sweep();
    expect(processes.isRunning('github-5')).toBe(false);
  });

  it('follows a rename, and stops a renamed wiki once it is pushed and clean so it restarts under the new name (R10)', async () => {
    const { table, wiki, processes, answers } = setup();
    await processes.ensure(wiki);
    answers.lookup = { state: 'found', repo: { ...repo, name: 'handbook' } };
    expect(await processes.check(wiki)).toBe('runnable');
    expect(table.byKey('github-5')).toMatchObject({
      name: 'handbook',
      formerNames: [{ owner: 'team', name: 'wiki' }],
    });
    await processes.sweep();
    expect(processes.isRunning('github-5')).toBe(false);
  });

  it('disconnects a wiki moved to an owner that is not allowed and does not start it (R18, R11)', async () => {
    const { table, wiki, processes } = setup({
      lookup: { state: 'found', repo: { ...repo, owner: 'other', ownerId: 9 } },
    });
    await expect(processes.ensure(wiki)).rejects.toBeInstanceOf(WikiClosedError);
    expect(table.byKey('github-5')).toMatchObject({
      state: 'disconnected',
      reason: 'owner-not-allowed',
    });
    expect(table.list()).toHaveLength(1);
  });

  it('disconnects on a refused token or a removed app, and reconnects when the host answers again (R15)', async () => {
    const { table, wiki, processes, answers } = setup({ health: 'refused:removed' });
    expect(await processes.check(wiki)).toBe('closed');
    expect(table.byKey('github-5')).toMatchObject({ state: 'disconnected', reason: 'removed' });
    answers.health = 'unreachable';
    expect(await processes.check(wiki)).toBe('closed');
    answers.health = 'ok';
    expect(await processes.check(wiki)).toBe('runnable');
    expect(table.byKey('github-5')?.state).toBe('on');
    answers.lookup = { state: 'gone' };
    expect(await processes.check(wiki)).toBe('closed');
    expect(table.byKey('github-5')?.reason).toBe('gone');
  });

  it('starts a wiki while the host is unreachable once its owner was confirmed by id (R14)', async () => {
    const { table, wiki, processes } = setup({ lookup: { state: 'unreachable' } });
    expect(await processes.check(wiki)).toBe('unreachable');
    await expect(processes.ensure(wiki)).rejects.toThrow(/never confirmed/);
    expect(processes.isRunning('github-5')).toBe(false);
    table.pinsOn('github').pin('team', 7);
    await expect(processes.ensure(wiki)).resolves.toContain('github-5.sock');
  });

  it('shows running wikis with last use, holds and pid, read-only, and forgets them once asleep', async () => {
    const { wiki, processes, advance } = setup();
    expect(processes.snapshot()).toEqual([]);
    const opened = processes.ensure(wiki);
    await Promise.resolve();
    expect(processes.snapshot().map((live) => live.state)).toEqual(['starting']);
    await opened;
    const release = processes.hold('github-5');
    const [live] = processes.snapshot();
    expect(live).toMatchObject({
      key: 'github-5',
      state: 'running',
      lastUsedAt: 1_000_000,
      holds: 1,
    });
    expect(live?.pid).toEqual(expect.any(Number));
    expect(live?.socket.endsWith('github-5.sock')).toBe(true);
    expect(processes.isRunning('github-5')).toBe(true);
    release();
    advance(WIKI_IDLE_MS + 1);
    await processes.sweep();
    expect(processes.snapshot()).toEqual([]);
    expect(processes.lastUsedAt('github-5')).toBe(1_000_000);
  });

  it('forgets the secret of a wiki whose process has stopped', async () => {
    const { wiki, processes, advance } = setup();
    await processes.ensure(wiki);
    const secret = processes.secretOf('github-5') ?? '';
    expect(processes.wikiOfSecret(secret)).toBe('github-5');
    advance(WIKI_IDLE_MS + 1);
    await processes.sweep();
    expect(processes.isRunning('github-5')).toBe(false);
    expect(processes.secretOf('github-5')).toBeUndefined();
    expect(processes.wikiOfSecret(secret)).toBeUndefined();
  });
});
