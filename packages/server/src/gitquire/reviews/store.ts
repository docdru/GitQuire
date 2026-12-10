import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type StoredReviewThread, storedThread } from './model.ts';

type ViewedMarks = Record<string, Record<string, Record<string, string>>>;

interface StoreFile {
  version: 1;
  threads: StoredReviewThread[];
  viewed: ViewedMarks;
  heads: Record<string, string>;
  authors: Record<string, number>;
}

export const MAX_STORE_BYTES = 32 * 1024 * 1024;

export class ReviewStoreFullError extends Error {
  constructor() {
    super('The review store is full.');
  }
}

export interface ReviewStore {
  threadsOf: (slug: string) => StoredReviewThread[];
  allThreads: () => readonly StoredReviewThread[];
  thread: (slug: string, id: string) => StoredReviewThread | undefined;
  hasThreadId: (id: string) => boolean;
  hasCommentId: (id: string) => boolean;
  putThread: (thread: StoredReviewThread, author?: { commentId: string; personId: number }) => void;
  authorOf: (commentId: string) => number | undefined;
  deleteThread: (slug: string, id: string) => void;
  viewedBy: (slug: string, person: string) => Record<string, string>;
  setViewed: (slug: string, person: string, path: string, sha: string | undefined) => void;
  lastHead: (slug: string) => string | undefined;
  rememberHead: (slug: string, sha: string) => void;
}

export function reviewsStatePath(projectDir: string): string {
  return join(projectDir, '.gitquire', 'local', 'gitquire', 'reviews.json');
}

function emptyFile(): StoreFile {
  return { version: 1, threads: [], viewed: {}, heads: {}, authors: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringMap(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') out[key] = entry;
  }
  return out;
}

function numberMap(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  const out: Record<string, number> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'number' && Number.isInteger(entry)) out[key] = entry;
  }
  return out;
}

function viewedMarks(value: unknown): ViewedMarks {
  if (!isRecord(value)) return {};
  const out: ViewedMarks = {};
  for (const [slug, people] of Object.entries(value)) {
    if (!isRecord(people)) continue;
    const byPerson: Record<string, Record<string, string>> = {};
    for (const [person, marks] of Object.entries(people)) byPerson[person] = stringMap(marks);
    out[slug] = byPerson;
  }
  return out;
}

function load(file: string): StoreFile {
  if (!existsSync(file)) return emptyFile();
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!isRecord(parsed)) return emptyFile();
    return {
      version: 1,
      threads: Array.isArray(parsed.threads)
        ? parsed.threads.flatMap((raw) => storedThread(raw) ?? [])
        : [],
      viewed: viewedMarks(parsed.viewed),
      heads: stringMap(parsed.heads),
      authors: numberMap(parsed.authors),
    };
  } catch {
    return emptyFile();
  }
}

function copyThread(thread: StoredReviewThread): StoredReviewThread {
  return structuredClone(thread);
}

export function createReviewStore(file: string, maxBytes = MAX_STORE_BYTES): ReviewStore {
  const state = load(file);

  function write(text: string): void {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  }

  function serialized(): string {
    return `${JSON.stringify(state, null, 2)}\n`;
  }

  function save(): void {
    write(serialized());
  }

  function forgetAuthors(thread: StoredReviewThread | undefined, keep: ReadonlySet<string>): void {
    for (const comment of thread?.comments ?? []) {
      if (!keep.has(comment.id)) delete state.authors[comment.id];
    }
  }

  function indexOf(slug: string, id: string): number {
    return state.threads.findIndex((thread) => thread.draft === slug && thread.id === id);
  }

  return {
    allThreads: () => state.threads,
    threadsOf: (slug) => state.threads.filter((thread) => thread.draft === slug).map(copyThread),
    thread: (slug, id) => {
      const index = indexOf(slug, id);
      return index === -1 ? undefined : copyThread(state.threads[index] as StoredReviewThread);
    },
    hasThreadId: (id) => state.threads.some((thread) => thread.id === id),
    hasCommentId: (id) =>
      state.threads.some((thread) => thread.comments.some((comment) => comment.id === id)),
    putThread: (thread, author) => {
      const before = { threads: state.threads.slice(), authors: { ...state.authors } };
      const index = indexOf(thread.draft, thread.id);
      const stored = storedThread(copyThread(thread)) ?? copyThread(thread);
      if (index === -1) state.threads.push(stored);
      else {
        forgetAuthors(state.threads[index], new Set(thread.comments.map((comment) => comment.id)));
        state.threads[index] = stored;
      }
      if (author !== undefined) state.authors[author.commentId] = author.personId;
      const text = serialized();
      if (Buffer.byteLength(text) > maxBytes) {
        state.threads = before.threads;
        state.authors = before.authors;
        throw new ReviewStoreFullError();
      }
      write(text);
    },
    authorOf: (commentId) => state.authors[commentId],
    deleteThread: (slug, id) => {
      const index = indexOf(slug, id);
      if (index === -1) return;
      forgetAuthors(state.threads[index], new Set());
      state.threads.splice(index, 1);
      save();
    },
    viewedBy: (slug, person) => ({ ...state.viewed[slug]?.[person] }),
    setViewed: (slug, person, path, sha) => {
      const people = state.viewed[slug] ?? {};
      const marks = people[person] ?? {};
      if (sha === undefined) delete marks[path];
      else marks[path] = sha;
      people[person] = marks;
      state.viewed[slug] = people;
      save();
    },
    lastHead: (slug) => state.heads[slug],
    rememberHead: (slug, sha) => {
      if (state.heads[slug] === sha) return;
      state.heads[slug] = sha;
      save();
    },
  };
}
