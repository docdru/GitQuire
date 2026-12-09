import type { SessionUser } from '../../gitquire/access-gate.ts';
import type { ReviewApi, ReviewApiAnswer } from '../../gitquire/reviews/agent-api.ts';
import type { AnchorInput, ReviewComment, ReviewThread } from '../../gitquire/reviews/model.ts';

export const REVIEW_ACTIONS = ['list', 'comment', 'reply', 'suggest'] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];

export interface ReviewArgs {
  review: ReviewAction;
  draft: string;
  page?: string;
  quote?: string;
  prefix?: string;
  suffix?: string;
  thread?: string;
  body?: string;
  replace?: string;
}

export interface ReviewOutcome {
  ok: boolean;
  text: string;
  structured?: {
    draft: string;
    action: ReviewAction;
    threads?: ReviewThread[];
    thread?: ReviewThread;
  };
}

interface ChangedPage {
  path: string;
  change: string;
  after: string | null;
}

export const REVIEW_SEPARATE_NOTE =
  'Review threads are comments on the draft’s changes. They are separate from page comments (the `[^c-…]` footnotes) and are never written into pages. You may list, comment, reply and suggest; only people resolve threads, approve, accept suggestions or publish. Each comment says who wrote it: an assistant (such as you), a person, or the pull request on GitHub or Forgejo; the person you work for is marked.';

const CONTEXT_CHARS = 32;
const SUGGESTION_BODY = 'Suggested change.';
const CLIPPED_END = '\n…';
const CLIPPED_NOTE =
  'This page is long and only its beginning can be quoted here; comment on a passage nearer the top.';

function failure(text: string): ReviewOutcome {
  return { ok: false, text };
}

function messageOf(answer: ReviewApiAnswer): string {
  const body = answer.body as { message?: unknown } | undefined;
  return typeof body?.message === 'string' ? body.message : `The wiki answered ${answer.status}.`;
}

function draftPath(draft: string, rest: string): string {
  return `/api/gitquire/drafts/${draft}/${rest}`;
}

function occurrences(text: string, quote: string): number[] {
  const found: number[] = [];
  let at = text.indexOf(quote);
  while (at !== -1) {
    found.push(at);
    at = text.indexOf(quote, at + 1);
  }
  return found;
}

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

function paragraphLines(text: string, start: number, end: number): [number, number] {
  const lines = text.split('\n');
  let first = lineAt(text, start);
  let last = lineAt(text, Math.max(start, end - 1));
  while (first > 1 && (lines[first - 2] ?? '').trim() !== '') first -= 1;
  while (last < lines.length && (lines[last] ?? '').trim() !== '') last += 1;
  return [first, last];
}

export function anchorIn(
  text: string,
  quote: string,
  prefix?: string,
  suffix?: string,
): { ok: true; anchor: AnchorInput } | { ok: false; message: string } {
  if (quote.trim() === '') return { ok: false, message: 'Give the exact passage in `quote`.' };
  const matches = occurrences(text, quote).filter(
    (at) =>
      (prefix === undefined || text.slice(0, at).endsWith(prefix)) &&
      (suffix === undefined || text.slice(at + quote.length).startsWith(suffix)),
  );
  if (matches.length === 0) {
    return {
      ok: false,
      message:
        'That passage is not in the draft’s version of the page. Copy `quote` exactly from the page as it is in the draft (read it with exec cat).',
    };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      message: `That passage appears ${matches.length} times in the page. Quote more words, or give the text just before it in \`prefix\` or just after it in \`suffix\`.`,
    };
  }
  const at = matches[0] as number;
  const end = at + quote.length;
  return {
    ok: true,
    anchor: {
      quote,
      prefix: prefix ?? text.slice(Math.max(0, at - CONTEXT_CHARS), at),
      suffix: suffix ?? text.slice(end, end + CONTEXT_CHARS),
      side: 'new',
      lines: paragraphLines(text, at, end),
    },
  };
}

function pageCandidates(page: string): string[] {
  const clean = page.trim().replace(/^\/+/, '');
  return [clean, `${clean}.md`, `${clean}.mdx`];
}

function statusOf(thread: ReviewThread): string {
  if (thread.resolved !== undefined) return `resolved by @${thread.resolved.by}`;
  return thread.outdated === true
    ? 'open, outdated (the passage is no longer in the draft)'
    : 'open';
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function writerOf(comment: ReviewComment): string {
  const who = `@${comment.login}`;
  if (comment.origin === 'host') return `${who} on the pull request`;
  const yours = comment.mine ? ' (the person you work for)' : '';
  return comment.agent === true ? `an assistant for ${who}${yours}` : `${who}${yours}`;
}

export function describeThread(thread: ReviewThread): string {
  const lines = [`${thread.id} · ${thread.path} · ${statusOf(thread)}`];
  lines.push(`  on "${oneLine(thread.anchor.quote)}"`);
  if (thread.suggestion !== undefined) {
    lines.push(
      `  suggested change (${thread.suggestion.status}): "${oneLine(thread.suggestion.replace)}"`,
    );
  }
  for (const comment of thread.comments) {
    lines.push(`  - ${writerOf(comment)} · ${comment.at} — ${comment.body}`);
  }
  return lines.join('\n');
}

async function changedPages(
  api: ReviewApi,
  person: SessionUser,
  draft: string,
): Promise<ChangedPage[] | ReviewOutcome> {
  const answer = await api('GET', draftPath(draft, 'changes'), person);
  if (answer.status !== 200) return failure(messageOf(answer));
  const pages = (answer.body as { pages?: unknown } | undefined)?.pages;
  return Array.isArray(pages) ? (pages as ChangedPage[]) : [];
}

async function list(api: ReviewApi, person: SessionUser, args: ReviewArgs): Promise<ReviewOutcome> {
  const answer = await api('GET', draftPath(args.draft, 'review-state'), person);
  if (answer.status !== 200) return failure(messageOf(answer));
  const all = ((answer.body as { threads?: ReviewThread[] } | undefined)?.threads ??
    []) as ReviewThread[];
  const wanted = args.page === undefined ? undefined : new Set(pageCandidates(args.page));
  const threads = wanted === undefined ? all : all.filter((thread) => wanted.has(thread.path));
  const open = threads.filter((thread) => thread.resolved === undefined).length;
  const where = args.page === undefined ? '' : ` on ${args.page}`;
  const head =
    threads.length === 0
      ? `No review threads${where} in the draft "${args.draft}".`
      : `Review threads${where} in the draft "${args.draft}": ${open} open, ${threads.length - open} resolved.`;
  const text = [head, REVIEW_SEPARATE_NOTE, ...threads.map(describeThread)].join('\n\n');
  return { ok: true, text, structured: { draft: args.draft, action: 'list', threads } };
}

async function startThread(
  api: ReviewApi,
  person: SessionUser,
  args: ReviewArgs,
): Promise<ReviewOutcome> {
  const suggesting = args.review === 'suggest';
  if (args.page === undefined || args.quote === undefined) {
    return failure('Give the changed page in `page` and the exact passage in `quote`.');
  }
  if (suggesting && args.replace === undefined) {
    return failure('Give the new wording for the passage in `replace`.');
  }
  if (!suggesting && (args.body === undefined || args.body.trim() === '')) {
    return failure('Write the comment in `body`.');
  }
  const pages = await changedPages(api, person, args.draft);
  if (!Array.isArray(pages)) return pages;
  const candidates = pageCandidates(args.page);
  const page = pages.find((entry) => candidates.includes(entry.path));
  if (page === undefined) {
    const names = pages.map((entry) => entry.path).join(', ');
    return failure(
      pages.length === 0
        ? `The draft "${args.draft}" changes no pages yet, so there is nothing to review.`
        : `${args.page} is not a page this draft changes. Changed pages: ${names}.`,
    );
  }
  if (page.after === null) {
    return failure(`${page.path} is deleted in this draft; there is no passage to comment on.`);
  }
  const clipped = page.after.endsWith(CLIPPED_END);
  const visible = clipped ? page.after.slice(0, -CLIPPED_END.length) : page.after;
  const anchored = anchorIn(visible, args.quote, args.prefix, args.suffix);
  if (!anchored.ok) {
    return failure(clipped ? `${anchored.message} ${CLIPPED_NOTE}` : anchored.message);
  }
  const body =
    args.body === undefined || args.body.trim() === '' ? SUGGESTION_BODY : args.body.trim();
  const answer = await api('POST', draftPath(args.draft, 'threads'), person, {
    path: page.path,
    anchor: anchored.anchor,
    body,
    ...(suggesting ? { suggestion: { replace: args.replace } } : {}),
  });
  if (answer.status !== 201 && answer.status !== 200) return failure(messageOf(answer));
  const thread = answer.body as ReviewThread;
  const what = suggesting ? 'Suggested a change' : 'Added a review thread';
  return {
    ok: true,
    text: `${what} on ${page.path} in the draft "${args.draft}". The page itself is unchanged; people accept or reject suggestions.\n\n${describeThread(thread)}`,
    structured: { draft: args.draft, action: args.review, thread },
  };
}

async function reply(
  api: ReviewApi,
  person: SessionUser,
  args: ReviewArgs,
): Promise<ReviewOutcome> {
  if (args.thread === undefined) return failure('Name the thread in `thread` (r-…).');
  if (args.body === undefined || args.body.trim() === '') {
    return failure('Write the reply in `body`.');
  }
  const answer = await api(
    'POST',
    draftPath(args.draft, `threads/${args.thread}/comments`),
    person,
    { body: args.body.trim() },
  );
  if (answer.status !== 200) return failure(messageOf(answer));
  const thread = answer.body as ReviewThread;
  return {
    ok: true,
    text: `Replied in ${thread.id}. Leave resolving the thread to people.\n\n${describeThread(thread)}`,
    structured: { draft: args.draft, action: 'reply', thread },
  };
}

export async function runReview(
  api: ReviewApi,
  person: SessionUser,
  args: ReviewArgs,
): Promise<ReviewOutcome> {
  try {
    if (args.review === 'list') return await list(api, person, args);
    if (args.review === 'reply') return await reply(api, person, args);
    return await startThread(api, person, args);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return failure(`Could not reach the review threads: ${message}`);
  }
}
