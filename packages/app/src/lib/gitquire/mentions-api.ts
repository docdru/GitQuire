import { type ApiDeps, gitquireRequest } from './branch-api';

interface MentionAuthor {
  id: string;
  login?: string;
  name?: string;
}

export interface InboxMention {
  id: string;
  kind?: 'comment' | 'task';
  path: string;
  docName: string;
  threadId: string;
  commentId: string;
  author: MentionAuthor;
  at: string;
  body: string;
  quote: string;
  resolved: boolean;
  read: boolean;
  draft?: { slug: string; title: string; again?: boolean };
  review?: ReviewNotice;
}

export interface ReviewNotice {
  slug: string;
  title: string;
  thread?: string;
  event: 'thread' | 'reply' | 'verdict';
  verdict?: 'approved' | 'changes' | 'comment';
  mentioned: string[];
  agent?: boolean;
}

export type AccountAddressProblem = 'none' | 'refused' | 'unreachable' | 'domain' | 'not-read';

export interface MentionEmail {
  available: boolean;
  address: string | null;
  pending?: string | null;
  use?: 'account' | 'other' | null;
  account?: { address: string | null; why: AccountAddressProblem | null };
  other?: string | null;
  stopped?: 'account-gone' | null;
}

export interface MentionInboxData {
  enabled: boolean;
  login: string | null;
  unread: number;
  mentions: InboxMention[];
  email?: MentionEmail;
}

export type ReadTarget = { ids: string[] } | { all: true };

const EMAIL_URL = '/api/gitquire/mentions/email';

export function fetchMentions(deps: ApiDeps = {}): Promise<MentionInboxData> {
  return gitquireRequest('/api/gitquire/mentions', {}, deps);
}

export function markMentionsRead(
  target: ReadTarget,
  deps: ApiDeps = {},
): Promise<{ unread: number }> {
  return gitquireRequest('/api/gitquire/mentions/read', { method: 'POST', body: target }, deps);
}

export function fetchMentionEmail(deps: ApiDeps = {}): Promise<MentionEmail> {
  return gitquireRequest(EMAIL_URL, {}, deps);
}

export function chooseMentionEmail(
  use: 'account' | 'other' | null,
  deps: ApiDeps = {},
): Promise<MentionEmail> {
  return gitquireRequest(EMAIL_URL, { method: 'PUT', body: { use } }, deps);
}

export function setMentionEmail(address: string | null, deps: ApiDeps = {}): Promise<MentionEmail> {
  return gitquireRequest(EMAIL_URL, { method: 'PUT', body: { address } }, deps);
}

export function cancelMentionEmail(deps: ApiDeps = {}): Promise<MentionEmail> {
  return gitquireRequest(EMAIL_URL, { method: 'PUT', body: { cancel: true } }, deps);
}

export function confirmMentionEmail(code: string, deps: ApiDeps = {}): Promise<MentionEmail> {
  return gitquireRequest(`${EMAIL_URL}/confirm`, { method: 'POST', body: { code } }, deps);
}

export function withMentionsRead(inbox: MentionInboxData, target: ReadTarget): MentionInboxData {
  const ids = 'all' in target ? undefined : new Set(target.ids);
  const mentions = inbox.mentions.map((mention) =>
    mention.read || (ids !== undefined && !ids.has(mention.id))
      ? mention
      : { ...mention, read: true },
  );
  if (ids === undefined) return { ...inbox, mentions, unread: 0 };
  const newlyRead = mentions.filter((mention, index) => mention !== inbox.mentions[index]).length;
  return { ...inbox, mentions, unread: Math.max(0, inbox.unread - newlyRead) };
}

export function pageTitle(docName: string): string {
  return docName.slice(docName.lastIndexOf('/') + 1);
}

export function unreadBadge(unread: number): string {
  return unread > 99 ? '99+' : String(unread);
}

const EMAIL_CHANGED_EVENT = 'gitquire:mention-email-changed';

export function notifyMentionEmailChanged(email: MentionEmail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<MentionEmail>(EMAIL_CHANGED_EVENT, { detail: email }));
}

export function listenMentionEmailChanged(onChange: (email: MentionEmail) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => onChange((event as CustomEvent<MentionEmail>).detail);
  window.addEventListener(EMAIL_CHANGED_EVENT, handler);
  return () => window.removeEventListener(EMAIL_CHANGED_EVENT, handler);
}
