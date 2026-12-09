import type { ReviewSide } from './model.ts';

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

export function quoteBlock(quote: string): string {
  const clipped = quote.length > MAX_QUOTED ? `${quote.slice(0, MAX_QUOTED)}…` : quote;
  return clipped
    .split('\n')
    .map((line) => (line.trim() === '' ? '>' : `> ${line}`))
    .join('\n');
}

export interface DiffLines {
  new: Set<number>;
  old: Set<number>;
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function diffPath(raw: string): string | undefined {
  const value = raw.trim();
  if (value === '/dev/null') return undefined;
  const unquoted = value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
  return unquoted.replace(/^[ab]\//, '');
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
