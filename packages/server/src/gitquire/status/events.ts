import { REASON_TEXT } from '../front-door/pages.ts';
import { type WikiRecord, type WikiTable, wikiName } from '../front-door/wiki-table.ts';
import {
  type BusyCounts,
  redactSecrets,
  STATUS_EVENT_LIMIT,
  type StatusEvent,
  type StatusEventKind,
} from './report.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const MAX_TEXT_LENGTH = 300;

export interface StatusEvents {
  record: (kind: StatusEventKind, text: string, wiki?: string, count?: number) => void;
  list: () => StatusEvent[];
  busy: () => BusyCounts;
}

export type StatusEventSink = Pick<StatusEvents, 'record'>;

export interface StatusEventsOptions {
  now?: () => number;
  limit?: number;
}

function utcMidnight(at: number): number {
  const day = new Date(at);
  day.setUTCHours(0, 0, 0, 0);
  return day.getTime();
}

function cleanText(text: string): string {
  const flat = redactSecrets(text).replace(/\s+/g, ' ').trim();
  const short =
    flat.length > MAX_TEXT_LENGTH ? `${flat.slice(0, MAX_TEXT_LENGTH - 1).trimEnd()}…` : flat;
  return short === '' ? '(no details)' : short;
}

export function createStatusEvents({
  now = Date.now,
  limit = STATUS_EVENT_LIMIT,
}: StatusEventsOptions = {}): StatusEvents {
  const ring: StatusEvent[] = [];
  const busyMinutes = new Map<number, number>();
  let lastBusyAt: number | undefined;
  const recentBusy = new Map<string, number>();

  function repeatedBusy(text: string, at: number): boolean {
    for (const [seen, when] of recentBusy) if (at - when >= MINUTE_MS) recentBusy.delete(seen);
    if (recentBusy.has(text)) return true;
    recentBusy.set(text, at);
    return false;
  }

  function forgetOldBusy(at: number): void {
    const oldest = Math.floor((at - DAY_MS * 7) / MINUTE_MS);
    for (const minute of busyMinutes.keys()) {
      if (minute >= oldest) break;
      busyMinutes.delete(minute);
    }
  }

  function countBusy(at: number, count: number): void {
    const minute = Math.floor(at / MINUTE_MS);
    busyMinutes.set(minute, (busyMinutes.get(minute) ?? 0) + Math.max(1, Math.floor(count)));
    lastBusyAt = lastBusyAt === undefined ? at : Math.max(lastBusyAt, at);
    forgetOldBusy(at);
  }

  return {
    record(kind, text, wiki, count = 1) {
      const at = now();
      if (kind === 'busy') countBusy(at, count);
      if (kind === 'busy' && repeatedBusy(`${wiki ?? ''} ${text}`, at)) return;
      ring.push({
        at: new Date(at).toISOString(),
        kind,
        ...(wiki === undefined || wiki === '' ? {} : { wiki }),
        text: cleanText(text),
      });
      while (ring.length > Math.max(1, limit)) ring.shift();
    },
    list: () => [...ring].reverse(),
    busy() {
      const at = now();
      const midnight = utcMidnight(at);
      const weekAgo = at - DAY_MS * 7;
      let today = 0;
      let last7Days = 0;
      for (const [minute, count] of busyMinutes) {
        const start = minute * MINUTE_MS;
        if (start + MINUTE_MS > weekAgo && start <= at) last7Days += count;
        if (start >= midnight && start <= at) today += count;
      }
      return {
        today,
        last7Days,
        lastAt: lastBusyAt === undefined ? null : new Date(lastBusyAt).toISOString(),
      };
    },
  };
}

export function wikiLabel(wiki: Pick<WikiRecord, 'owner' | 'name' | 'host' | 'hostKey'>): string {
  return wikiName(wiki);
}

export function memoryPercent(use: { usedBytes: number; limitBytes: number }): number {
  return use.limitBytes > 0 ? Math.round((use.usedBytes / use.limitBytes) * 100) : 0;
}

export function withDisconnectEvents<T extends Pick<WikiTable, 'byKey' | 'disconnect'>>(
  table: T,
  events: StatusEventSink | undefined,
): T {
  if (events === undefined) return table;
  const disconnect: WikiTable['disconnect'] = (key, reason) => {
    const before = table.byKey(key)?.state;
    const after = table.disconnect(key, reason);
    if (after !== undefined && before === 'on') {
      const why = REASON_TEXT[reason] ?? reason;
      events.record('disconnected', `Disconnected ${wikiLabel(after)}: ${why}`, key);
    }
    return after;
  };
  return { ...table, disconnect };
}
