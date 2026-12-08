import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isThread, type ReviewThread } from './model.ts';

type ViewedMarks = Record<string, Record<string, Record<string, string>>>;

interface StoreFile {
  version: 1;
  threads: ReviewThread[];
  viewed: ViewedMarks;
  heads: Record<string, string>;
}

export interface ReviewStore {
  threadsOf: (slug: string) => ReviewThread[];
  thread: (slug: string, id: string) => ReviewThread | undefined;
  hasThreadId: (id: string) => boolean;
  hasCommentId: (id: string) => boolean;
  putThread: (thread: ReviewThread) => void;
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
  return { version: 1, threads: [], viewed: {}, heads: {} };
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
      threads: Array.isArray(parsed.threads) ? parsed.threads.filter(isThread) : [],
      viewed: viewedMarks(parsed.viewed),
      heads: stringMap(parsed.heads),
    };
  } catch {
    return emptyFile();
  }
}

function copyThread(thread: ReviewThread): ReviewThread {
  return structuredClone(thread);
}

export function createReviewStore(file: string): ReviewStore {
  const state = load(file);

  function save(): void {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, file);
  }

  function indexOf(slug: string, id: string): number {
    return state.threads.findIndex((thread) => thread.draft === slug && thread.id === id);
  }

  return {
    threadsOf: (slug) => state.threads.filter((thread) => thread.draft === slug).map(copyThread),
    thread: (slug, id) => {
      const index = indexOf(slug, id);
      return index === -1 ? undefined : copyThread(state.threads[index] as ReviewThread);
    },
    hasThreadId: (id) => state.threads.some((thread) => thread.id === id),
    hasCommentId: (id) =>
      state.threads.some((thread) => thread.comments.some((comment) => comment.id === id)),
    putThread: (thread) => {
      const index = indexOf(thread.draft, thread.id);
      if (index === -1) state.threads.push(copyThread(thread));
      else state.threads[index] = copyThread(thread);
      save();
    },
    deleteThread: (slug, id) => {
      const index = indexOf(slug, id);
      if (index === -1) return;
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
