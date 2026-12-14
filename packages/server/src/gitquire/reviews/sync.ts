import type { GateLogger } from '../access-gate.ts';
import { type DraftRecord, isOpen, isPagePath } from '../drafts/model.ts';
import { GitHubRequestError, HostRateLimitError } from '../github-pulls.ts';
import { hostNames } from '../host/names.ts';
import {
  type LineRange,
  locate,
  type Placement,
  passageAt,
  placeOnHost,
  suggestionInPlace,
} from './anchors.ts';
import {
  type DiffLines,
  diffLinesByPath,
  type HostComment,
  type HostReviewApi,
  type HostThread,
  type HostThreadRef,
  hasMarker,
  hostBody,
  linesWithReplacement,
  markersIn,
  plainSuggestion,
  quoteBlock,
  reviewSubject,
  suggestionBlock,
  suggestionIn,
  verdictKeyOf,
  verdictMarker,
  verdictText,
} from './host.ts';
import {
  COMMENT_ID_RE,
  MAX_SUGGESTION,
  newId,
  type StoredReviewComment,
  type StoredReviewThread,
  THREAD_ID_RE,
} from './model.ts';
import { locatePassage } from './service.ts';
import type { ReviewStore } from './store.ts';
import type {
  CommentLink,
  DraftSync,
  HostVerdictRecord,
  ReviewSyncStore,
  ThreadSync,
} from './sync-store.ts';

const SYNC_BACKOFF_MS: readonly number[] = [10_000, 30_000, 120_000, 600_000, 1_800_000];
const MAX_REFUSED_ATTEMPTS = 5;
const MISSING_BEFORE_DELETE = 2;
const MISSING_GRACE_MS = 5 * 60 * 1000;
const COMMIT_SHA_RE = /^[0-9a-f]{40,64}$/;
const KEEP_SENT_VERDICTS = 200;
const DEFAULT_DEBOUNCE_MS = 500;

export interface ReviewSyncDeps {
  drafts: { get: (slug: string) => DraftRecord | undefined };
  openSlugs: () => string[];
  store: ReviewStore;
  syncStore: ReviewSyncStore;
  api: HostReviewApi | undefined;
  remoteHead: (branch: string, slug: string) => Promise<string | undefined>;
  openPull: (slug: string) => Promise<number | undefined>;
  pushDraft?: (slug: string) => Promise<void>;
  localHead: (slug: string) => string | undefined;
  fileAt: (slug: string, sha: string, path: string) => string | null;
  committedBy?: (
    slug: string,
    from: string | undefined,
    to: string,
    path: string,
  ) => string | undefined;
  log: GateLogger;
  now?: () => number;
  debounceMs?: number;
  backoffMs?: readonly number[];
}

export interface ReviewSync {
  readonly mirrored: boolean;
  nudge: (slug: string) => void;
  run: (slug: string) => Promise<void>;
  follow: () => Promise<void>;
  hostVerdicts: (slug: string) => HostVerdictRecord[];
  stop: () => void;
}

interface RunContext {
  draft: DraftRecord;
  pull: number;
  api: HostReviewApi;
  head?: string;
  diff?: Map<string, DiffLines> | null;
  pushed: boolean;
  failed: boolean;
}

type HostAuthor = Pick<HostComment, 'login' | 'bot' | 'body'>;

function signature(thread: StoredReviewThread): string {
  return JSON.stringify([
    thread.comments.map((comment) => [comment.id, comment.body]),
    thread.resolved !== undefined,
    thread.suggestion?.status ?? null,
  ]);
}

function decisionMarker(id: string): string {
  return `s:${id}`;
}

function decisionPending(thread: StoredReviewThread, sync: DraftSync): boolean {
  const status = thread.suggestion?.status;
  return (
    status !== undefined && status !== 'open' && sync.threads[thread.id]?.decisionSent !== status
  );
}

function joinText(...parts: (string | undefined)[]): string {
  return parts.filter((part) => part !== undefined && part !== '').join('\n\n');
}

function sameLogin(a: string, b: string): boolean {
  const plain = (login: string) => login.toLowerCase().replace(/\[bot\]$/, '');
  return plain(a) === plain(b);
}

function hostIndex(sync: DraftSync): Map<number, [string, CommentLink]> {
  const index = new Map<number, [string, CommentLink]>();
  for (const [cid, link] of Object.entries(sync.links)) index.set(link.hostId, [cid, link]);
  return index;
}

function isRefusal(err: unknown): boolean {
  return err instanceof GitHubRequestError && err.status >= 400 && err.status < 500;
}

function isUnprocessable(err: unknown): boolean {
  return err instanceof GitHubRequestError && err.status === 422;
}

const NO_COMMITS_RE = /no commits between|no changes between|nothing to compare/i;

function isNoCommits(err: unknown): boolean {
  return isUnprocessable(err) && NO_COMMITS_RE.test((err as Error).message);
}

function placementsToTry(first: Placement, fileComments: boolean, hasQuote: boolean): Placement[] {
  const lines = first.lines;
  if (lines === undefined || lines[0] === lines[1]) return [first];
  const tries: Placement[] = [first, { lines: [lines[1], lines[1]], quoted: first.quoted }];
  if (fileComments) tries.push({ quoted: hasQuote });
  return tries;
}

export function createReviewSync(deps: ReviewSyncDeps): ReviewSync {
  const { store, syncStore, api, log } = deps;
  const now = deps.now ?? Date.now;
  const backoff = deps.backoffMs ?? SYNC_BACKOFF_MS;
  const debounceMs = deps.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const running = new Map<string, Promise<void>>();
  const again = new Set<string>();
  const attempts = new Map<string, number>();
  const pullWait = new Map<string, { attempt: number; until: number }>();
  let pausedUntil = 0;
  let stopped = false;

  function delayFor(attempt: number): number {
    return backoff[Math.min(attempt, backoff.length - 1)] ?? 60_000;
  }

  function schedule(slug: string, delay: number): void {
    if (stopped) return;
    const existing = timers.get(slug);
    if (existing !== undefined) clearTimeout(existing);
    const timer = setTimeout(() => {
      timers.delete(slug);
      void run(slug);
    }, delay);
    timer.unref?.();
    timers.set(slug, timer);
  }

  function retryLater(slug: string): void {
    const attempt = attempts.get(slug) ?? 0;
    attempts.set(slug, attempt + 1);
    schedule(slug, Math.max(delayFor(attempt), pausedUntil - now()));
  }

  function isOurs(comment: HostAuthor): boolean {
    if (!hasMarker(comment.body)) return false;
    const bot = syncStore.botLogin();
    return bot === undefined ? comment.bot : sameLogin(comment.login, bot);
  }

  function mutate(slug: string, id: string, change: (thread: StoredReviewThread) => void): void {
    const thread = store.thread(slug, id);
    if (thread === undefined) return;
    change(thread);
    store.putThread(thread);
  }

  function updateThreadSync(slug: string, id: string, change: (sync: ThreadSync) => void): void {
    syncStore.update(slug, (sync) => {
      const entry = sync.threads[id] ?? {};
      change(entry);
      sync.threads[id] = entry;
    });
  }

  function fullySynced(thread: StoredReviewThread, sync: DraftSync): boolean {
    if (thread.host === undefined || thread.host.threadId === '') return false;
    const entry = sync.threads[thread.id];
    if ((entry?.resolvedSent ?? false) !== (thread.resolved !== undefined)) return false;
    if (decisionPending(thread, sync)) return false;
    return thread.comments.every((comment) => {
      const link = sync.links[comment.id];
      return link !== undefined && (link.origin === 'host' || link.sent === comment.body);
    });
  }

  function settle(slug: string, id: string, failed: boolean): void {
    const sync = syncStore.draft(slug);
    mutate(slug, id, (thread) => {
      if (thread.host === undefined) return;
      thread.host.synced = fullySynced(thread, sync) ? 'yes' : failed ? 'failed' : 'pending';
    });
  }

  function markWaiting(slug: string, synced: 'pending' | 'failed'): void {
    for (const thread of store.threadsOf(slug)) {
      if (thread.host === undefined || thread.host.synced === 'yes') continue;
      if (thread.host.synced === synced) continue;
      mutate(slug, thread.id, (fresh) => {
        if (fresh.host !== undefined && fresh.host.synced !== 'yes') fresh.host.synced = synced;
      });
    }
  }

  function markCommitted(
    draft: DraftRecord,
    id: string,
    lines: LineRange,
    from: string | undefined,
    head: string,
  ): void {
    const thread = store.thread(draft.slug, id);
    if (thread === undefined || thread.suggestion?.status !== 'open') return;
    const by =
      deps.committedBy?.(draft.slug, from, head, thread.path) ??
      (api === undefined ? undefined : hostNames().label);
    const at = stamp();
    thread.suggestion = {
      ...thread.suggestion,
      status: 'accepted',
      ...(by === undefined ? {} : { decidedBy: by }),
      decidedAt: at,
    };
    thread.resolved ??= { by: by ?? hostNames().label, at };
    thread.anchor.lines = lines;
    delete thread.outdated;
    if (thread.host !== undefined && thread.host.synced === 'yes') thread.host.synced = 'pending';
    store.putThread(thread);
    updateThreadSync(draft.slug, id, (entry) => {
      entry.decisionSent = 'accepted';
    });
    log.info(
      { draft: draft.slug, thread: id },
      '[gitquire-reviews] a suggestion was committed on the host',
    );
  }

  function remap(draft: DraftRecord): void {
    const head = deps.localHead(draft.slug);
    if (head === undefined) return;
    const sync = syncStore.draft(draft.slug);
    if (sync.remappedHead === head) return;
    const from = sync.remappedHead;
    for (const thread of store.threadsOf(draft.slug)) {
      if (thread.anchor.side !== 'new' || thread.anchor.quote.trim() === '') continue;
      const open = thread.suggestion?.status === 'open' ? thread.suggestion : undefined;
      const placement = sync.threads[thread.id]?.placement ?? 'line';
      const hostMoves = api?.hostTracksThreads && thread.host?.threadId && placement === 'line';
      if (hostMoves && open === undefined) continue;
      const text = deps.fileAt(draft.slug, head, thread.path);
      const committed =
        open === undefined || text === null
          ? undefined
          : suggestionInPlace(text, thread.anchor, open.replace);
      if (committed !== undefined) {
        markCommitted(draft, thread.id, committed, from, head);
        continue;
      }
      if (hostMoves) continue;
      const lines = text === null ? undefined : locate(text, thread.anchor);
      mutate(draft.slug, thread.id, (fresh) => {
        if (lines === undefined) {
          fresh.outdated = true;
          return;
        }
        fresh.anchor.lines = lines;
        delete fresh.outdated;
      });
    }
    syncStore.update(draft.slug, (fresh) => {
      fresh.remappedHead = head;
    });
  }

  async function remoteHead(ctx: RunContext): Promise<string | undefined> {
    if (ctx.head === undefined) {
      const head = await deps.remoteHead(ctx.draft.branch, ctx.draft.slug);
      if (head !== undefined && COMMIT_SHA_RE.test(head)) ctx.head = head;
    }
    return ctx.head;
  }

  async function headOf(ctx: RunContext): Promise<string> {
    await remoteHead(ctx);
    if (ctx.head === undefined) {
      throw new GitHubRequestError(409, 'The draft branch is not on the host yet.');
    }
    return ctx.head;
  }

  async function diffOf(ctx: RunContext, path: string): Promise<DiffLines | undefined> {
    if (ctx.diff === undefined) {
      const text = await ctx.api.diff(ctx.pull);
      ctx.diff = text === undefined ? null : diffLinesByPath(text);
    }
    return ctx.diff?.get(path);
  }

  function linesFor(
    ctx: RunContext,
    thread: StoredReviewThread,
    head: string,
  ): LineRange | undefined {
    const sha = thread.anchor.side === 'old' ? ctx.draft.baseSha : head;
    const text = deps.fileAt(ctx.draft.slug, sha, thread.path);
    if (text === null) return thread.anchor.lines;
    if (thread.anchor.quote.trim() === '') return undefined;
    return locate(text, thread.anchor);
  }

  function threadRef(thread: StoredReviewThread, sync: DraftSync): HostThreadRef {
    const root = thread.comments
      .map((comment) => sync.links[comment.id])
      .find((link) => link !== undefined && link.gone !== true);
    return {
      threadId: thread.host?.threadId ?? '',
      path: thread.path,
      ...(root === undefined ? {} : { rootCommentId: root.hostId }),
    };
  }

  function noteBot(login: string | undefined): void {
    if (login !== undefined && login !== '') syncStore.setBotLogin(login);
  }

  async function pushLocal(ctx: RunContext): Promise<void> {
    if (ctx.pushed || deps.pushDraft === undefined) return;
    ctx.pushed = true;
    try {
      await deps.pushDraft(ctx.draft.slug);
    } catch (err) {
      if (err instanceof HostRateLimitError) throw err;
      log.warn({ err, draft: ctx.draft.slug }, '[gitquire-reviews] could not push the draft');
    }
    delete ctx.head;
    delete ctx.diff;
  }

  function suggestionFor(
    ctx: RunContext,
    thread: StoredReviewThread,
    placement: Placement,
    head: string,
  ): string | undefined {
    const suggestion = thread.suggestion;
    if (suggestion === undefined) return undefined;
    if (
      ctx.api.suggestionBlocks &&
      suggestion.status === 'open' &&
      thread.anchor.side === 'new' &&
      placement.lines !== undefined &&
      !placement.quoted
    ) {
      const text = deps.fileAt(ctx.draft.slug, head, thread.path);
      const replaced =
        text === null
          ? undefined
          : linesWithReplacement(
              text,
              placement.lines,
              locatePassage(text, thread.anchor),
              suggestion.replace,
            );
      if (replaced !== undefined) return suggestionBlock(replaced);
    }
    return plainSuggestion(placement.quoted ? undefined : thread.anchor.quote, suggestion.replace);
  }

  async function postRoot(ctx: RunContext, thread: StoredReviewThread): Promise<void> {
    const root = thread.comments[0];
    if (root === undefined) return;
    await pushLocal(ctx);
    const head = await headOf(ctx);
    const lines = linesFor(ctx, thread, head);
    const diff = await diffOf(ctx, thread.path);
    const hasQuote = thread.anchor.quote.trim() !== '';
    const first = placeOnHost(ctx.api, lines, thread.anchor.side, diff, hasQuote);
    if (first === undefined) {
      throw new GitHubRequestError(422, 'No line of this page can take a comment on the host.');
    }
    const tries = placementsToTry(first, ctx.api.fileComments, hasQuote);
    let placement = first;
    let posted: Awaited<ReturnType<HostReviewApi['postThread']>> | undefined;
    let suggestionText: string | undefined;
    for (const [index, candidate] of tries.entries()) {
      placement = candidate;
      suggestionText = suggestionFor(ctx, thread, candidate, head);
      const text = joinText(
        candidate.quoted ? quoteBlock(thread.anchor.quote) : undefined,
        root.body,
        suggestionText,
      );
      try {
        posted = await ctx.api.postThread(
          ctx.pull,
          {
            path: thread.path,
            side: thread.anchor.side,
            ...(candidate.lines === undefined ? {} : { lines: candidate.lines }),
            commitId: head,
          },
          hostBody(root.login, text, [thread.id, root.id], root.agent === true),
        );
        break;
      } catch (err) {
        if (index === tries.length - 1 || !isUnprocessable(err)) throw err;
      }
    }
    if (posted === undefined) return;
    noteBot(posted.comment.login);
    const kind = placement.lines === undefined ? 'file' : placement.quoted ? 'near' : 'line';
    syncStore.update(ctx.draft.slug, (sync) => {
      sync.links[root.id] = {
        thread: thread.id,
        hostThread: posted.threadId,
        hostId: posted.comment.id,
        origin: 'gitquire',
        sent: root.body,
        hostUpdatedAt: posted.comment.updatedAt,
      };
      sync.threads[thread.id] = {
        ...sync.threads[thread.id],
        placement: kind,
        quoted: placement.quoted,
        resolvedSent: false,
        hostResolved: false,
        ...(suggestionText === undefined ? {} : { suggestionText }),
      };
    });
    mutate(ctx.draft.slug, thread.id, (fresh) => {
      fresh.host = { threadId: posted.threadId, pull: ctx.pull, synced: 'pending' };
      const comment = fresh.comments.find((entry) => entry.id === root.id);
      if (comment !== undefined) comment.host = { id: posted.comment.id, url: posted.comment.url };
    });
  }

  function bodyFor(
    thread: StoredReviewThread,
    comment: StoredReviewComment,
    sync: DraftSync,
  ): string {
    const root = thread.comments[0]?.id === comment.id && sync.links[comment.id] !== undefined;
    const agent = comment.agent === true;
    if (!root) return hostBody(comment.login, comment.body, [comment.id], agent);
    const entry = sync.threads[thread.id];
    const text = joinText(
      entry?.quoted === true ? quoteBlock(thread.anchor.quote) : undefined,
      comment.body,
      entry?.suggestionText,
    );
    return hostBody(comment.login, text, [thread.id, comment.id], agent);
  }

  async function pushComments(ctx: RunContext, id: string): Promise<void> {
    const slug = ctx.draft.slug;
    const ids = store.thread(slug, id)?.comments.map((comment) => comment.id) ?? [];
    for (const commentId of ids) {
      const thread = store.thread(slug, id);
      const comment = thread?.comments.find((entry) => entry.id === commentId);
      if (thread?.host === undefined || comment === undefined) continue;
      const sync = syncStore.draft(slug);
      const link = sync.links[commentId];
      if (link !== undefined && (link.origin === 'host' || link.sent === comment.body)) continue;
      if (link === undefined && comment.host !== undefined) continue;
      const body = bodyFor(thread, comment, sync);
      const ref = threadRef(thread, sync);
      const posted =
        link === undefined
          ? await ctx.api.reply(ctx.pull, ref, body)
          : await ctx.api.edit(ctx.pull, ref, link.hostId, body);
      noteBot(posted.login);
      syncStore.update(slug, (fresh) => {
        fresh.links[commentId] = {
          thread: id,
          hostThread: thread.host?.threadId ?? '',
          hostId: posted.id,
          origin: 'gitquire',
          sent: comment.body,
          hostUpdatedAt: posted.updatedAt,
        };
      });
      mutate(slug, id, (fresh) => {
        const target = fresh.comments.find((entry) => entry.id === commentId);
        if (target !== undefined) target.host = { id: posted.id, url: posted.url };
      });
    }
  }

  async function pushResolved(ctx: RunContext, id: string): Promise<void> {
    const slug = ctx.draft.slug;
    const thread = store.thread(slug, id);
    if (thread?.host === undefined || thread.host.threadId === '') return;
    const sync = syncStore.draft(slug);
    const resolved = thread.resolved !== undefined;
    if ((sync.threads[id]?.resolvedSent ?? false) === resolved) return;
    const ref = threadRef(thread, sync);
    if (ctx.api.resolve !== undefined) {
      await ctx.api.resolve(ctx.pull, ref, resolved);
      updateThreadSync(slug, id, (entry) => {
        entry.resolvedSent = resolved;
        entry.hostResolved = resolved;
      });
      return;
    }
    const decided = thread.suggestion;
    if (
      thread.resolved !== undefined &&
      decided?.status !== undefined &&
      decided.status !== 'open' &&
      decided.decidedAt === thread.resolved.at &&
      sync.threads[id]?.decisionSent === decided.status
    ) {
      updateThreadSync(slug, id, (entry) => {
        entry.resolvedSent = true;
      });
      return;
    }
    const note =
      thread.resolved === undefined
        ? 'Reopened in GitQuire.'
        : `Resolved in GitQuire by @${thread.resolved.by}.`;
    await ctx.api.reply(ctx.pull, ref, `${note}\n\n<!-- gq:note -->`);
    updateThreadSync(slug, id, (entry) => {
      entry.resolvedSent = resolved;
    });
  }

  async function pushDecision(ctx: RunContext, id: string): Promise<void> {
    const slug = ctx.draft.slug;
    const thread = store.thread(slug, id);
    if (thread?.host === undefined || thread.host.threadId === '') return;
    const sync = syncStore.draft(slug);
    const suggestion = thread.suggestion;
    if (suggestion === undefined || suggestion.status === 'open') return;
    if (!decisionPending(thread, sync)) return;
    const status = suggestion.status;
    const by = suggestion.decidedBy ?? thread.resolved?.by;
    if (by !== undefined) {
      const text =
        status === 'accepted'
          ? `Accepted the suggestion. It is now in the ${reviewSubject(ctx.draft)}.`
          : 'Rejected the suggestion.';
      const posted = await ctx.api.reply(
        ctx.pull,
        threadRef(thread, sync),
        hostBody(by, text, [decisionMarker(id)]),
      );
      noteBot(posted.login);
    }
    updateThreadSync(slug, id, (entry) => {
      entry.decisionSent = status;
    });
  }

  async function pushThread(ctx: RunContext, id: string): Promise<void> {
    const slug = ctx.draft.slug;
    const thread = store.thread(slug, id);
    if (thread === undefined) return;
    const sig = signature(thread);
    const failure = syncStore.draft(slug).threads[id]?.failure;
    if (failure !== undefined && failure.signature === sig) {
      const givenUp = failure.refused && failure.attempts >= MAX_REFUSED_ATTEMPTS;
      if (givenUp || now() < failure.nextAt) {
        ctx.failed ||= !givenUp;
        return;
      }
    }
    try {
      if (thread.host === undefined || thread.host.threadId === '') {
        if (thread.comments.some((comment) => comment.host !== undefined)) return;
        await postRoot(ctx, thread);
      }
      await pushComments(ctx, id);
      await pushDecision(ctx, id);
      await pushResolved(ctx, id);
      updateThreadSync(slug, id, (entry) => {
        delete entry.failure;
      });
      settle(slug, id, false);
    } catch (err) {
      if (err instanceof HostRateLimitError) throw err;
      const count = failure !== undefined && failure.signature === sig ? failure.attempts + 1 : 1;
      updateThreadSync(slug, id, (entry) => {
        entry.failure = {
          signature: sig,
          attempts: count,
          nextAt: now() + delayFor(count - 1),
          refused: isRefusal(err),
        };
      });
      log.warn({ err, draft: slug, thread: id }, '[gitquire-reviews] could not mirror a thread');
      settle(slug, id, true);
      ctx.failed = true;
    }
  }

  async function pushDeletions(ctx: RunContext): Promise<void> {
    const slug = ctx.draft.slug;
    for (const [cid, link] of Object.entries(syncStore.draft(slug).links)) {
      if (link.gone === true) continue;
      const thread = store.thread(slug, link.thread);
      if (thread?.comments.some((comment) => comment.id === cid)) continue;
      if (link.origin === 'host') {
        syncStore.update(slug, (sync) => {
          const entry = sync.links[cid];
          if (entry !== undefined) entry.gone = true;
        });
        continue;
      }
      try {
        await ctx.api.remove(ctx.pull, { threadId: link.hostThread, path: '' }, link.hostId);
        syncStore.update(slug, (sync) => {
          delete sync.links[cid];
        });
      } catch (err) {
        if (err instanceof HostRateLimitError) throw err;
        log.warn({ err, draft: slug }, '[gitquire-reviews] could not delete a comment on the host');
        ctx.failed = true;
      }
    }
  }

  function rememberVerdicts(slug: string, keys: readonly string[]): void {
    if (keys.length === 0) return;
    syncStore.update(slug, (sync) => {
      sync.verdictsSent = [...sync.verdictsSent, ...keys].slice(-KEEP_SENT_VERDICTS);
    });
  }

  async function verdictKeysOnHost(ctx: RunContext): Promise<Set<string>> {
    const keys = new Set<string>();
    for (const review of await ctx.api.markedReviews(ctx.pull)) {
      if (!isOurs(review)) continue;
      for (const marker of markersIn(review.body)) {
        const key = verdictKeyOf(marker);
        if (key !== undefined) keys.add(key);
      }
    }
    return keys;
  }

  async function pushVerdicts(ctx: RunContext): Promise<void> {
    const slug = ctx.draft.slug;
    const sent = new Set(syncStore.draft(slug).verdictsSent);
    const unsent = ctx.draft.reviews
      .filter((review) => review.atSha !== undefined)
      .map((review) => ({ review, key: `${review.login.toLowerCase()}|${review.at}` }))
      .filter((entry) => !sent.has(entry.key));
    if (unsent.length === 0) return;
    let onHost: Set<string>;
    try {
      onHost = await verdictKeysOnHost(ctx);
    } catch (err) {
      if (err instanceof HostRateLimitError) throw err;
      log.warn({ err, draft: slug }, '[gitquire-reviews] could not read the verdicts on the host');
      ctx.failed = true;
      return;
    }
    rememberVerdicts(
      slug,
      unsent.filter((entry) => onHost.has(entry.key)).map((entry) => entry.key),
    );
    for (const { review, key } of unsent) {
      if (onHost.has(key)) continue;
      try {
        await ctx.api.postVerdict(
          ctx.pull,
          hostBody(
            review.login,
            verdictText(review.verdict, review.note, reviewSubject(ctx.draft)),
            [verdictMarker(key)],
          ),
          undefined,
        );
        rememberVerdicts(slug, [key]);
      } catch (err) {
        if (err instanceof HostRateLimitError) throw err;
        log.warn({ err, draft: slug }, '[gitquire-reviews] could not post a verdict on the host');
        ctx.failed = true;
      }
    }
  }

  function importedComment(comment: HostComment, taken: Set<string>): StoredReviewComment {
    const id = newId('rc', (candidate) => taken.has(candidate) || store.hasCommentId(candidate));
    taken.add(id);
    return {
      id,
      login: comment.login,
      at: comment.createdAt,
      body: comment.body,
      ...(comment.updatedAt !== '' && comment.updatedAt > comment.createdAt
        ? { editedAt: comment.updatedAt }
        : {}),
      host: { id: comment.id, url: comment.url },
      origin: 'host',
    };
  }

  function hostLink(thread: string, comment: HostComment, hostThread: string): CommentLink {
    return {
      thread,
      hostThread,
      hostId: comment.id,
      origin: 'host',
      sent: comment.body,
      hostUpdatedAt: comment.updatedAt,
    };
  }

  function stamp(): string {
    return new Date(now()).toISOString();
  }

  function createImported(ctx: RunContext, host: HostThread): void {
    const slug = ctx.draft.slug;
    const comments = host.comments.filter((comment) => !isOurs(comment));
    if (comments.length === 0 || !isPagePath(host.path)) return;
    const lines = host.file ? undefined : (host.lines ?? host.originalLines);
    const sha =
      host.lines === undefined &&
      host.originalSha !== undefined &&
      COMMIT_SHA_RE.test(host.originalSha)
        ? host.originalSha
        : host.side === 'old'
          ? ctx.draft.baseSha
          : (ctx.head ?? deps.localHead(slug) ?? ctx.draft.baseSha);
    const text = lines === undefined ? null : deps.fileAt(slug, sha, host.path);
    const passage =
      text === null || lines === undefined
        ? { quote: '', prefix: '', suffix: '' }
        : passageAt(text, lines);
    const taken = new Set<string>();
    const local = comments.map((comment) => importedComment(comment, taken));
    const resolved = host.resolvedBy === undefined ? false : host.resolvedBy !== null;
    const replace =
      host.file || host.side !== 'new' || host.lines === undefined || host.outdated === true
        ? undefined
        : suggestionIn(comments[0] === host.comments[0] ? (comments[0]?.body ?? '') : '');
    const suggested =
      replace !== undefined &&
      text !== null &&
      passage.quote !== '' &&
      replace !== passage.quote &&
      replace.length <= MAX_SUGGESTION;
    const thread: StoredReviewThread = {
      id: newId('r', store.hasThreadId),
      draft: slug,
      path: host.path,
      anchor: {
        ...passage,
        side: host.side,
        ...(lines === undefined ? {} : { lines }),
        atSha: sha,
      },
      ...(suggested ? { suggestion: { replace, status: 'open' as const } } : {}),
      comments: local,
      ...(resolved ? { resolved: { by: host.resolvedBy as string, at: stamp() } } : {}),
      host: { threadId: host.threadId, pull: ctx.pull, synced: 'yes' },
      ...(host.outdated === true ? { outdated: true } : {}),
    };
    store.putThread(thread);
    syncStore.update(slug, (sync) => {
      comments.forEach((comment, index) => {
        sync.links[(local[index] as StoredReviewComment).id] = hostLink(
          thread.id,
          comment,
          host.threadId,
        );
      });
      sync.threads[thread.id] = {
        hostResolved: resolved,
        resolvedSent: resolved,
        placement: host.file ? 'file' : 'line',
        ...(host.lines === undefined ? {} : { hostLines: host.lines }),
      };
    });
  }

  function matchLocal(
    slug: string,
    host: HostThread,
    sync: DraftSync,
  ): StoredReviewThread | undefined {
    const threads = store.threadsOf(slug);
    const byId = threads.find((thread) => thread.host?.threadId === host.threadId);
    if (byId !== undefined) return byId;
    const index = hostIndex(sync);
    for (const comment of host.comments) {
      const entry = index.get(comment.id);
      if (entry !== undefined) return threads.find((thread) => thread.id === entry[1].thread);
    }
    for (const comment of host.comments) {
      if (!isOurs(comment)) continue;
      const marker = markersIn(comment.body).find((value) => THREAD_ID_RE.test(value));
      const thread = threads.find((candidate) => candidate.id === marker);
      if (thread !== undefined && (thread.host === undefined || thread.host.threadId === '')) {
        return thread;
      }
    }
    return undefined;
  }

  function mergeInto(ctx: RunContext, localId: string, host: HostThread): void {
    const slug = ctx.draft.slug;
    const thread = store.thread(slug, localId);
    if (thread === undefined) return;
    const sync = syncStore.draft(slug);
    const index = hostIndex(sync);
    const entry: ThreadSync = { ...sync.threads[localId] };
    const taken = new Set<string>();
    thread.host = {
      threadId: host.threadId,
      pull: ctx.pull,
      synced: thread.host?.synced ?? 'yes',
    };
    for (const comment of host.comments) {
      const known = index.get(comment.id);
      if (known !== undefined) {
        const [cid, link] = known;
        link.hostThread = host.threadId;
        if (link.gone === true) continue;
        const local = thread.comments.find((candidate) => candidate.id === cid);
        if (
          link.origin === 'host' &&
          local !== undefined &&
          comment.updatedAt !== link.hostUpdatedAt
        ) {
          if (comment.body !== link.sent) {
            local.body = comment.body;
            local.editedAt = comment.updatedAt;
          }
          link.sent = comment.body;
          link.hostUpdatedAt = comment.updatedAt;
        }
        continue;
      }
      if (isOurs(comment)) {
        const markers = markersIn(comment.body);
        const status = thread.suggestion?.status;
        if (
          markers.includes(decisionMarker(localId)) &&
          status !== undefined &&
          status !== 'open'
        ) {
          entry.decisionSent = status;
          continue;
        }
        const marker = markers.find((value) => COMMENT_ID_RE.test(value));
        const target = thread.comments.find(
          (candidate) => candidate.id === marker && sync.links[candidate.id] === undefined,
        );
        if (target !== undefined) {
          sync.links[target.id] = {
            thread: localId,
            hostThread: host.threadId,
            hostId: comment.id,
            origin: 'gitquire',
            sent: target.body,
            hostUpdatedAt: comment.updatedAt,
          };
          target.host = { id: comment.id, url: comment.url };
        }
        continue;
      }
      const imported = importedComment(comment, taken);
      thread.comments.push(imported);
      sync.links[imported.id] = hostLink(localId, comment, host.threadId);
    }
    const hostResolved = host.resolvedBy === undefined ? undefined : host.resolvedBy !== null;
    if (hostResolved !== undefined && hostResolved !== (entry.hostResolved ?? false)) {
      if (hostResolved) {
        const by = host.resolvedBy as string;
        const bot = syncStore.botLogin();
        thread.resolved = {
          by: bot !== undefined && sameLogin(by, bot) ? (thread.resolved?.by ?? by) : by,
          at: stamp(),
        };
      } else delete thread.resolved;
      entry.hostResolved = hostResolved;
      entry.resolvedSent = hostResolved;
    }
    if (
      ctx.api.hostTracksThreads &&
      host.outdated !== undefined &&
      !host.file &&
      (entry.placement ?? 'line') === 'line'
    ) {
      if (host.outdated) thread.outdated = true;
      else {
        delete thread.outdated;
        const before = entry.hostLines;
        const lines = thread.anchor.lines;
        if (host.lines !== undefined && before !== undefined && lines !== undefined) {
          const shift = host.lines[1] - before[1];
          if (shift !== 0) thread.anchor.lines = [lines[0] + shift, lines[1] + shift];
        }
      }
    }
    if (host.lines !== undefined) entry.hostLines = host.lines;
    sync.threads[localId] = entry;
    if (thread.host.synced !== 'failed') {
      thread.host.synced = fullySynced(thread, sync) ? 'yes' : 'pending';
    }
    store.putThread(thread);
    syncStore.update(slug, (fresh) => {
      fresh.links = sync.links;
      fresh.threads[localId] = entry;
    });
  }

  function dropMissing(slug: string, seen: Set<number>, partial: Set<string>): void {
    const sync = syncStore.draft(slug);
    const removals = new Map<string, Set<string>>();
    for (const [cid, link] of Object.entries(sync.links)) {
      if (link.gone === true) continue;
      if (seen.has(link.hostId)) {
        delete link.missing;
        delete link.missingSince;
        continue;
      }
      if (partial.has(link.thread)) continue;
      link.missing = (link.missing ?? 0) + 1;
      link.missingSince ??= now();
      if (link.missing < MISSING_BEFORE_DELETE || now() - link.missingSince < MISSING_GRACE_MS) {
        continue;
      }
      delete sync.links[cid];
      const set = removals.get(link.thread) ?? new Set<string>();
      set.add(cid);
      removals.set(link.thread, set);
    }
    for (const [id, cids] of removals) {
      const thread = store.thread(slug, id);
      if (thread === undefined) continue;
      thread.comments = thread.comments.filter((comment) => !cids.has(comment.id));
      if (thread.comments.length === 0) {
        store.deleteThread(slug, id);
        delete sync.threads[id];
      } else store.putThread(thread);
    }
    syncStore.update(slug, (fresh) => {
      fresh.links = sync.links;
      fresh.threads = sync.threads;
    });
  }

  async function importHost(ctx: RunContext, adoptOnly = false): Promise<void> {
    const slug = ctx.draft.slug;
    const hostThreads = await ctx.api.threads(ctx.pull);
    const seen = new Set<number>();
    const partial = new Set<string>();
    for (const host of hostThreads) {
      for (const comment of host.comments) seen.add(comment.id);
      const local = matchLocal(slug, host, syncStore.draft(slug));
      if (local === undefined) {
        await remoteHead(ctx).catch(() => undefined);
        createImported(ctx, host);
        continue;
      }
      if (!host.complete) partial.add(local.id);
      mergeInto(ctx, local.id, host);
    }
    if (adoptOnly) return;
    dropMissing(slug, seen, partial);
    const latest = new Map<string, HostVerdictRecord>();
    const bot = syncStore.botLogin();
    for (const verdict of await ctx.api.verdicts(ctx.pull)) {
      if (verdict.login === '' || (bot !== undefined && sameLogin(verdict.login, bot))) continue;
      const key = verdict.login.toLowerCase();
      const before = latest.get(key);
      if (before !== undefined && (Date.parse(before.at) || 0) > (Date.parse(verdict.at) || 0)) {
        continue;
      }
      latest.set(key, {
        login: verdict.login,
        verdict: verdict.verdict,
        note: verdict.body,
        at: verdict.at,
        ...(verdict.commitId === undefined ? {} : { atSha: verdict.commitId }),
      });
    }
    syncStore.update(slug, (sync) => {
      sync.hostVerdicts = [...latest.values()];
    });
  }

  function needsPull(slug: string): boolean {
    return store
      .threadsOf(slug)
      .some(
        (thread) =>
          (thread.host === undefined || thread.host.threadId === '') &&
          thread.comments.some((comment) => comment.host === undefined),
      );
  }

  function hasUnlinked(slug: string): boolean {
    const sync = syncStore.draft(slug);
    return store
      .threadsOf(slug)
      .some(
        (thread) =>
          thread.host !== undefined &&
          (thread.host.threadId === '' ||
            decisionPending(thread, sync) ||
            thread.comments.some(
              (comment) => comment.origin === 'gitquire' && sync.links[comment.id] === undefined,
            )),
      );
  }

  function waitForPull(slug: string, synced: 'pending' | 'failed'): void {
    const before = pullWait.get(slug);
    const attempt = before === undefined ? 0 : before.attempt + 1;
    const delay = Math.max(delayFor(attempt), pausedUntil - now());
    pullWait.set(slug, { attempt, until: now() + delay });
    markWaiting(slug, synced);
    schedule(slug, delay);
  }

  async function openPull(slug: string): Promise<number | undefined> {
    const waiting = pullWait.get(slug);
    if (waiting !== undefined && now() < waiting.until) {
      markWaiting(slug, 'pending');
      return undefined;
    }
    try {
      const pull = await deps.openPull(slug);
      if (pull === undefined) waitForPull(slug, 'pending');
      else pullWait.delete(slug);
      return pull;
    } catch (err) {
      if (err instanceof HostRateLimitError) throw err;
      log.warn({ err, draft: slug }, '[gitquire-reviews] no pull request for the draft yet');
      waitForPull(slug, isNoCommits(err) ? 'pending' : 'failed');
      return undefined;
    }
  }

  async function syncDraft(slug: string): Promise<void> {
    const draft = deps.drafts.get(slug);
    if (draft === undefined || !isOpen(draft)) return;
    remap(draft);
    if (api === undefined) return;
    if (now() < pausedUntil) {
      schedule(slug, pausedUntil - now());
      return;
    }
    try {
      let pull = draft.pull;
      const opened = pull === undefined;
      if (pull === undefined) {
        if (!needsPull(slug)) return;
        pull = await openPull(slug);
        if (pull === undefined) return;
      }
      const ctx: RunContext = {
        draft: { ...draft, pull },
        pull,
        api,
        pushed: false,
        failed: false,
      };
      if (!opened && hasUnlinked(slug)) await importHost(ctx, true);
      for (const thread of store.threadsOf(slug)) await pushThread(ctx, thread.id);
      await pushDeletions(ctx);
      await pushVerdicts(ctx);
      await importHost(ctx);
      if (ctx.failed) retryLater(slug);
      else attempts.delete(slug);
    } catch (err) {
      if (err instanceof HostRateLimitError) {
        pausedUntil = Math.max(pausedUntil, err.untilMs);
        log.warn({ draft: slug, until: err.untilMs }, '[gitquire-reviews] host rate limit');
      } else {
        log.warn({ err, draft: slug }, '[gitquire-reviews] could not sync review threads');
      }
      markWaiting(slug, 'failed');
      retryLater(slug);
    }
  }

  function run(slug: string): Promise<void> {
    const current = running.get(slug);
    if (current !== undefined) {
      again.add(slug);
      return current;
    }
    const work = (async () => {
      do {
        again.delete(slug);
        try {
          await syncDraft(slug);
        } catch (err) {
          log.warn({ err, draft: slug }, '[gitquire-reviews] review sync failed');
        }
      } while (again.has(slug) && !stopped);
    })().finally(() => running.delete(slug));
    running.set(slug, work);
    return work;
  }

  return {
    mirrored: api !== undefined,
    nudge: (slug) => {
      pullWait.delete(slug);
      schedule(slug, debounceMs);
    },
    run,
    follow: async () => {
      for (const slug of deps.openSlugs()) {
        if (stopped) return;
        await run(slug);
      }
    },
    hostVerdicts: (slug) => syncStore.draft(slug).hostVerdicts,
    stop: () => {
      stopped = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
