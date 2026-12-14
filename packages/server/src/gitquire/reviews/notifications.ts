import { extractMentions } from '@gitquire/core/gitquire/comment-threads';
import type { DraftRecord } from '../drafts/model.ts';
import type { Mention, ReviewNotice } from '../mentions.ts';
import { docNameForPath } from '../page-scan.ts';
import type { StoredReviewComment, StoredReviewThread } from './model.ts';

const MAX_BODY_CHARS = 280;
const MAX_QUOTE_CHARS = 140;

type NotifiedDraft = Pick<DraftRecord, 'slug' | 'title' | 'author' | 'reviews'>;

export interface ReviewActivitySource {
  drafts: readonly NotifiedDraft[];
  threads: readonly StoredReviewThread[];
  authorOf: (commentId: string) => number | undefined;
  idPrefix: string;
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function lower(login: string): string {
  return login.toLowerCase();
}

function commentAuthor(
  comment: StoredReviewComment,
  source: ReviewActivitySource,
): Mention['author'] {
  const person = comment.origin === 'gitquire' ? source.authorOf(comment.id) : undefined;
  return {
    id: person === undefined ? `login:${lower(comment.login)}` : `${source.idPrefix}${person}`,
    login: comment.login,
    ...(comment.name ? { name: comment.name } : {}),
  };
}

function threadMentions(
  draft: NotifiedDraft,
  thread: StoredReviewThread,
  source: ReviewActivitySource,
): Mention[] {
  const out: Mention[] = [];
  const earlier: string[] = [];
  const path = thread.path;
  const docName = docNameForPath(path) ?? path;
  thread.comments.forEach((comment, index) => {
    const mentioned = extractMentions(comment.body);
    const logins = new Set<string>([lower(draft.author.login), ...earlier, ...mentioned]);
    logins.delete(lower(comment.login));
    earlier.push(lower(comment.login));
    if (logins.size === 0) return;
    const notice: ReviewNotice = {
      slug: draft.slug,
      title: draft.title,
      thread: thread.id,
      event: index === 0 ? 'thread' : 'reply',
      mentioned: mentioned.filter((login) => logins.has(login)),
      ...(comment.agent === true ? { agent: true } : {}),
    };
    out.push({
      id: `review:${draft.slug}:${thread.id}:${comment.id}`,
      path,
      docName,
      threadId: thread.id,
      commentId: comment.id,
      author: commentAuthor(comment, source),
      at: comment.at,
      body: clip(comment.body, MAX_BODY_CHARS),
      quote: clip(thread.anchor.quote, MAX_QUOTE_CHARS),
      resolved: thread.resolved !== undefined,
      logins: [...logins],
      review: notice,
    });
  });
  return out;
}

function verdictMentions(draft: NotifiedDraft): Mention[] {
  const author = lower(draft.author.login);
  return draft.reviews
    .filter((review) => lower(review.login) !== author)
    .map((review) => ({
      id: `verdict:${draft.slug}:${lower(review.login)}:${review.at}`,
      path: '',
      docName: draft.title,
      threadId: '',
      commentId: '',
      author: {
        id: `login:${lower(review.login)}`,
        login: review.login,
        ...(review.name ? { name: review.name } : {}),
      },
      at: review.at,
      body: clip(review.note, MAX_BODY_CHARS),
      quote: draft.title,
      resolved: false,
      logins: [author],
      review: {
        slug: draft.slug,
        title: draft.title,
        event: 'verdict',
        verdict: review.verdict,
        mentioned: [],
      },
    }));
}

export function reviewActivityMentions(source: ReviewActivitySource): Mention[] {
  const bySlug = new Map(source.drafts.map((draft) => [draft.slug, draft]));
  const out: Mention[] = [];
  for (const thread of source.threads) {
    const draft = bySlug.get(thread.draft);
    if (draft !== undefined) out.push(...threadMentions(draft, thread, source));
  }
  for (const draft of source.drafts) out.push(...verdictMentions(draft));
  return out;
}
