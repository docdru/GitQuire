import { isSharedFolderFile } from '@gitquire/core';
import { isBuiltinSkipDirName } from '../../content-filter.ts';
import { parseNameStatusZ } from '../../git-paths.ts';

export const DRAFT_BRANCH_PREFIX = 'draft/';
export const EDITS_HEADER = 'x-gitquire-edits';
export const EDITS_DRAFT_HEADER = 'x-gitquire-edits-draft';
const MAX_DRAFT_TITLE = 120;
const MAX_SLUG = 48;

type DraftStatus = 'draft' | 'review' | 'published' | 'discarded';

export interface DraftPerson {
  id: number;
  login: string;
  name?: string;
}

interface DraftReview {
  login: string;
  name?: string;
  verdict: 'approved' | 'changes' | 'comment';
  note: string;
  at: string;
  atSha?: string;
}

interface ReviewRequest {
  id: string;
  by: DraftPerson;
  logins: string[];
  note: string;
  at: string;
  again?: boolean;
}

export interface DraftRecord {
  slug: string;
  branch: string;
  title: string;
  titleFrom?: 'changes' | 'person';
  base: string;
  baseSha: string;
  author: DraftPerson;
  createdAt: string;
  updatedAt: string;
  status: DraftStatus;
  pull?: number;
  reviews: DraftReview[];
  requests: ReviewRequest[];
  agentFor?: number;
  adopted?: boolean;
  closedAt?: string;
  closedBy?: DraftPerson;
  folderLeft?: boolean;
}

export function isOpen(draft: DraftRecord): boolean {
  return draft.status === 'draft' || draft.status === 'review';
}

export function slugify(title: string): string {
  const ascii = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const clipped = ascii.slice(0, MAX_SLUG).replace(/-+$/g, '');
  return clipped === '' ? 'draft' : clipped;
}

export function uniqueSlug(title: string, taken: (slug: string) => boolean): string {
  const base = slugify(title);
  if (!taken(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base}-${n}`;
    if (!taken(candidate)) return candidate;
  }
  throw new Error('No free draft name.');
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PROPOSAL_SLUG_RE = /^pr-([1-9][0-9]{0,8})$/;

export function proposalSlug(number: number): string {
  return `pr-${number}`;
}

export function proposalNumber(slug: string): number | undefined {
  const match = PROPOSAL_SLUG_RE.exec(slug);
  return match === null ? undefined : Number(match[1]);
}

export function isSlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG_RE.test(value);
}

export function cleanTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const title = value.replace(/\s+/g, ' ').trim();
  if (title === '' || title.length > MAX_DRAFT_TITLE) return undefined;
  return title;
}

const LIVE_ONLY_PREFIXES = [
  '/auth/',
  '/.well-known/',
  '/api/gitquire/drafts',
  '/api/gitquire/view',
  '/api/gitquire/chat',
];
const LIVE_ONLY_PATHS = new Set([
  '/healthz',
  '/readyz',
  '/mcp',
  '/api/gitquire/mentions',
  '/api/gitquire/mentions/read',
  '/api/gitquire/mentions/email',
  '/api/gitquire/mentions/email/confirm',
  '/api/gitquire/me/settings',
  '/api/gitquire/favorites',
  '/api/gitquire/repository',
  '/api/gitquire/branches',
  '/api/gitquire/pulls',
]);

export function servedByLive(path: string): boolean {
  if (LIVE_ONLY_PATHS.has(path)) return true;
  if (path.startsWith('/mcp/')) return true;
  return LIVE_ONLY_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix));
}

export interface ChangedPage {
  path: string;
  change: 'added' | 'modified' | 'deleted';
}

export function parseNameStatus(output: string): ChangedPage[] {
  const pages: ChangedPage[] = [];
  for (const { status, from, to } of parseNameStatusZ(output)) {
    if (status.startsWith('R')) {
      pages.push({ path: from, change: 'deleted' });
      pages.push({ path: to, change: 'added' });
      continue;
    }
    const change = status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'modified';
    pages.push({ path: to, change });
  }
  return pages;
}

export function isPagePath(path: string): boolean {
  if (path === '' || path.includes('\\') || path.includes('\0')) return false;
  const segments = path.split('/');
  const at = segments.lastIndexOf('.gitquire');
  const inFolder = at === -1 ? '' : segments.slice(at + 1).join('/');
  const isFolderFile = isSharedFolderFile(inFolder);
  const visible = isFolderFile ? segments.slice(0, at) : segments;
  if (isFolderFile && visible.some(isBuiltinSkipDirName)) return false;
  return !visible.some((segment) => segment === '' || segment.startsWith('.'));
}

export type EditTarget = 'live' | 'draft';

export function isEditTarget(value: unknown): value is EditTarget {
  return value === 'live' || value === 'draft';
}
