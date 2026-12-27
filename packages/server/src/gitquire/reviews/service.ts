import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { splitNulSeparatedPaths } from '../../git-paths.ts';
import type { GateLogger, SessionUser } from '../access-gate.ts';
import { headSha as gitHead } from '../drafts/git-ops.ts';
import { type DraftRecord, isOpen, isPagePath } from '../drafts/model.ts';
import { isMarkdownPage, type TextSpan } from '../drafts/page-edit.ts';
import { DraftError, type DraftService } from '../drafts/service.ts';
import { hostNames } from '../host/names.ts';
import type { Mention } from '../mentions.ts';
import type { RunGit } from '../repo-bootstrap.ts';
import { suggestionInPlace } from './anchors.ts';
import {
  type AnchorInput,
  newId,
  type ReviewComment,
  type ReviewOverview,
  type ReviewState,
  type ReviewThread,
  type StoredReviewComment,
  type StoredReviewThread,
  type SuggestionDecision,
  type Verdict,
  type VerdictKind,
} from './model.ts';
import { reviewActivityMentions } from './notifications.ts';
import { type ReviewStore, ReviewStoreFullError } from './store.ts';
import type { HostVerdictRecord } from './sync-store.ts';

export interface ReviewMirror {
  readonly mirrored: boolean;
  nudge: (slug: string) => void;
  hostVerdicts: (slug: string) => HostVerdictRecord[];
}

const COMMIT_SHA_RE = /^[0-9a-f]{40,64}$/;

export interface ReviewActor {
  user: SessionUser;
  agent: boolean;
}

export interface NewThread {
  path: string;
  anchor: AnchorInput;
  body: string;
  suggestion?: { replace: string };
}

export interface ViewedState {
  viewed: Record<string, string>;
  changedSinceViewed: string[];
}

export interface ReviewServiceDeps {
  drafts: DraftService;
  store: ReviewStore;
  draftDir: (slug: string) => string;
  runGit: RunGit;
  log: GateLogger;
  allDrafts?: () => readonly DraftRecord[];
  idPrefix?: () => string;
  now?: () => Date;
  mirror?: ReviewMirror;
}

export interface ReviewService {
  state: (slug: string, user: SessionUser) => ReviewState;
  createThread: (slug: string, actor: ReviewActor, input: NewThread) => ReviewThread;
  reply: (slug: string, id: string, actor: ReviewActor, body: string) => ReviewThread;
  editComment: (
    slug: string,
    id: string,
    commentId: string,
    actor: ReviewActor,
    body: string,
  ) => ReviewThread;
  deleteComment: (slug: string, id: string, commentId: string, actor: ReviewActor) => void;
  resolve: (slug: string, id: string, actor: ReviewActor, resolved: boolean) => ReviewThread;
  decideSuggestion: (
    slug: string,
    id: string,
    actor: ReviewActor,
    decision: SuggestionDecision,
  ) => Promise<ReviewThread>;
  verdict: (
    slug: string,
    actor: ReviewActor,
    verdict: VerdictKind,
    note: string,
  ) => { draft: DraftRecord; verdicts: Verdict[] };
  verdicts: (draft: DraftRecord) => Verdict[];
  setViewed: (slug: string, actor: ReviewActor, path: string, viewed: boolean) => ViewedState;
  headSha: (draft: DraftRecord) => string;
  overview: (draft: DraftRecord, user: SessionUser) => ReviewOverview;
  mentions: () => Mention[];
}

const MAX_THREADS_PER_DRAFT = 1000;
const MAX_COMMENTS_PER_THREAD = 500;
const CHANGE_CACHE_SIZE = 500;

function personKey(user: SessionUser): string {
  return String(user.id);
}

export function locatePassage(
  text: string,
  anchor: Pick<AnchorInput, 'quote' | 'prefix' | 'suffix'>,
): TextSpan | undefined {
  const { quote, prefix, suffix } = anchor;
  if (quote === '') return undefined;
  const spans: TextSpan[] = [];
  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) {
    spans.push({ start: at, end: at + quote.length });
  }
  if (spans.length === 1) return spans[0];
  const fitting = spans.filter(
    (span) => text.slice(0, span.start).endsWith(prefix) && text.slice(span.end).startsWith(suffix),
  );
  return fitting.length === 1 ? fitting[0] : undefined;
}

function invalidSuggestion(message: string): never {
  throw new DraftError(400, 'invalid-suggestion', message);
}

export function createReviewService(deps: ReviewServiceDeps): ReviewService {
  const { drafts, store, runGit } = deps;
  const now = deps.now ?? (() => new Date());
  const changeCache = new Map<string, Set<string> | null>();
  const deciding = new Set<string>();
  const mirror = deps.mirror;

  function changed(slug: string): void {
    mirror?.nudge(slug);
  }

  function waitForHost(thread: StoredReviewThread): void {
    if (thread.host !== undefined) thread.host.synced = 'pending';
  }

  function stamp(): string {
    return now().toISOString();
  }

  function put(
    thread: StoredReviewThread,
    added?: { comment: StoredReviewComment; by: SessionUser },
  ): void {
    try {
      store.putThread(
        thread,
        added === undefined ? undefined : { commentId: added.comment.id, personId: added.by.id },
      );
    } catch (err) {
      if (err instanceof ReviewStoreFullError) {
        throw new DraftError(507, 'reviews-full', 'There is no room for more review comments.');
      }
      throw err;
    }
  }

  function refuseAgent(actor: ReviewActor, what: string): void {
    if (actor.agent) {
      throw new DraftError(403, 'agents-not-allowed', `Assistants cannot ${what}.`);
    }
  }

  function present(thread: StoredReviewThread, user: SessionUser): ReviewThread {
    return {
      ...thread,
      comments: thread.comments.map(
        (comment): ReviewComment => ({
          ...comment,
          mine: comment.origin === 'gitquire' && store.authorOf(comment.id) === user.id,
        }),
      ),
    };
  }

  function anyDraft(slug: string): DraftRecord {
    const draft = drafts.get(slug);
    if (draft === undefined) {
      throw new DraftError(404, 'draft-not-found', 'There is no such draft.');
    }
    return draft;
  }

  function gitDir(slug: string): string | undefined {
    const dir = deps.draftDir(slug);
    return existsSync(join(dir, '.git')) ? dir : undefined;
  }

  function headSha(draft: DraftRecord): string {
    const dir = isOpen(draft) ? gitDir(draft.slug) : undefined;
    if (dir !== undefined) {
      try {
        const sha = gitHead(runGit, dir);
        store.rememberHead(draft.slug, sha);
        return sha;
      } catch (err) {
        deps.log.warn({ err, draft: draft.slug }, '[gitquire-reviews] could not read the head');
      }
    }
    return store.lastHead(draft.slug) ?? draft.baseSha;
  }

  function changedBetween(slug: string, from: string, to: string): Set<string> | null {
    const dir = gitDir(slug);
    if (dir === undefined || !COMMIT_SHA_RE.test(from) || !COMMIT_SHA_RE.test(to)) return null;
    const key = `${dir}\0${from}\0${to}`;
    const cached = changeCache.get(key);
    if (cached !== undefined) return cached;
    let result: Set<string> | null;
    try {
      result = new Set(
        splitNulSeparatedPaths(
          runGit(['diff', '-z', '--name-only', '--no-renames', from, to], dir),
        ),
      );
    } catch {
      result = null;
    }
    if (changeCache.size >= CHANGE_CACHE_SIZE) {
      const oldest = changeCache.keys().next().value;
      if (oldest !== undefined) changeCache.delete(oldest);
    }
    changeCache.set(key, result);
    return result;
  }

  function pageChanged(slug: string, from: string, to: string, path: string): boolean {
    if (from === to) return false;
    const changed = changedBetween(slug, from, to);
    return changed === null ? true : changed.has(path);
  }

  function changedPagePaths(draft: DraftRecord): string[] {
    if (!isOpen(draft)) return [];
    return drafts.summary(draft).pages.map((page) => page.path);
  }

  function verdicts(draft: DraftRecord): Verdict[] {
    const head = headSha(draft);
    const pages = changedPagePaths(draft);
    const host = (mirror?.hostVerdicts(draft.slug) ?? []).map((review) => ({
      ...review,
      source: 'host' as const,
    }));
    const local = draft.reviews.map((review) => ({ ...review, source: 'gitquire' as const }));
    const latest = new Map<string, (typeof local)[number] | (typeof host)[number]>();
    for (const review of [...local, ...host]) {
      const key = review.login.toLowerCase();
      const before = latest.get(key);
      if (before === undefined || (Date.parse(before.at) || 0) <= (Date.parse(review.at) || 0)) {
        latest.set(key, review);
      }
    }
    return [...latest.values()].map((review): Verdict => {
      const atSha = review.atSha;
      let stale = false;
      if (atSha !== undefined && atSha !== head) {
        const changed = changedBetween(draft.slug, atSha, head);
        stale = changed === null || !isOpen(draft) || pages.some((path) => changed.has(path));
      }
      return {
        login: review.login,
        ...(review.name ? { name: review.name } : {}),
        verdict: review.verdict,
        note: review.note,
        at: review.at,
        ...(atSha === undefined ? {} : { atSha }),
        source: review.source,
        stale,
      };
    });
  }

  function viewedState(draft: DraftRecord, user: SessionUser): ViewedState {
    const viewed = store.viewedBy(draft.slug, personKey(user));
    const pages = new Set(changedPagePaths(draft));
    const head = headSha(draft);
    const changedSinceViewed = Object.entries(viewed)
      .filter(([path, sha]) => pages.has(path) && pageChanged(draft.slug, sha, head, path))
      .map(([path]) => path)
      .sort();
    return { viewed, changedSinceViewed };
  }

  function state(slug: string, user: SessionUser): ReviewState {
    const draft = anyDraft(slug);
    return {
      slug,
      headSha: headSha(draft),
      threads: store.threadsOf(slug).map((thread) => present(thread, user)),
      verdicts: verdicts(draft),
      ...viewedState(draft, user),
    };
  }

  function requireChangedPage(draft: DraftRecord, path: string): void {
    if (!isPagePath(path) || !changedPagePaths(draft).includes(path)) {
      throw new DraftError(400, 'invalid-path', 'Choose a page this draft changes.');
    }
  }

  function commentBy(actor: ReviewActor, body: string): StoredReviewComment {
    const { user } = actor;
    return {
      id: newId('rc', store.hasCommentId),
      login: user.login,
      ...(user.name && user.name !== user.login ? { name: user.name } : {}),
      at: stamp(),
      body,
      origin: 'gitquire',
      ...(actor.agent ? { agent: true } : {}),
    };
  }

  function openThread(slug: string, id: string): StoredReviewThread {
    drafts.requireOpen(slug);
    const thread = store.thread(slug, id);
    if (thread === undefined) {
      throw new DraftError(404, 'thread-not-found', 'There is no such review thread.');
    }
    return thread;
  }

  function ownComment(thread: StoredReviewThread, commentId: string, actor: ReviewActor): number {
    const index = thread.comments.findIndex((comment) => comment.id === commentId);
    const comment = thread.comments[index];
    if (comment === undefined) {
      throw new DraftError(404, 'comment-not-found', 'There is no such comment.');
    }
    if (comment.origin !== 'gitquire' || store.authorOf(commentId) !== actor.user.id) {
      throw new DraftError(403, 'not-your-comment', 'You can only change your own comments.');
    }
    if (actor.agent && comment.agent !== true) {
      throw new DraftError(
        403,
        'agents-not-allowed',
        'Assistants can only change comments an assistant wrote.',
      );
    }
    return index;
  }

  function createThread(slug: string, actor: ReviewActor, input: NewThread): ReviewThread {
    const draft = drafts.requireOpen(slug);
    requireChangedPage(draft, input.path);
    if (store.threadsOf(slug).length >= MAX_THREADS_PER_DRAFT) {
      throw new DraftError(409, 'too-many-threads', 'This draft has too many review threads.');
    }
    if (input.suggestion !== undefined) {
      if (input.anchor.side !== 'new') {
        invalidSuggestion('Suggest a change on the new text of the page.');
      }
      if (!isMarkdownPage(input.path)) invalidSuggestion('Suggestions work on pages only.');
      if (input.anchor.quote.trim() === '') invalidSuggestion('Select the words to change.');
      if (input.suggestion.replace === input.anchor.quote) {
        invalidSuggestion('The suggestion is the same as the current text.');
      }
    }
    const comment = commentBy(actor, input.body);
    const thread: StoredReviewThread = {
      id: newId('r', store.hasThreadId),
      draft: slug,
      path: input.path,
      anchor: { ...input.anchor, atSha: headSha(draft) },
      ...(input.suggestion === undefined
        ? {}
        : { suggestion: { replace: input.suggestion.replace, status: 'open' as const } }),
      comments: [comment],
      ...(mirror?.mirrored
        ? { host: { threadId: '', pull: draft.pull ?? 0, synced: 'pending' as const } }
        : {}),
    };
    put(thread, { comment, by: actor.user });
    changed(slug);
    return present(thread, actor.user);
  }

  function reply(slug: string, id: string, actor: ReviewActor, body: string): ReviewThread {
    const thread = openThread(slug, id);
    if (thread.comments.length >= MAX_COMMENTS_PER_THREAD) {
      throw new DraftError(409, 'too-many-comments', 'This thread has too many comments.');
    }
    const comment = commentBy(actor, body);
    thread.comments.push(comment);
    waitForHost(thread);
    put(thread, { comment, by: actor.user });
    changed(slug);
    return present(thread, actor.user);
  }

  function editComment(
    slug: string,
    id: string,
    commentId: string,
    actor: ReviewActor,
    body: string,
  ): ReviewThread {
    const thread = openThread(slug, id);
    const index = ownComment(thread, commentId, actor);
    const comment = thread.comments[index] as StoredReviewComment;
    thread.comments[index] = { ...comment, body, editedAt: stamp() };
    waitForHost(thread);
    put(thread);
    changed(slug);
    return present(thread, actor.user);
  }

  function deleteComment(slug: string, id: string, commentId: string, actor: ReviewActor): void {
    const thread = openThread(slug, id);
    const index = ownComment(thread, commentId, actor);
    thread.comments.splice(index, 1);
    if (thread.comments.length === 0) store.deleteThread(slug, id);
    else {
      waitForHost(thread);
      put(thread);
    }
    changed(slug);
  }

  function resolve(slug: string, id: string, actor: ReviewActor, resolved: boolean): ReviewThread {
    refuseAgent(actor, 'resolve review threads');
    const thread = openThread(slug, id);
    if (resolved) thread.resolved = { by: actor.user.login, at: stamp() };
    else delete thread.resolved;
    waitForHost(thread);
    put(thread);
    changed(slug);
    return present(thread, actor.user);
  }

  function suggesterOf(thread: StoredReviewThread, actor: ReviewActor): SessionUser | undefined {
    const first = thread.comments[0];
    if (first === undefined || first.origin !== 'gitquire') return undefined;
    const id = store.authorOf(first.id);
    if (id === undefined || id === actor.user.id) return undefined;
    return { id, login: first.login, name: first.name ?? first.login, avatarUrl: '' };
  }

  async function applySuggestion(thread: StoredReviewThread, actor: ReviewActor): Promise<void> {
    const suggestion = thread.suggestion as NonNullable<StoredReviewThread['suggestion']>;
    const outdated = () =>
      new DraftError(
        409,
        'suggestion-outdated',
        'The passage changed since the suggestion was made, so it cannot be applied.',
      );
    if (thread.anchor.side !== 'new') throw outdated();
    const coAuthor = suggesterOf(thread, actor);
    const by = thread.comments[0]?.login;
    let seen: string | undefined;
    const outcome = await drafts.replaceInPage(thread.draft, {
      path: thread.path,
      by: actor.user,
      ...(coAuthor === undefined ? {} : { coAuthor }),
      locate: (text) => {
        seen = text;
        return locatePassage(text, thread.anchor);
      },
      replace: suggestion.replace,
      summary: `Accept ${by === undefined ? 'a' : `@${by}'s`} suggestion on ${thread.path}`,
    });
    if (outcome.kind === 'outdated') {
      if (seen !== undefined && suggestionInPlace(seen, thread.anchor, suggestion.replace)) return;
      throw outdated();
    }
    if (outcome.kind === 'failed') {
      throw new DraftError(409, 'suggestion-failed', outcome.message);
    }
  }

  async function decideSuggestion(
    slug: string,
    id: string,
    actor: ReviewActor,
    decision: SuggestionDecision,
  ): Promise<ReviewThread> {
    refuseAgent(actor, 'accept or reject suggestions');
    const thread = openThread(slug, id);
    const suggestion = thread.suggestion;
    if (suggestion === undefined) {
      throw new DraftError(404, 'no-suggestion', 'This thread does not suggest a change.');
    }
    if (suggestion.status !== 'open') {
      throw new DraftError(
        409,
        'suggestion-decided',
        `The suggestion was already ${suggestion.status}.`,
      );
    }
    const key = `${slug}\0${id}`;
    if (deciding.has(key)) {
      throw new DraftError(409, 'suggestion-busy', 'Someone is deciding on this suggestion.');
    }
    deciding.add(key);
    try {
      if (decision === 'accept') await applySuggestion(thread, actor);
      const current = store.thread(slug, id) ?? thread;
      const at = stamp();
      current.suggestion = {
        ...(current.suggestion ?? suggestion),
        status: decision === 'accept' ? 'accepted' : 'rejected',
        decidedBy: actor.user.login,
        decidedAt: at,
      };
      current.resolved = { by: actor.user.login, at };
      waitForHost(current);
      put(current);
      changed(slug);
      return present(current, actor.user);
    } finally {
      deciding.delete(key);
    }
  }

  function verdict(
    slug: string,
    actor: ReviewActor,
    kind: VerdictKind,
    note: string,
  ): { draft: DraftRecord; verdicts: Verdict[] } {
    refuseAgent(actor, 'approve or ask for changes');
    const draft = drafts.review(slug, actor.user, kind, note, headSha(drafts.requireOpen(slug)));
    changed(slug);
    return { draft, verdicts: verdicts(draft) };
  }

  function setViewed(slug: string, actor: ReviewActor, path: string, viewed: boolean): ViewedState {
    refuseAgent(actor, 'mark pages as viewed');
    const draft = drafts.requireOpen(slug);
    if (viewed) requireChangedPage(draft, path);
    else if (!isPagePath(path)) throw new DraftError(400, 'invalid-path', 'Choose a page.');
    store.setViewed(slug, personKey(actor.user), path, viewed ? headSha(draft) : undefined);
    return viewedState(draft, actor.user);
  }

  function overview(draft: DraftRecord, user: SessionUser): ReviewOverview {
    const all = isOpen(draft) ? verdicts(draft) : [];
    const me = user.login.toLowerCase();
    const mine = all.find((entry) => entry.login.toLowerCase() === me);
    const asked = draft.requests
      .filter((request) => request.logins.some((login) => login.toLowerCase() === me))
      .map((request) => request.at)
      .sort()
      .at(-1);
    const requested =
      draft.status === 'review' &&
      draft.author.id !== user.id &&
      asked !== undefined &&
      (mine === undefined || mine.at < asked);
    return {
      approvals: all.filter((entry) => entry.verdict === 'approved' && !entry.stale).length,
      staleApprovals: all.filter((entry) => entry.verdict === 'approved' && entry.stale).length,
      changes: all.filter((entry) => entry.verdict === 'changes').length,
      openThreads: store
        .allThreads()
        .filter((thread) => thread.draft === draft.slug && thread.resolved === undefined).length,
      requested,
    };
  }

  function mentions(): Mention[] {
    if (deps.allDrafts === undefined) return [];
    return reviewActivityMentions({
      drafts: deps.allDrafts(),
      threads: store.allThreads(),
      authorOf: store.authorOf,
      idPrefix: (deps.idPrefix ?? (() => hostNames().idPrefix))(),
    });
  }

  return {
    overview,
    mentions,
    state,
    createThread,
    reply,
    editComment,
    deleteComment,
    resolve,
    decideSuggestion,
    verdict,
    verdicts,
    setViewed,
    headSha,
  };
}
