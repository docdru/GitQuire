import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { reviewSyncStatePath } from './sync-store.ts';

export interface PendingSummary {
  slug: string;
  pull: number;
  body: string;
  since: number;
  attempts: number;
  nextAt: number;
}

export interface PendingSummaryStore {
  all: () => PendingSummary[];
  put: (entry: PendingSummary) => void;
  remove: (pull: number) => void;
}

export function publishSummariesPath(projectDir: string): string {
  return join(dirname(reviewSyncStatePath(projectDir)), 'publish-summaries.json');
}

function isPending(value: unknown): value is PendingSummary {
  if (typeof value !== 'object' || value === null) return false;
  const raw = value as Record<string, unknown>;
  return (
    typeof raw.slug === 'string' &&
    typeof raw.pull === 'number' &&
    Number.isInteger(raw.pull) &&
    typeof raw.body === 'string' &&
    typeof raw.since === 'number' &&
    typeof raw.attempts === 'number' &&
    typeof raw.nextAt === 'number'
  );
}

function load(file: string): PendingSummary[] {
  if (!existsSync(file)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const entries = (parsed as { pending?: unknown } | null)?.pending;
    return Array.isArray(entries) ? entries.filter(isPending) : [];
  } catch {
    return [];
  }
}

export function memorySummaryStore(): PendingSummaryStore {
  let entries: PendingSummary[] = [];
  return {
    all: () => entries.map((entry) => ({ ...entry })),
    put: (entry) => {
      entries = [...entries.filter((known) => known.pull !== entry.pull), { ...entry }];
    },
    remove: (pull) => {
      entries = entries.filter((known) => known.pull !== pull);
    },
  };
}

export function createSummaryStore(file: string): PendingSummaryStore {
  const memory = memorySummaryStore();
  for (const entry of load(file)) memory.put(entry);

  function save(): void {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, pending: memory.all() }, null, 2)}\n`);
    renameSync(tmp, file);
  }

  return {
    all: memory.all,
    put: (entry) => {
      memory.put(entry);
      save();
    },
    remove: (pull) => {
      if (!memory.all().some((entry) => entry.pull === pull)) return;
      memory.remove(pull);
      save();
    },
  };
}
