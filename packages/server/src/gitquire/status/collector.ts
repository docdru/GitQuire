import { readFileSync, statfsSync } from 'node:fs';
import { resolve } from 'node:path';
import { getLocalDir } from '../../config/paths.ts';
import type { DraftRecord } from '../drafts/model.ts';
import { isOpen } from '../drafts/model.ts';
import { draftsStatePath } from '../drafts/store.ts';
import { hostKeyOf } from '../front-door/hosts.ts';
import { REASON_TEXT } from '../front-door/pages.ts';
import type { LiveWiki, WikiProcesses } from '../front-door/wiki-processes.ts';
import {
  type WikiRecord,
  type WikiTable,
  wikiDir,
  wikiName,
  wikiPrefix,
} from '../front-door/wiki-table.ts';
import { INTERNAL_REQUEST_HEADER } from '../internal-request.ts';
import {
  containerMemory,
  MEMORY_ROOM_SHARE,
  type MemoryUse,
  type ReadMemory,
} from '../process-pool/memory.ts';
import { type SocketAnswer, socketGet } from '../process-pool/pool.ts';
import { readProcRss } from './proc-rss.ts';
import {
  type Attention,
  type BusyCounts,
  type DraftSummary,
  PUSH_FAILING_ATTENTION_MS,
  type ServerStatus,
  STATUS_CACHE_MS,
  type StatusEvent,
  type StatusReport,
  type SyncSummary,
  WIKI_STATUS_PATH,
  WIKI_STATUS_TIMEOUT_MS,
  type WikiProcessStatus,
  WikiProcessStatusSchema,
  type WikiStatus,
} from './report.ts';

type SocketGetWithHeaders = (
  socket: string,
  path: string,
  headers: Record<string, string>,
) => Promise<SocketAnswer>;

interface StatusEventSource {
  list: () => StatusEvent[];
  busy: () => BusyCounts;
  record?: (kind: 'busy', text: string, wiki?: string, count?: number) => void;
}

interface VolumeUse {
  usedBytes: number;
  freeBytes: number;
}

interface HostOfWiki {
  key: string;
  names: { label: string };
}

export interface StatusCollectorDeps {
  version: string;
  startedAt: number;
  dataDir: string;
  table: Pick<WikiTable, 'list'>;
  hostOf: (wiki: WikiRecord) => HostOfWiki | undefined;
  processes: Pick<WikiProcesses, 'snapshot' | 'lastUsedAt' | 'secretOf'>;
  syncSummaryFromState: (state: unknown) => SyncSummary | null;
  heapLimitMb: number | undefined;
  mcpSessions?: () => { open: number; max: number } | undefined;
  events?: StatusEventSource;
  get?: SocketGetWithHeaders;
  readRss?: (pid: number) => number | undefined;
  readText?: (path: string) => string | undefined;
  memory?: ReadMemory;
  volume?: (dataDir: string) => VolumeUse | undefined;
  now?: () => number;
  timeoutMs?: number;
  cacheMs?: number;
}

export interface StatusCollector {
  collect: () => Promise<StatusReport>;
}

const NO_EVENTS: StatusEventSource = {
  list: () => [],
  busy: () => ({ today: 0, last7Days: 0, lastAt: null }),
};

function readTextOrUndefined(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

function dataVolume(dataDir: string): VolumeUse | undefined {
  try {
    const stats = statfsSync(dataDir);
    return {
      usedBytes: Math.max(0, (stats.blocks - stats.bfree) * stats.bsize),
      freeBytes: stats.bavail * stats.bsize,
    };
  } catch {
    return undefined;
  }
}

function syncStatePath(projectDir: string): string {
  return resolve(getLocalDir(projectDir), 'sync-state.json');
}

function iso(ms: number | undefined): string | null {
  return ms === undefined ? null : new Date(ms).toISOString();
}

function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('No answer in time.')), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

function durationText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 120) return `${minutes} minutes`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} hours`;
  return `${Math.floor(hours / 24)} days`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function attentionFor(
  wikis: readonly WikiStatus[],
  memory: ServerStatus['memory'],
  now: number,
): Attention[] {
  const out: Attention[] = [];
  if (memory !== null && memory.usedBytes > memory.tightShare * memory.limitBytes) {
    const percent = Math.round((memory.usedBytes / memory.limitBytes) * 100);
    out.push({
      kind: 'memory-tight',
      text: `Memory is at ${percent}%: GitQuire puts idle wikis to sleep above ${Math.round(memory.tightShare * 100)}%.`,
    });
  }
  for (const wiki of wikis) {
    const name = `${wiki.owner}/${wiki.name}`;
    if (wiki.state === 'disconnected') {
      const why = REASON_TEXT[wiki.disconnectReason ?? ''];
      out.push({
        kind: 'disconnected',
        wiki: wiki.key,
        text: why === undefined ? `${name} is disconnected.` : `${name} is disconnected: ${why}`,
      });
    }
    if (!wiki.answered) {
      out.push({
        kind: 'no-answer',
        wiki: wiki.key,
        text: `${name} did not answer in time.`,
      });
    }
    const sync = wiki.sync;
    if (sync === null) continue;
    if (sync.consecutivePushFailures > 0) {
      const lastOk = sync.lastPushOkAt === null ? Number.NaN : Date.parse(sync.lastPushOkAt);
      const tries = plural(sync.consecutivePushFailures, 'try', 'tries');
      if (Number.isNaN(lastOk)) {
        out.push({
          kind: 'push-failing',
          wiki: wiki.key,
          text: `${name} has not pushed yet: the last ${tries} failed.`,
        });
      } else if (now - lastOk > PUSH_FAILING_ATTENTION_MS) {
        out.push({
          kind: 'push-failing',
          wiki: wiki.key,
          text: `${name} has not pushed for ${durationText(now - lastOk)}: the last ${tries} failed.`,
        });
      }
    }
    if (sync.conflictCount > 0) {
      out.push({
        kind: 'conflicts',
        wiki: wiki.key,
        text: `${name} has ${plural(sync.conflictCount, 'conflict', 'conflicts')} to resolve.`,
      });
    }
  }
  return out;
}

export function createStatusCollector(deps: StatusCollectorDeps): StatusCollector {
  const now = deps.now ?? Date.now;
  const get = deps.get ?? socketGet;
  const readRss = deps.readRss ?? readProcRss;
  const readText = deps.readText ?? readTextOrUndefined;
  const memory = deps.memory ?? (() => containerMemory());
  const volume = deps.volume ?? dataVolume;
  const events = deps.events ?? NO_EVENTS;
  const timeoutMs = deps.timeoutMs ?? WIKI_STATUS_TIMEOUT_MS;
  const cacheMs = deps.cacheMs ?? STATUS_CACHE_MS;

  function diskSync(wiki: WikiRecord): SyncSummary | null {
    const state = parseJson(readText(syncStatePath(wikiDir(deps.dataDir, wiki))));
    if (state === undefined) return null;
    try {
      return deps.syncSummaryFromState(state);
    } catch {
      return null;
    }
  }

  function diskDrafts(wiki: WikiRecord): DraftSummary | null {
    const text = readText(draftsStatePath(wikiDir(deps.dataDir, wiki)));
    if (text === undefined) return { open: 0, running: 0 };
    const parsed = parseJson(text) as { drafts?: unknown } | undefined;
    if (parsed === undefined || !Array.isArray(parsed.drafts)) return null;
    const open = (parsed.drafts as DraftRecord[]).filter(
      (draft) => typeof draft === 'object' && draft !== null && isOpen(draft),
    ).length;
    return { open, running: 0 };
  }

  async function ask(live: LiveWiki): Promise<WikiProcessStatus | undefined> {
    const secret = deps.processes.secretOf(live.key);
    if (secret === undefined) return undefined;
    try {
      const answer = await withTimeout(
        get(live.socket, WIKI_STATUS_PATH, { [INTERNAL_REQUEST_HEADER]: secret }),
        timeoutMs,
      );
      if (answer.status !== 200) return undefined;
      const parsed = WikiProcessStatusSchema.safeParse(parseJson(answer.body));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  function processRss(live: LiveWiki): number | undefined {
    if (live.pid === undefined) return undefined;
    try {
      return readRss(live.pid);
    } catch {
      return undefined;
    }
  }

  const draftBusySeen = new Map<string, { pid: number | undefined; count: number }>();

  function noteDraftBusyAnswers(wiki: WikiRecord, live: LiveWiki, total: number): void {
    const before = draftBusySeen.get(wiki.key);
    const seen = before !== undefined && before.pid === live.pid ? before.count : 0;
    draftBusySeen.set(wiki.key, { pid: live.pid, count: Math.max(seen, total) });
    const added = total - seen;
    if (added <= 0) return;
    deps.events?.record?.(
      'busy',
      added === 1
        ? `Answered "server busy" to a draft of ${wikiName(wiki)} that could not start (${total} since the wiki started).`
        : `Answered "server busy" to ${added} drafts of ${wikiName(wiki)} that could not start (${total} since the wiki started).`,
      wiki.key,
      added,
    );
  }

  async function wikiStatus(wiki: WikiRecord, live: LiveWiki | undefined): Promise<WikiStatus> {
    const host = deps.hostOf(wiki);
    const base = {
      key: wiki.key,
      hostKey: host?.key ?? hostKeyOf(wiki),
      hostLabel: host?.names.label ?? wiki.host,
      owner: wiki.owner,
      name: wiki.name,
      address: wikiPrefix(wiki),
    };
    if (wiki.state === 'disconnected') {
      return {
        ...base,
        state: 'disconnected',
        ...(wiki.reason === undefined ? {} : { disconnectReason: wiki.reason }),
        rssBytes: null,
        lastUsedAt: iso(live?.lastUsedAt ?? deps.processes.lastUsedAt(wiki.key)),
        connected: live?.holds ?? 0,
        drafts: null,
        sync: null,
        source: 'none',
        answered: true,
      };
    }
    if (live === undefined) {
      return {
        ...base,
        state: 'asleep',
        rssBytes: null,
        lastUsedAt: iso(deps.processes.lastUsedAt(wiki.key)),
        connected: 0,
        drafts: diskDrafts(wiki),
        sync: diskSync(wiki),
        source: 'disk',
        answered: true,
      };
    }
    const asked = live.state === 'running' ? await ask(live) : undefined;
    const ownRss = processRss(live) ?? asked?.rssBytes ?? undefined;
    const draftRss = asked?.drafts.rssBytes ?? 0;
    const common = {
      ...base,
      state: live.state,
      rssBytes: ownRss === undefined ? null : ownRss + draftRss,
      lastUsedAt: iso(live.lastUsedAt),
      connected: live.holds,
    };
    if (asked !== undefined) {
      noteDraftBusyAnswers(wiki, live, asked.draftBusyAnswers);
      return {
        ...common,
        drafts: { open: asked.drafts.open, running: asked.drafts.running },
        sync: asked.sync,
        source: 'live',
        answered: true,
      };
    }
    return {
      ...common,
      drafts: diskDrafts(wiki),
      sync: diskSync(wiki),
      source: 'disk',
      answered: live.state !== 'running',
    };
  }

  function memoryStatus(): ServerStatus['memory'] {
    let use: MemoryUse | undefined;
    try {
      use = memory();
    } catch {
      use = undefined;
    }
    return use === undefined
      ? null
      : { usedBytes: use.usedBytes, limitBytes: use.limitBytes, tightShare: MEMORY_ROOM_SHARE };
  }

  async function build(): Promise<StatusReport> {
    const live = new Map(deps.processes.snapshot().map((entry) => [entry.key, entry]));
    const wikis = await Promise.all(
      deps.table.list().map((wiki) => wikiStatus(wiki, live.get(wiki.key))),
    );
    const at = now();
    const server: ServerStatus = {
      version: deps.version,
      startedAt: new Date(deps.startedAt).toISOString(),
      memory: memoryStatus(),
      heapLimitMb: deps.heapLimitMb ?? null,
      volume: volume(deps.dataDir) ?? null,
      mcpSessions: deps.mcpSessions?.() ?? null,
      busy: events.busy(),
    };
    return {
      generatedAt: new Date(at).toISOString(),
      server,
      wikis,
      events: events.list(),
      attention: attentionFor(wikis, server.memory, at),
    };
  }

  let cached: { at: number; report: StatusReport } | undefined;
  let inFlight: Promise<StatusReport> | undefined;

  return {
    collect() {
      if (cached !== undefined && now() - cached.at < cacheMs) {
        return Promise.resolve(cached.report);
      }
      inFlight ??= build()
        .then((report) => {
          cached = { at: now(), report };
          return report;
        })
        .finally(() => {
          inFlight = undefined;
        });
      return inFlight;
    },
  };
}
