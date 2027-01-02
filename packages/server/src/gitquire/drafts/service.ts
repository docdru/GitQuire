import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathspecArgs } from '@gitquire/core';
import { splitNulSeparatedPaths } from '../../git-paths.ts';
import type { GateLogger, SessionUser } from '../access-gate.ts';
import { noreplyEmail, principalFromUser } from '../access-gate.ts';
import { hostNames } from '../host/names.ts';
import type { Mention } from '../mentions.ts';
import { withCoAuthorTrailers } from '../principal-directory.ts';
import type { RunGit } from '../repo-bootstrap.ts';
import { assistantDraftTitle, isNamedByChanges, titleFromChanges } from './draft-title.ts';
import {
  changedPages,
  commitPage,
  commitPending,
  commitsTouching,
  type FileConflict,
  fetchBranch,
  fileAt,
  type GitIdentity,
  headSha,
  isLinked,
  mergeBase,
  pushBranch,
  workingFile,
  writeWorkingFile,
} from './git-ops.ts';
import type { DraftInstances } from './instances.ts';
import {
  type ChangedPage,
  DRAFT_BRANCH_PREFIX,
  type DraftPerson,
  type DraftRecord,
  isOpen,
  isPagePath,
  proposalNumber,
  uniqueSlug,
} from './model.ts';
import {
  applySpan,
  type InstanceRequest,
  type PageEditOutcome,
  type PageReplacement,
  replaceThroughInstance,
} from './page-edit.ts';
import type { DraftRemote } from './remote.ts';
import { reviewMentionsOf } from './review-mentions.ts';
import type { AgentMode, DraftStore } from './store.ts';

type Env = Readonly<Record<string, string>>;

export class DraftError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface DraftServiceDeps {
  projectDir: string;
  store: DraftStore;
  instances: DraftInstances;
  remote: DraftRemote;
  runGit: RunGit;
  authEnv: () => Env;
  beforeRemote?: () => Promise<void>;
  baseBranch: () => Promise<string>;
  log: GateLogger;
  now?: () => Date;
  onPublished?: () => void;
  onLiveFilesChanged?: () => void;
  instanceRequest?: InstanceRequest;
}

export interface DraftSummary {
  slug: string;
  branch: string;
  title: string;
  status: DraftRecord['status'];
  author: DraftPerson;
  createdAt: string;
  updatedAt: string;
  base: string;
  pullUrl: string | null;
  reviews: DraftRecord['reviews'];
  requests: DraftRecord['requests'];
  pages: ChangedPage[];
  agent: boolean;
  closedAt: string | null;
  closedBy: DraftPerson | null;
  folderLeft?: boolean;
}

export interface PageChange extends ChangedPage {
  before: string | null;
  after: string | null;
}

export interface AdoptInput {
  slug: string;
  pull: number;
  branch: string;
  fork: boolean;
  title: string;
  base: string;
  baseSha: string;
  author: DraftPerson;
  reviews: DraftRecord['reviews'];
  requests: DraftRecord['requests'];
}

interface LiveDrift {
  behind: number;
  pages: string[];
}

type UpdateResult =
  | { kind: 'up-to-date' | 'updated' }
  | { kind: 'conflicts'; files: FileConflict[] };

const MAX_CHANGE_BYTES = 200_000;
const PAGES_CACHE_MS = 15_000;
const RETRO_WINDOW_MS = 12 * 60 * 60 * 1000;
const CLOSED_KEEP = 50;

function personOf(user: SessionUser): DraftPerson {
  return { id: user.id, login: user.login, ...(user.name ? { name: user.name } : {}) };
}

function formerAssistantDraftTitle(person: DraftPerson): string {
  return `Claude's changes for ${person.name || person.login}`;
}

function identityOf(user: SessionUser): GitIdentity {
  return { name: user.name || user.login, email: noreplyEmail(user) };
}

function clipText(text: string | null): string | null {
  if (text === null) return null;
  return text.length > MAX_CHANGE_BYTES ? `${text.slice(0, MAX_CHANGE_BYTES)}\n…` : text;
}

export interface DraftService {
  list: () => DraftSummary[];
  summary: (draft: DraftRecord) => DraftSummary;
  get: (slug: string) => DraftRecord | undefined;
  requireOpen: (slug: string) => DraftRecord;
  isClosing: (slug: string) => boolean;
  create: (
    user: SessionUser,
    title: string,
    options?: { agentFor?: number },
  ) => Promise<DraftRecord>;
  rename: (slug: string, title: string) => DraftRecord;
  changes: (slug: string) => PageChange[];
  drift: (slug: string) => LiveDrift;
  markReady: (
    slug: string,
    user: SessionUser,
    logins: string[],
    note: string,
  ) => Promise<DraftRecord>;
  markDraft: (slug: string) => DraftRecord;
  askAgain: (slug: string, user: SessionUser, logins: string[], note: string) => DraftRecord;
  review: (
    slug: string,
    user: SessionUser,
    verdict: 'approved' | 'changes' | 'comment',
    note: string,
    atSha?: string,
  ) => DraftRecord;
  publish: (
    slug: string,
    user: SessionUser,
    beforePublish?: (draft: DraftRecord) => void,
  ) => Promise<DraftRecord>;
  discard: (slug: string, user: SessionUser) => Promise<DraftRecord>;
  update: (
    slug: string,
    user: SessionUser,
    resolved?: Record<string, string>,
  ) => Promise<UpdateResult>;
  moveRecentEdits: (user: SessionUser, path: string, title: string) => Promise<DraftRecord>;
  replaceInPage: (slug: string, edit: PageReplacement) => Promise<PageEditOutcome>;
  agentDraft: (user: SessionUser) => Promise<DraftRecord>;
  agentMode: (userId: number) => AgentMode;
  setAgentMode: (userId: number, mode: AgentMode) => void;
  reviewMentions: () => Mention[];
  followRemote: () => Promise<void>;
  removeLeftFolders: () => Promise<void>;
  ensurePull: (slug: string) => Promise<number | undefined>;
  pushDraft: (slug: string) => Promise<void>;
  adopt: (input: AdoptInput) => Promise<DraftRecord>;
}

export function createDraftService(deps: DraftServiceDeps): DraftService {
  const now = deps.now ?? (() => new Date());
  const { store, instances, remote, runGit } = deps;
  const pageCache = new Map<string, { at: number; pages: ChangedPage[] }>();
  const closing = new Set<string>();

  for (const draft of store.all()) {
    const formerTitle = formerAssistantDraftTitle(draft.author);
    if (draft.agentFor === undefined || !isOpen(draft) || draft.title !== formerTitle) continue;
    store.put({ ...draft, title: assistantDraftTitle(draft.author) });
  }

  async function whileClosing<T>(slug: string, work: () => Promise<T>): Promise<T> {
    closing.add(slug);
    try {
      return await work();
    } finally {
      closing.delete(slug);
    }
  }

  function stamp(): string {
    return now().toISOString();
  }

  function pagesOf(draft: DraftRecord): ChangedPage[] {
    if (!isOpen(draft)) return [];
    const cached = pageCache.get(draft.slug);
    if (cached !== undefined && now().getTime() - cached.at < PAGES_CACHE_MS) return cached.pages;
    const dir = instances.dir(draft.slug);
    let pages: ChangedPage[] = [];
    if (existsSync(join(dir, '.git'))) {
      try {
        pages = changedPages(runGit, dir, draft.baseSha);
      } catch (err) {
        deps.log.warn({ err, draft: draft.slug }, '[gitquire-drafts] could not list changed pages');
      }
    }
    pageCache.set(draft.slug, { at: now().getTime(), pages });
    return pages;
  }

  function summary(draft: DraftRecord): DraftSummary {
    nameAfterChanges(draft);
    return {
      slug: draft.slug,
      branch: draft.branch,
      title: draft.title,
      status: draft.status,
      author: draft.author,
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
      base: draft.base,
      pullUrl: remote.pullUrl(draft) ?? null,
      reviews: draft.reviews,
      requests: draft.requests,
      pages: pagesOf(draft),
      agent: draft.agentFor !== undefined,
      closedAt: draft.closedAt ?? null,
      closedBy: draft.closedBy ?? null,
      ...(draft.folderLeft === true ? { folderLeft: true } : {}),
    };
  }

  function list(): DraftSummary[] {
    const all = store.all();
    const open = all.filter(isOpen);
    const closed = all
      .filter((draft) => !isOpen(draft))
      .sort((a, b) => ((a.closedAt ?? '') < (b.closedAt ?? '') ? 1 : -1))
      .slice(0, CLOSED_KEEP);
    return [...open, ...closed].map(summary);
  }

  function requireOpen(slug: string): DraftRecord {
    const draft = store.get(slug);
    if (draft === undefined)
      throw new DraftError(404, 'draft-not-found', 'There is no such draft.');
    if (!isOpen(draft)) {
      throw new DraftError(409, 'draft-closed', `"${draft.title}" was already ${draft.status}.`);
    }
    return draft;
  }

  function save(draft: DraftRecord): DraftRecord {
    draft.updatedAt = stamp();
    store.put(draft);
    pageCache.delete(draft.slug);
    return draft;
  }

  async function create(
    user: SessionUser,
    title: string,
    options: { agentFor?: number } = {},
  ): Promise<DraftRecord> {
    const base = await deps.baseBranch();
    const baseSha = await remote.headSha(base);
    if (baseSha === undefined) {
      throw new DraftError(
        409,
        'no-base',
        `The branch ${base} does not exist yet. Wait for the first sync.`,
      );
    }
    const taken = new Set(store.all().map((draft) => draft.slug));
    const slug = uniqueSlug(
      title,
      (candidate) => taken.has(candidate) || proposalNumber(candidate) !== undefined,
    );
    const branch = `${DRAFT_BRANCH_PREFIX}${slug}`;
    if ((await remote.headSha(branch)) !== undefined) {
      throw new DraftError(409, 'branch-exists', `A branch named ${branch} already exists.`);
    }
    await remote.createBranch(branch, baseSha);
    const at = stamp();
    const draft: DraftRecord = {
      slug,
      branch,
      title,
      base,
      baseSha,
      author: personOf(user),
      createdAt: at,
      updatedAt: at,
      status: 'draft',
      reviews: [],
      requests: [],
      ...(options.agentFor === undefined
        ? {}
        : { agentFor: options.agentFor, titleFrom: 'changes' as const }),
    };
    store.put(draft);
    deps.log.info({ draft: slug, by: user.login }, '[gitquire-drafts] created a draft');
    return draft;
  }

  function rename(slug: string, title: string): DraftRecord {
    const draft = requireOpen(slug);
    draft.title = title;
    draft.titleFrom = 'person';
    return save(draft);
  }

  function nameAfterChanges(draft: DraftRecord): void {
    if (!isOpen(draft) || !isNamedByChanges(draft)) return;
    const title = titleFromChanges(pagesOf(draft));
    if (title === undefined || title === draft.title) return;
    draft.title = title;
    draft.titleFrom = 'changes';
    const stored = store.get(draft.slug);
    if (stored !== undefined) store.put({ ...stored, title, titleFrom: 'changes' });
  }

  function changes(slug: string): PageChange[] {
    const draft = requireOpen(slug);
    const dir = instances.dir(slug);
    if (!existsSync(join(dir, '.git'))) return [];
    return changedPages(runGit, dir, draft.baseSha).map((page) => ({
      ...page,
      before: clipText(
        page.change === 'added' ? null : fileAt(runGit, dir, draft.baseSha, page.path),
      ),
      after: clipText(page.change === 'deleted' ? null : workingFile(dir, page.path)),
    }));
  }

  function drift(slug: string): LiveDrift {
    const draft = requireOpen(slug);
    try {
      const live = headSha(runGit, deps.projectDir);
      if (live === draft.baseSha) return { behind: 0, pages: [] };
      const behind = Number(
        runGit(['rev-list', '--count', `${draft.baseSha}..${live}`], deps.projectDir).trim(),
      );
      const pages = splitNulSeparatedPaths(
        runGit(['diff', '-z', '--name-only', '--no-renames', draft.baseSha, live], deps.projectDir),
      ).filter(isPagePath);
      return { behind: Number.isFinite(behind) ? behind : 0, pages };
    } catch {
      return { behind: 0, pages: [] };
    }
  }

  async function saveAndPush(draft: DraftRecord, who: GitIdentity): Promise<void> {
    await deps.beforeRemote?.();
    const dir = instances.dir(draft.slug);
    if (!existsSync(join(dir, '.git'))) return;
    await instances.halt(draft.slug);
    commitPending(runGit, dir, 'Save draft edits', who);
    pushBranch(runGit, dir, draft.branch, deps.authEnv());
    pageCache.delete(draft.slug);
    nameAfterChanges(draft);
  }

  async function markReady(
    slug: string,
    user: SessionUser,
    logins: string[],
    note: string,
  ): Promise<DraftRecord> {
    return instances.exclusive(slug, async () => {
      const draft = requireOpen(slug);
      if (!changesExist(draft)) {
        throw new DraftError(409, 'no-changes', 'Nothing has changed in this draft yet.');
      }
      await saveAndPush(draft, identityOf(user));
      const body = `Draft "${draft.title}" from GitQuire, started by @${draft.author.login}.${note.trim() === '' ? '' : `\n\n${note.trim()}`}`;
      try {
        const pull = await remote.openReview(draft, body);
        if (pull !== undefined) draft.pull = pull;
      } catch (err) {
        deps.log.warn({ err, draft: slug }, '[gitquire-drafts] could not open the pull request');
      }
      draft.status = 'review';
      const unique = [...new Set(logins.map((login) => login.toLowerCase()))].filter(
        (login) => login !== user.login.toLowerCase(),
      );
      if (unique.length > 0 || note.trim() !== '') {
        draft.requests = [
          ...draft.requests,
          { id: randomUUID(), by: personOf(user), logins: unique, note: note.trim(), at: stamp() },
        ];
      }
      return save(draft);
    });
  }

  function changesExist(draft: DraftRecord): boolean {
    pageCache.delete(draft.slug);
    return pagesOf(draft).length > 0;
  }

  function markDraft(slug: string): DraftRecord {
    const draft = requireOpen(slug);
    draft.status = 'draft';
    return save(draft);
  }

  function askAgain(slug: string, user: SessionUser, logins: string[], note: string): DraftRecord {
    const draft = requireOpen(slug);
    if (draft.author.id !== user.id) {
      throw new DraftError(
        403,
        'not-your-draft',
        'Only the author can ask reviewers to look again.',
      );
    }
    if (draft.status !== 'review') {
      throw new DraftError(409, 'not-in-review', 'Mark the draft ready for review first.');
    }
    const unique = [...new Set(logins.map((login) => login.toLowerCase()))].filter(
      (login) => login !== user.login.toLowerCase(),
    );
    if (unique.length === 0) {
      throw new DraftError(400, 'invalid-logins', 'Choose who should look again.');
    }
    draft.requests = [
      ...draft.requests,
      {
        id: randomUUID(),
        by: personOf(user),
        logins: unique,
        note: note.trim(),
        at: stamp(),
        again: true,
      },
    ];
    return save(draft);
  }

  function review(
    slug: string,
    user: SessionUser,
    verdict: 'approved' | 'changes' | 'comment',
    note: string,
    atSha?: string,
  ): DraftRecord {
    const draft = requireOpen(slug);
    if (draft.author.id === user.id) {
      throw new DraftError(403, 'own-draft', 'You cannot give a verdict on your own draft.');
    }
    const login = user.login.toLowerCase();
    draft.reviews = [
      ...draft.reviews.filter((entry) => entry.login.toLowerCase() !== login),
      {
        login: user.login,
        ...(user.name ? { name: user.name } : {}),
        verdict,
        note: note.trim(),
        at: stamp(),
        ...(atSha === undefined ? {} : { atSha }),
      },
    ];
    return save(draft);
  }

  async function close(
    draft: DraftRecord,
    status: 'published' | 'discarded',
    by: DraftPerson | undefined,
  ): Promise<DraftRecord> {
    draft.status = status;
    draft.closedAt = stamp();
    if (by !== undefined) draft.closedBy = by;
    draft.folderLeft = true;
    save(draft);
    await removeFolder(draft);
    return draft;
  }

  async function removeFolder(draft: DraftRecord): Promise<void> {
    try {
      await instances.erase(draft.slug);
    } catch (err) {
      deps.log.warn(
        { err, draft: draft.slug },
        '[gitquire-drafts] could not remove the folder of a closed draft',
      );
      return;
    }
    delete draft.folderLeft;
    store.put(draft);
  }

  async function removeLeftFolders(): Promise<void> {
    for (const { slug } of store.all().filter((draft) => draft.folderLeft === true)) {
      await instances.exclusive(slug, async () => {
        const draft = store.get(slug);
        if (draft !== undefined && !isOpen(draft) && draft.folderLeft === true) {
          await removeFolder(draft);
        }
      });
    }
  }

  async function publish(
    slug: string,
    user: SessionUser,
    beforePublish?: (draft: DraftRecord) => void,
  ): Promise<DraftRecord> {
    return instances.exclusive(slug, async () => {
      const draft = requireOpen(slug);
      return whileClosing(slug, () => publishOpen(draft, user, beforePublish));
    });
  }

  async function publishOpen(
    draft: DraftRecord,
    user: SessionUser,
    beforePublish: ((draft: DraftRecord) => void) | undefined,
  ): Promise<DraftRecord> {
    const slug = draft.slug;
    const who = identityOf(user);
    await saveAndPush(draft, who);
    pageCache.delete(slug);
    beforePublish?.(draft);
    const pullBefore = draft.pull;
    const result = await remote.publish(draft, draft.title, who).catch((err: unknown) => {
      if (draft.pull !== pullBefore) save(draft);
      throw err;
    });
    if (!result.ok) {
      if (draft.pull !== pullBefore) save(draft);
      throw new DraftError(
        409,
        'conflict',
        'The live wiki changed in the same places. Update the draft first, then publish.',
      );
    }
    deps.log.info({ draft: slug, by: user.login, sha: result.sha }, '[gitquire-drafts] published');
    for (const err of result.cleanupErrors ?? []) {
      deps.log.warn(
        { err, draft: slug },
        '[gitquire-drafts] published, but could not clean up on the Git server',
      );
    }
    const closed = await close(draft, 'published', personOf(user));
    deps.onPublished?.();
    return closed;
  }

  async function discard(slug: string, user: SessionUser): Promise<DraftRecord> {
    return instances.exclusive(slug, async () => {
      const draft = requireOpen(slug);
      return whileClosing(slug, async () => {
        try {
          await remote.close(draft);
        } catch (err) {
          deps.log.warn(
            { err, draft: slug },
            '[gitquire-drafts] could not delete the draft branch',
          );
        }
        deps.log.info({ draft: slug, by: user.login }, '[gitquire-drafts] discarded');
        return close(draft, 'discarded', personOf(user));
      });
    });
  }

  async function update(
    slug: string,
    user: SessionUser,
    resolved?: Record<string, string>,
  ): Promise<UpdateResult> {
    await deps.beforeRemote?.();
    return instances.exclusive(slug, async () => {
      const draft = requireOpen(slug);
      const dir = instances.dir(slug);
      if (!existsSync(join(dir, '.git'))) {
        throw new DraftError(409, 'draft-not-ready', 'Open the draft once before updating it.');
      }
      const who = identityOf(user);
      await instances.halt(slug);
      commitPending(runGit, dir, 'Save draft edits', who);
      const liveSha = fetchBranch(runGit, dir, draft.base, deps.authEnv());
      const outcome = mergeBase(runGit, dir, draft.base, who, resolved);
      if (outcome.kind === 'conflicts') return outcome;
      if (outcome.kind === 'merged') pushBranch(runGit, dir, draft.branch, deps.authEnv());
      draft.baseSha = liveSha;
      save(draft);
      return { kind: outcome.kind === 'merged' ? 'updated' : 'up-to-date' };
    });
  }

  async function moveRecentEdits(
    user: SessionUser,
    path: string,
    title: string,
  ): Promise<DraftRecord> {
    if (!isPagePath(path) || isLinked(deps.projectDir, path)) {
      throw new DraftError(400, 'invalid-path', 'Choose a page.');
    }
    await deps.beforeRemote?.();
    const live = deps.projectDir;
    const mine = noreplyEmail(user).toLowerCase();
    const commits = commitsTouching(runGit, live, path);
    const dirty = runGit(['status', '--porcelain', ...pathspecArgs([path])], live).trim() !== '';
    const cutoff = now().getTime() - RETRO_WINDOW_MS;
    let oldest: string | undefined;
    for (const commit of commits) {
      if (commit.email !== mine || commit.at < cutoff) break;
      oldest = commit.sha;
    }
    if (oldest === undefined && !dirty) {
      throw new DraftError(
        409,
        'no-recent-edits',
        'You have no recent edits on this page, or someone else edited it after you.',
      );
    }
    const before =
      oldest === undefined
        ? fileAt(runGit, live, 'HEAD', path)
        : fileAt(runGit, live, `${oldest}^`, path);
    const after = workingFile(live, path);
    const draft = await create(user, title);
    await instances.exclusive(draft.slug, async () => {
      const dir = instances.dir(draft.slug);
      await instances.halt(draft.slug);
      await instances.prepareDir(draft);
      writeWorkingFile(dir, path, after);
      commitPending(runGit, dir, `Move recent edits of ${path} into this draft`, identityOf(user));
      pushBranch(runGit, dir, draft.branch, deps.authEnv());
    });
    writeWorkingFile(live, path, before);
    deps.onLiveFilesChanged?.();
    deps.log.info(
      { draft: draft.slug, path, by: user.login },
      '[gitquire-drafts] moved recent edits into a draft',
    );
    return draft;
  }

  function replaceInFile(draft: DraftRecord, edit: PageReplacement): PageEditOutcome {
    const dir = instances.dir(draft.slug);
    const text = isLinked(dir, edit.path) ? null : workingFile(dir, edit.path);
    const span = text === null ? undefined : edit.locate(text);
    if (text === null || span === undefined) return { kind: 'outdated' };
    writeWorkingFile(dir, edit.path, applySpan(text, span, edit.replace));
    const message =
      edit.coAuthor === undefined
        ? edit.summary
        : withCoAuthorTrailers(edit.summary, [
            principalFromUser(edit.by),
            principalFromUser(edit.coAuthor),
          ]);
    commitPage(runGit, dir, edit.path, message, identityOf(edit.by));
    pageCache.delete(draft.slug);
    try {
      pushBranch(runGit, dir, draft.branch, deps.authEnv());
    } catch (err) {
      deps.log.warn({ err, draft: draft.slug }, '[gitquire-drafts] could not push the draft yet');
    }
    return { kind: 'applied' };
  }

  async function replaceInPage(slug: string, edit: PageReplacement): Promise<PageEditOutcome> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const draft = requireOpen(slug);
      if (instances.isRunning(slug)) {
        const socket = await instances.ensure(draft);
        if (isLinked(instances.dir(slug), edit.path)) return { kind: 'outdated' };
        const release = instances.hold(slug);
        try {
          const outcome = await replaceThroughInstance(socket, edit, deps.instanceRequest);
          if (outcome.kind === 'applied') pageCache.delete(slug);
          return outcome;
        } finally {
          release();
        }
      }
      const outcome = await instances.exclusive(slug, async () => {
        const current = requireOpen(slug);
        if (instances.isRunning(slug)) return undefined;
        await deps.beforeRemote?.();
        await instances.prepareDir(current);
        return replaceInFile(current, edit);
      });
      if (outcome !== undefined) return outcome;
    }
    throw new DraftError(503, 'draft-busy', 'The draft is starting. Try again in a moment.');
  }

  async function agentDraft(user: SessionUser): Promise<DraftRecord> {
    const existing = store.all().find((draft) => draft.agentFor === user.id && isOpen(draft));
    if (existing !== undefined) return existing;
    return create(user, assistantDraftTitle(user), { agentFor: user.id });
  }

  function reviewMentions(): Mention[] {
    return reviewMentionsOf(store.all(), hostNames().idPrefix);
  }

  function authorIdentity(draft: DraftRecord): GitIdentity {
    return {
      name: draft.author.name || draft.author.login,
      email: noreplyEmail({ id: draft.author.id, login: draft.author.login }),
    };
  }

  async function ensurePull(slug: string): Promise<number | undefined> {
    const known = requireOpen(slug);
    if (known.pull !== undefined) return known.pull;
    const pull = await instances.exclusive(slug, async () => {
      const draft = requireOpen(slug);
      if (draft.pull !== undefined) return draft.pull;
      if (!changesExist(draft)) return undefined;
      await saveAndPush(draft, authorIdentity(draft));
      const body = `Draft "${draft.title}" from GitQuire, started by @${draft.author.login}.`;
      return remote.openReview(draft, body);
    });
    if (pull === undefined) return undefined;
    const fresh = store.get(slug);
    if (fresh === undefined || !isOpen(fresh)) return undefined;
    if (fresh.pull === undefined) {
      fresh.pull = pull;
      save(fresh);
    }
    return fresh.pull;
  }

  async function pushDraft(slug: string): Promise<void> {
    await deps.beforeRemote?.();
    await instances.exclusive(slug, async () => {
      const draft = requireOpen(slug);
      const dir = instances.dir(slug);
      if (!existsSync(join(dir, '.git'))) return;
      if (!instances.isRunning(slug)) {
        commitPending(runGit, dir, 'Save draft edits', authorIdentity(draft));
      }
      pushBranch(runGit, dir, draft.branch, deps.authEnv());
    });
  }

  async function adopt(input: AdoptInput): Promise<DraftRecord> {
    if (input.fork) {
      throw new DraftError(
        403,
        'review-only',
        'This change comes from another repository. It can be reviewed, not opened as a draft.',
      );
    }
    if (proposalNumber(input.slug) !== input.pull || input.branch.startsWith(DRAFT_BRANCH_PREFIX)) {
      throw new DraftError(
        400,
        'invalid-proposal',
        'This pull request cannot be opened as a draft.',
      );
    }
    const open = store.all().filter(isOpen);
    if (open.some((draft) => draft.slug === input.slug || draft.pull === input.pull)) {
      throw new DraftError(409, 'already-a-draft', 'This pull request is already a draft.');
    }
    if ((await remote.headSha(input.branch)) === undefined) {
      throw new DraftError(409, 'branch-gone', `The branch ${input.branch} no longer exists.`);
    }
    if (store.get(input.slug)?.folderLeft === true) {
      await removeLeftFolders();
      if (store.get(input.slug)?.folderLeft === true) {
        throw new DraftError(
          409,
          'draft-folder-left',
          'The folder of an earlier draft of this pull request could not be removed.',
        );
      }
    }
    const at = stamp();
    const draft: DraftRecord = {
      slug: input.slug,
      branch: input.branch,
      title: input.title,
      base: input.base,
      baseSha: input.baseSha,
      author: input.author,
      createdAt: at,
      updatedAt: at,
      status: 'review',
      pull: input.pull,
      reviews: input.reviews,
      requests: input.requests,
      adopted: true,
    };
    pageCache.delete(draft.slug);
    store.put(draft);
    deps.log.info(
      { draft: draft.slug, pull: input.pull },
      '[gitquire-drafts] opened a pull request as a draft',
    );
    return draft;
  }

  async function followRemote(): Promise<void> {
    for (const draft of store.all().filter(isOpen)) {
      try {
        const state = await remote.closedElsewhere(draft);
        if (state === undefined) continue;
        await instances.exclusive(draft.slug, () =>
          close(draft, state === 'merged' ? 'published' : 'discarded', undefined),
        );
        deps.log.info({ draft: draft.slug, state }, '[gitquire-drafts] draft was closed on GitHub');
      } catch (err) {
        deps.log.warn(
          { err, draft: draft.slug },
          '[gitquire-drafts] could not check the draft on GitHub',
        );
      }
    }
    await removeLeftFolders();
  }

  return {
    list,
    summary,
    get: (slug) => store.get(slug),
    requireOpen,
    isClosing: (slug) => closing.has(slug),
    create,
    rename,
    changes,
    drift,
    markReady,
    markDraft,
    askAgain,
    review,
    publish,
    discard,
    update,
    moveRecentEdits,
    replaceInPage,
    agentDraft,
    agentMode: (userId) => store.agentMode(userId),
    setAgentMode: (userId, mode) => store.setAgentMode(userId, mode),
    reviewMentions,
    followRemote,
    removeLeftFolders,
    ensurePull,
    pushDraft,
    adopt,
  };
}
