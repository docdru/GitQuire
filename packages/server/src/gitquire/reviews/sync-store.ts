import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { VerdictKind } from './model.ts';

export interface CommentLink {
  thread: string;
  hostThread: string;
  hostId: number;
  origin: 'gitquire' | 'host';
  sent: string;
  hostUpdatedAt: string;
  missing?: number;
  missingSince?: number;
  gone?: boolean;
}

interface ThreadFailure {
  signature: string;
  attempts: number;
  nextAt: number;
  refused: boolean;
}

export interface ThreadSync {
  hostResolved?: boolean;
  resolvedSent?: boolean;
  placement?: 'line' | 'file' | 'near';
  quoted?: boolean;
  hostLines?: [number, number];
  suggestionText?: string;
  decisionSent?: 'accepted' | 'rejected';
  failure?: ThreadFailure;
}

export interface HostVerdictRecord {
  login: string;
  name?: string;
  verdict: VerdictKind;
  note: string;
  at: string;
  atSha?: string;
}

export interface DraftSync {
  links: Record<string, CommentLink>;
  threads: Record<string, ThreadSync>;
  verdictsSent: string[];
  hostVerdicts: HostVerdictRecord[];
  remappedHead?: string;
}

interface SyncFile {
  version: 1;
  drafts: Record<string, DraftSync>;
  botLogin?: string;
}

export interface ReviewSyncStore {
  draft: (slug: string) => DraftSync;
  update: (slug: string, change: (sync: DraftSync) => void) => void;
  botLogin: () => string | undefined;
  setBotLogin: (login: string) => void;
}

export function reviewSyncStatePath(projectDir: string): string {
  return join(projectDir, '.gitquire', 'local', 'gitquire', 'review-sync.json');
}

function emptyDraft(): DraftSync {
  return { links: {}, threads: {}, verdictsSent: [], hostVerdicts: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function draftFrom(value: unknown): DraftSync {
  if (!isRecord(value)) return emptyDraft();
  return {
    links: isRecord(value.links) ? (value.links as Record<string, CommentLink>) : {},
    threads: isRecord(value.threads) ? (value.threads as Record<string, ThreadSync>) : {},
    verdictsSent: Array.isArray(value.verdictsSent)
      ? value.verdictsSent.filter((key): key is string => typeof key === 'string')
      : [],
    hostVerdicts: Array.isArray(value.hostVerdicts)
      ? (value.hostVerdicts as HostVerdictRecord[])
      : [],
    ...(typeof value.remappedHead === 'string' ? { remappedHead: value.remappedHead } : {}),
  };
}

function load(file: string): SyncFile {
  if (!existsSync(file)) return { version: 1, drafts: {} };
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!isRecord(parsed)) return { version: 1, drafts: {} };
    const drafts: Record<string, DraftSync> = {};
    if (isRecord(parsed.drafts)) {
      for (const [slug, value] of Object.entries(parsed.drafts)) drafts[slug] = draftFrom(value);
    }
    return {
      version: 1,
      drafts,
      ...(typeof parsed.botLogin === 'string' ? { botLogin: parsed.botLogin } : {}),
    };
  } catch {
    return { version: 1, drafts: {} };
  }
}

export function createReviewSyncStore(file: string): ReviewSyncStore {
  const state = load(file);

  function save(): void {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, file);
  }

  return {
    draft: (slug) => structuredClone(state.drafts[slug] ?? emptyDraft()),
    update: (slug, change) => {
      const sync = state.drafts[slug] ?? emptyDraft();
      change(sync);
      state.drafts[slug] = sync;
      save();
    },
    botLogin: () => state.botLogin,
    setBotLogin: (login) => {
      if (state.botLogin === login) return;
      state.botLogin = login;
      save();
    },
  };
}
