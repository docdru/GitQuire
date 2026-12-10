import { randomBytes } from 'node:crypto';

export type ReviewSide = 'new' | 'old';

export interface ReviewAnchor {
  quote: string;
  prefix: string;
  suffix: string;
  side: ReviewSide;
  lines?: [number, number];
  atSha: string;
}

export type CommentOrigin = 'gitquire' | 'host';

export interface StoredReviewComment {
  id: string;
  login: string;
  name?: string;
  at: string;
  body: string;
  editedAt?: string;
  host?: { id: number; url: string };
  origin: CommentOrigin;
  agent?: boolean;
}

export interface ReviewComment extends StoredReviewComment {
  mine: boolean;
}

export interface ReviewSuggestion {
  replace: string;
  status: 'open' | 'accepted' | 'rejected';
  decidedBy?: string;
  decidedAt?: string;
}

export interface StoredReviewThread {
  id: string;
  draft: string;
  path: string;
  anchor: ReviewAnchor;
  suggestion?: ReviewSuggestion;
  comments: StoredReviewComment[];
  resolved?: { by: string; at: string };
  host?: { threadId: string; pull: number; synced: 'yes' | 'pending' | 'failed' };
  outdated?: boolean;
}

export interface ReviewThread extends Omit<StoredReviewThread, 'comments'> {
  comments: ReviewComment[];
}

export type VerdictKind = 'approved' | 'changes' | 'comment';

export interface Verdict {
  login: string;
  name?: string;
  verdict: VerdictKind;
  note: string;
  at: string;
  atSha?: string;
  source: 'gitquire' | 'host';
  stale: boolean;
}

export interface ReviewState {
  slug: string;
  headSha: string;
  threads: ReviewThread[];
  verdicts: Verdict[];
  viewed: Record<string, string>;
  changedSinceViewed: string[];
}

export interface ReviewOverview {
  approvals: number;
  staleApprovals: number;
  changes: number;
  openThreads: number;
  requested: boolean;
}

export const MAX_REVIEW_BODY = 10_000;
export const MAX_QUOTE = 10_000;
export const MAX_CONTEXT = 1_000;
export const MAX_SUGGESTION = 10_000;

export const THREAD_ID_RE = /^r-[0-9a-f]{6}$/;
export const COMMENT_ID_RE = /^rc-[0-9a-f]{6}$/;

export function isVerdictKind(value: unknown): value is VerdictKind {
  return value === 'approved' || value === 'changes' || value === 'comment';
}

export function newId(prefix: 'r' | 'rc', taken: (id: string) => boolean): string {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const id = `${prefix}-${randomBytes(3).toString('hex')}`;
    if (!taken(id)) return id;
  }
  throw new Error('No free review id.');
}

export type AnchorInput = Omit<ReviewAnchor, 'atSha'>;

export type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

function boundedText(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length <= max ? value : undefined;
}

export function checkBody(value: unknown): Checked<string> {
  if (typeof value !== 'string' || value.trim() === '') {
    return { ok: false, message: 'Write a comment.' };
  }
  if (value.length > MAX_REVIEW_BODY) {
    return { ok: false, message: `A comment can have up to ${MAX_REVIEW_BODY} characters.` };
  }
  return { ok: true, value: value.trim() };
}

function checkLines(value: unknown): Checked<[number, number] | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  if (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((n) => Number.isInteger(n) && (n as number) >= 1) &&
    (value[0] as number) <= (value[1] as number)
  ) {
    return { ok: true, value: [value[0] as number, value[1] as number] };
  }
  return { ok: false, message: 'Lines must be two line numbers, first to last.' };
}

export function checkAnchor(value: unknown): Checked<AnchorInput> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, message: 'Say which passage the comment is about.' };
  }
  const raw = value as Record<string, unknown>;
  const quote = boundedText(raw.quote, MAX_QUOTE);
  const prefix = boundedText(raw.prefix ?? '', MAX_CONTEXT);
  const suffix = boundedText(raw.suffix ?? '', MAX_CONTEXT);
  if (quote === undefined || prefix === undefined || suffix === undefined) {
    return { ok: false, message: 'The quoted passage is missing or too long.' };
  }
  const side = raw.side ?? 'new';
  if (side !== 'new' && side !== 'old') {
    return { ok: false, message: 'The side must be "new" or "old".' };
  }
  const lines = checkLines(raw.lines);
  if (!lines.ok) return lines;
  return {
    ok: true,
    value: {
      quote,
      prefix,
      suffix,
      side,
      ...(lines.value === undefined ? {} : { lines: lines.value }),
    },
  };
}

export function checkSuggestion(value: unknown): Checked<{ replace: string } | undefined> {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, message: 'A suggestion needs the new wording.' };
  }
  const replace = (value as Record<string, unknown>).replace;
  if (typeof replace !== 'string' || replace.trim() === '') {
    return { ok: false, message: 'Write the new wording.' };
  }
  if (replace.length > MAX_SUGGESTION) {
    return {
      ok: false,
      message: `A suggestion can have up to ${MAX_SUGGESTION} characters.`,
    };
  }
  return { ok: true, value: { replace } };
}

export type SuggestionDecision = 'accept' | 'reject';

export function isSuggestionDecision(value: unknown): value is SuggestionDecision {
  return value === 'accept' || value === 'reject';
}

function isStoredComment(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const raw = value as Record<string, unknown>;
  return (
    typeof raw.id === 'string' &&
    typeof raw.login === 'string' &&
    typeof raw.body === 'string' &&
    (raw.origin === undefined || raw.origin === 'gitquire' || raw.origin === 'host')
  );
}

function storedComment(raw: Record<string, unknown>): StoredReviewComment {
  const comment = { ...raw };
  delete comment.mine;
  delete comment.agent;
  return {
    ...(comment as unknown as StoredReviewComment),
    origin: raw.origin === 'host' ? 'host' : 'gitquire',
    ...(raw.agent === true ? { agent: true } : {}),
  };
}

export function storedThread(value: unknown): StoredReviewThread | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  if (
    !(
      typeof raw.id === 'string' &&
      THREAD_ID_RE.test(raw.id) &&
      typeof raw.draft === 'string' &&
      typeof raw.path === 'string' &&
      typeof raw.anchor === 'object' &&
      raw.anchor !== null &&
      Array.isArray(raw.comments) &&
      raw.comments.every(isStoredComment)
    )
  ) {
    return undefined;
  }
  return {
    ...(raw as unknown as StoredReviewThread),
    comments: (raw.comments as Record<string, unknown>[]).map(storedComment),
  };
}
