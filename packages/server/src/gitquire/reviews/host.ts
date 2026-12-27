import { type DraftRecord, proposalNumber } from '../drafts/model.ts';
import { MAX_SUGGESTION, type ReviewSide, type VerdictKind } from './model.ts';

export interface HostComment {
  id: number;
  url: string;
  login: string;
  bot: boolean;
  body: string;
  createdAt: string;
  updatedAt: string;
}

export interface HostThread {
  threadId: string;
  path: string;
  side: ReviewSide;
  file: boolean;
  lines?: [number, number];
  originalLines?: [number, number];
  originalSha?: string;
  outdated?: boolean;
  resolvedBy?: string | null;
  complete: boolean;
  comments: HostComment[];
}

export interface HostVerdict {
  id: number;
  login: string;
  verdict: 'approved' | 'changes';
  body: string;
  at: string;
  commitId?: string;
}

export interface HostPlacement {
  path: string;
  side: ReviewSide;
  lines?: [number, number];
  commitId: string;
}

export interface HostThreadRef {
  threadId: string;
  path: string;
  rootCommentId?: number;
}

export interface PostedComment {
  id: number;
  url: string;
  updatedAt: string;
  login?: string;
}

export interface HostReviewApi {
  readonly kind: 'github' | 'forgejo';
  readonly ranges: boolean;
  readonly fileComments: boolean;
  readonly hostTracksThreads: boolean;
  readonly suggestionBlocks: boolean;
  diff: (pull: number) => Promise<string | undefined>;
  postThread: (
    pull: number,
    placement: HostPlacement,
    body: string,
  ) => Promise<{ threadId: string; comment: PostedComment }>;
  reply: (pull: number, thread: HostThreadRef, body: string) => Promise<PostedComment>;
  edit: (
    pull: number,
    thread: HostThreadRef,
    commentId: number,
    body: string,
  ) => Promise<PostedComment>;
  remove: (pull: number, thread: HostThreadRef, commentId: number) => Promise<void>;
  resolve?: (pull: number, thread: HostThreadRef, resolved: boolean) => Promise<void>;
  postVerdict: (pull: number, body: string, commitId: string | undefined) => Promise<void>;
  threads: (pull: number) => Promise<HostThread[]>;
  verdicts: (pull: number) => Promise<HostVerdict[]>;
  markedReviews: (pull: number) => Promise<MarkedReview[]>;
}

export interface MarkedReview {
  login: string;
  bot: boolean;
  body: string;
}

const MARKER_RE = /<!--\s*gq:([A-Za-z0-9%:._-]+)\s*-->/g;
const TRAILING_MARKERS_RE = /(?:<!--\s*gq:[A-Za-z0-9%:._-]+\s*-->\s*)+$/;
const MARKER_IN_TEXT_RE = /<!--(\s*)gq:/gi;

export function markersIn(body: string): string[] {
  const tail = TRAILING_MARKERS_RE.exec(body)?.[0] ?? '';
  return [...tail.matchAll(MARKER_RE)].map((match) => match[1] as string);
}

export function hasMarker(body: string): boolean {
  return markersIn(body).length > 0;
}

export function verdictMarker(key: string): string {
  const encoded = encodeURIComponent(key).replace(
    /[!'()*~-]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `v:${encoded}`;
}

export function verdictKeyOf(marker: string): string | undefined {
  if (!marker.startsWith('v:')) return undefined;
  try {
    return decodeURIComponent(marker.slice(2));
  } catch {
    return undefined;
  }
}

export function hostBody(
  login: string,
  text: string,
  markers: readonly string[],
  agent = false,
): string {
  const hidden = markers.map((marker) => `<!-- gq:${marker} -->`).join('');
  const who = agent ? `**@${login}**'s assistant (via GitQuire):` : `**@${login}** (via GitQuire):`;
  const safe = text.replace(MARKER_IN_TEXT_RE, '&lt;!--$1gq:');
  return `${who}\n\n${safe}\n\n${hidden}`;
}

const MAX_QUOTED = 600;

export function quoteBlock(quote: string, max = MAX_QUOTED): string {
  const clipped = quote.length > max ? `${quote.slice(0, max)}…` : quote;
  return clipped
    .split('\n')
    .map((line) => (line.trim() === '' ? '>' : `> ${line}`))
    .join('\n');
}

export type ReviewSubject = 'draft' | 'pull request';

export function reviewSubject(draft: Pick<DraftRecord, 'slug' | 'adopted'>): ReviewSubject {
  return draft.adopted === true || proposalNumber(draft.slug) !== undefined
    ? 'pull request'
    : 'draft';
}

export function verdictText(verdict: VerdictKind, note: string, subject: ReviewSubject): string {
  const line =
    verdict === 'approved'
      ? `Approved this ${subject}.`
      : verdict === 'changes'
        ? 'Asked for changes.'
        : `Commented on this ${subject}.`;
  return note.trim() === '' ? line : `${line}\n\n${note.trim()}`;
}

export function linesWithReplacement(
  text: string,
  lines: [number, number],
  span: { start: number; end: number } | undefined,
  replace: string,
): string | undefined {
  if (span === undefined) return undefined;
  const all = text.split('\n');
  const [from, to] = lines;
  if (from < 1 || to < from || to > all.length) return undefined;
  let start = 0;
  for (let index = 0; index < from - 1; index++) start += (all[index] as string).length + 1;
  let end = start;
  for (let index = from - 1; index < to; index++) end += (all[index] as string).length + 1;
  end -= 1;
  if (span.start < start || span.end > end) return undefined;
  return `${text.slice(start, span.start)}${replace}${text.slice(span.end, end)}`;
}

function fenceFor(content: string): string {
  const longest = Math.max(0, ...[...content.matchAll(/`+/g)].map((match) => match[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
}

export function suggestionBlock(replacement: string): string {
  const fence = fenceFor(replacement);
  return replacement === ''
    ? `${fence}suggestion\n${fence}`
    : `${fence}suggestion\n${replacement}\n${fence}`;
}

export function plainSuggestion(quote: string | undefined, replace: string): string {
  const instead = quoteBlock(replace, MAX_SUGGESTION);
  if (quote === undefined) {
    return replace === ''
      ? 'Suggests removing the quoted passage.'
      : `Suggests replacing the quoted passage with:\n\n${instead}`;
  }
  const passage = quoteBlock(quote);
  return replace === ''
    ? `Suggests removing:\n\n${passage}`
    : `Suggests replacing:\n\n${passage}\n\nwith:\n\n${instead}`;
}

const SUGGESTION_OPEN_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*suggestion[ \t]*$/;

export function suggestionIn(body: string): string | undefined {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const open = lines.findIndex((line) => SUGGESTION_OPEN_RE.test(line));
  if (open === -1) return undefined;
  const fence = SUGGESTION_OPEN_RE.exec(lines[open] as string)?.[1] as string;
  const close = new RegExp(`^ {0,3}\\${fence[0]}{${fence.length},}[ \t]*$`);
  for (let index = open + 1; index < lines.length; index++) {
    if (close.test(lines[index] as string)) return lines.slice(open + 1, index).join('\n');
  }
  return undefined;
}

export interface DiffLines {
  new: Set<number>;
  old: Set<number>;
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

const QUOTED_PIECE_RE = /\\([0-7]{3}|.)|[^\\]+/g;
const QUOTED_CONTROL: Readonly<Record<string, string>> = {
  a: '\x07',
  b: '\b',
  t: '\t',
  n: '\n',
  v: '\v',
  f: '\f',
  r: '\r',
};

function unquoteGitPath(value: string): string {
  if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) return value;
  const pieces = [...value.slice(1, -1).matchAll(QUOTED_PIECE_RE)].map(([piece, escaped]) => {
    if (escaped === undefined) return Buffer.from(piece);
    if (escaped.length === 3) return Buffer.from([Number.parseInt(escaped, 8)]);
    return Buffer.from(QUOTED_CONTROL[escaped] ?? escaped);
  });
  return Buffer.concat(pieces).toString('utf8');
}

function diffPath(raw: string): string | undefined {
  const value = raw.trim();
  if (value === '/dev/null') return undefined;
  return unquoteGitPath(value).replace(/^[ab]\//, '');
}

export function diffLinesByPath(diff: string): Map<string, DiffLines> {
  const files = new Map<string, DiffLines>();
  let oldPath: string | undefined;
  let current: DiffLines | undefined;
  let oldLine = 0;
  let newLine = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = undefined;
      oldPath = undefined;
      continue;
    }
    if (current === undefined && line.startsWith('--- ')) {
      oldPath = diffPath(line.slice(4));
      continue;
    }
    if (current === undefined && line.startsWith('+++ ')) {
      const path = diffPath(line.slice(4)) ?? oldPath;
      if (path === undefined) continue;
      current = { new: new Set(), old: new Set() };
      files.set(path, current);
      continue;
    }
    if (current === undefined) continue;
    const hunk = HUNK_RE.exec(line);
    if (hunk !== null) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      continue;
    }
    if (line.startsWith('+')) current.new.add(newLine++);
    else if (line.startsWith('-')) current.old.add(oldLine++);
    else if (line.startsWith(' ')) {
      current.new.add(newLine++);
      current.old.add(oldLine++);
    }
  }
  return files;
}
