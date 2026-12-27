import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { GateLogger, SessionUser } from '../access-gate.ts';
import type { GitHubDraftsClient, HostPull } from '../github-pulls.ts';
import type { RunGit } from '../repo-bootstrap.ts';
import { fileAt, headSha } from './git-ops.ts';
import {
  type ChangedPage,
  DRAFT_BRANCH_PREFIX,
  type DraftRecord,
  isOpen,
  isPagePath,
  parseNameStatus,
  proposalNumber,
  proposalSlug,
} from './model.ts';
import {
  type AdoptInput,
  DraftError,
  type DraftService,
  type DraftSummary,
  type PageChange,
} from './service.ts';

type Env = Readonly<Record<string, string>>;

const LIST_TTL_MS = 60_000;
const MAX_CHANGE_BYTES = 200_000;
const PULL_REF = 'refs/gitquire/pull';
const COMMIT_SHA_RE = /^[0-9a-f]{40,64}$/;

export interface ProposalRecord extends HostPull {
  pages: ChangedPage[];
  pagesAt: string;
  firstSeen: string;
  reviews: DraftRecord['reviews'];
  opened?: boolean;
  checkedOut?: string;
  baseSha?: string;
}

export interface ProposalSummary {
  slug: string;
  number: number;
  title: string;
  url: string;
  branch: string;
  headRepo: string;
  fork: boolean;
  hostDraft: boolean;
  author: { id: number; login: string };
  requested: string[];
  waiting: boolean;
  pages: ChangedPage[];
  reviews: DraftRecord['reviews'];
  updatedAt: string;
}

interface StoreFile {
  version: 1;
  proposals: ProposalRecord[];
}

export interface ProposalStore {
  all: () => ProposalRecord[];
  get: (slug: string) => ProposalRecord | undefined;
  replace: (records: ProposalRecord[]) => void;
  put: (record: ProposalRecord) => void;
  remove: (slug: string) => void;
}

export function proposalsStatePath(projectDir: string): string {
  return join(projectDir, '.gitquire', 'local', 'gitquire', 'proposals.json');
}

export function proposalsDir(projectDir: string): string {
  const project = resolve(projectDir);
  return join(dirname(project), '.gitquire-proposals', basename(project));
}

function isRecord(value: unknown): value is ProposalRecord {
  if (typeof value !== 'object' || value === null) return false;
  const raw = value as Record<string, unknown>;
  return (
    typeof raw.number === 'number' &&
    typeof raw.head === 'string' &&
    typeof raw.base === 'string' &&
    Array.isArray(raw.pages) &&
    Array.isArray(raw.reviews)
  );
}

export function createProposalStore(file: string): ProposalStore {
  let records: ProposalRecord[] = [];
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<StoreFile>;
      records = Array.isArray(parsed.proposals) ? parsed.proposals.filter(isRecord) : [];
    } catch {
      records = [];
    }
  }

  function save(): void {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    const content: StoreFile = { version: 1, proposals: records };
    writeFileSync(tmp, `${JSON.stringify(content, null, 2)}\n`);
    renameSync(tmp, file);
  }

  return {
    all: () => records.map((record) => ({ ...record })),
    get: (slug) => {
      const number = proposalNumber(slug);
      const found = records.find((record) => record.number === number);
      return found === undefined ? undefined : { ...found };
    },
    replace: (next) => {
      records = next.map((record) => ({ ...record }));
      save();
    },
    put: (record) => {
      const index = records.findIndex((existing) => existing.number === record.number);
      if (index === -1) records.push({ ...record });
      else records[index] = { ...record };
      save();
    },
    remove: (slug) => {
      const number = proposalNumber(slug);
      const before = records.length;
      records = records.filter((record) => record.number !== number);
      if (records.length !== before) save();
    },
  };
}

export interface ProposalsDeps {
  host: 'github' | 'forgejo';
  client: Pick<GitHubDraftsClient, 'openPulls' | 'pullFiles'>;
  store: ProposalStore;
  drafts: () => DraftRecord[];
  baseBranch: () => Promise<string>;
  projectDir: string;
  checkoutDir: string;
  runGit: RunGit;
  authEnv: () => Env;
  beforeRemote?: () => Promise<void>;
  log: GateLogger;
  now?: () => Date;
  ttlMs?: number;
}

export interface Proposals {
  readonly host: 'github' | 'forgejo';
  list: (user: SessionUser) => Promise<ProposalSummary[]>;
  refresh: (force?: boolean) => Promise<void>;
  has: (slug: string) => boolean;
  record: (slug: string) => DraftRecord | undefined;
  summary: (slug: string) => DraftSummary;
  dir: (slug: string) => string;
  head: (slug: string) => string | undefined;
  prepare: (slug: string) => Promise<void>;
  changes: (slug: string) => PageChange[];
  review: (
    slug: string,
    user: SessionUser,
    verdict: 'approved' | 'changes' | 'comment',
    note: string,
    atSha?: string,
  ) => DraftRecord;
  adoption: (slug: string) => Promise<AdoptInput>;
  forget: (slug: string) => void;
  openedSlugs: () => string[];
  follow: () => Promise<void>;
}

function clipText(text: string | null): string | null {
  if (text === null) return null;
  return text.length > MAX_CHANGE_BYTES ? `${text.slice(0, MAX_CHANGE_BYTES)}\n…` : text;
}

export function createProposals(deps: ProposalsDeps): Proposals {
  const { store, runGit } = deps;
  const now = deps.now ?? (() => new Date());
  const ttl = deps.ttlMs ?? LIST_TTL_MS;
  let listedAt = Number.NEGATIVE_INFINITY;
  let listing: Promise<void> | undefined;
  const preparing = new Map<string, Promise<void>>();
  const pageCache = new Map<string, { key: string; pages: ChangedPage[] }>();
  const noPages = new Map<number, string>();

  function draftWith(slug: string): DraftRecord | undefined {
    return deps.drafts().find((draft) => draft.slug === slug && isOpen(draft));
  }

  function known(slug: string): ProposalRecord | undefined {
    if (proposalNumber(slug) === undefined || draftWith(slug) !== undefined) return undefined;
    return store.get(slug);
  }

  function requireKnown(slug: string): ProposalRecord {
    const record = known(slug);
    if (record === undefined) {
      throw new DraftError(404, 'draft-not-found', 'This pull request is no longer open.');
    }
    return record;
  }

  function dir(slug: string): string {
    return join(deps.checkoutDir, slug);
  }

  function gitDir(slug: string): string | undefined {
    const path = dir(slug);
    return existsSync(join(path, '.git')) ? path : undefined;
  }

  function dropCheckout(slug: string): void {
    pageCache.delete(slug);
    rmSync(dir(slug), { recursive: true, force: true });
  }

  async function pagesFor(
    pull: HostPull,
    before: ProposalRecord | undefined,
  ): Promise<ChangedPage[]> {
    if (before !== undefined && before.pagesAt === pull.headSha) return before.pages;
    if (deps.client.pullFiles === undefined || noPages.get(pull.number) === pull.headSha) return [];
    try {
      const files = await deps.client.pullFiles(pull.number);
      const pages = files.filter((page) => isPagePath(page.path));
      if (pages.length === 0) noPages.set(pull.number, pull.headSha);
      else noPages.delete(pull.number);
      return pages;
    } catch (err) {
      deps.log.warn(
        { err, pull: pull.number },
        '[gitquire-drafts] could not list the pages of a pull request',
      );
      return before?.pages ?? [];
    }
  }

  async function load(): Promise<void> {
    if (deps.client.openPulls === undefined) return;
    const pulls = await deps.client.openPulls();
    const base = await deps.baseBranch();
    const open = deps.drafts().filter(isOpen);
    const tracked = new Set(
      open.flatMap((draft) => (draft.pull === undefined ? [] : [draft.pull])),
    );
    const slugs = new Set(open.map((draft) => draft.slug));
    const next: ProposalRecord[] = [];
    for (const pull of pulls) {
      const slug = proposalSlug(pull.number);
      if (pull.base !== base) continue;
      if (!pull.fork && pull.head.startsWith(DRAFT_BRANCH_PREFIX)) continue;
      if (tracked.has(pull.number) || slugs.has(slug)) continue;
      const before = store.get(slug);
      const pages = await pagesFor(pull, before);
      if (pages.length === 0) continue;
      next.push({
        ...pull,
        pages,
        pagesAt: pull.headSha,
        firstSeen: before?.firstSeen ?? now().toISOString(),
        reviews: before?.reviews ?? [],
        ...(before?.opened ? { opened: true } : {}),
        ...(before?.checkedOut === undefined ? {} : { checkedOut: before.checkedOut }),
        ...(before?.baseSha === undefined ? {} : { baseSha: before.baseSha }),
      });
    }
    const kept = new Set(next.map((record) => record.number));
    for (const record of store.all()) {
      if (!kept.has(record.number)) dropCheckout(proposalSlug(record.number));
    }
    store.replace(next);
    listedAt = now().getTime();
  }

  function refresh(force = false): Promise<void> {
    if (!force && now().getTime() - listedAt < ttl) return Promise.resolve();
    if (listing !== undefined) return listing;
    listing = load()
      .catch((err: unknown) => {
        deps.log.warn({ err }, '[gitquire-drafts] could not list pull requests on the host');
      })
      .finally(() => {
        listing = undefined;
      });
    return listing;
  }

  function checkout(record: ProposalRecord): void {
    const slug = proposalSlug(record.number);
    const target = dir(slug);
    if (gitDir(slug) === undefined) {
      rmSync(target, { recursive: true, force: true });
      mkdirSync(dirname(target), { recursive: true });
      const origin = runGit(['remote', 'get-url', 'origin'], deps.projectDir).trim();
      try {
        runGit(
          [
            'clone',
            '--quiet',
            '--no-checkout',
            '--no-tags',
            '--single-branch',
            '--branch',
            record.base,
            '--reference-if-able',
            deps.projectDir,
            '--dissociate',
            origin,
            target,
          ],
          deps.projectDir,
          deps.authEnv(),
        );
      } catch (err) {
        rmSync(target, { recursive: true, force: true });
        throw err;
      }
    }
    runGit(
      [
        'fetch',
        '--quiet',
        '--no-tags',
        'origin',
        `+refs/heads/${record.base}:refs/remotes/origin/${record.base}`,
        `+refs/pull/${record.number}/head:${PULL_REF}`,
      ],
      target,
      deps.authEnv(),
    );
    const head = headSha(runGit, target, PULL_REF);
    runGit(['update-ref', '--no-deref', 'HEAD', head], target);
    const baseSha = runGit(
      ['merge-base', `refs/remotes/origin/${record.base}`, head],
      target,
    ).trim();
    pageCache.delete(slug);
    const fresh = store.get(slug) ?? record;
    store.put({ ...fresh, opened: true, checkedOut: head, baseSha });
  }

  async function prepare(slug: string): Promise<void> {
    await refresh();
    const record = requireKnown(slug);
    if (record.checkedOut === record.headSha && gitDir(slug) !== undefined && record.opened) return;
    const running = preparing.get(slug);
    if (running !== undefined) return running;
    const work = (async () => {
      await deps.beforeRemote?.();
      const current = requireKnown(slug);
      try {
        checkout(current);
      } catch (err) {
        deps.log.warn({ err, draft: slug }, '[gitquire-drafts] could not fetch a pull request');
        if (gitDir(slug) === undefined) {
          throw new DraftError(
            503,
            'proposal-unavailable',
            'The pull request could not be fetched from the host. Try again in a moment.',
          );
        }
      }
    })().finally(() => preparing.delete(slug));
    preparing.set(slug, work);
    return work;
  }

  function head(slug: string): string | undefined {
    return known(slug)?.headSha;
  }

  function gitPages(slug: string, record: ProposalRecord): ChangedPage[] | undefined {
    const path = gitDir(slug);
    const tip = record.checkedOut;
    const base = record.baseSha;
    if (path === undefined || tip === undefined || base === undefined) return undefined;
    if (!COMMIT_SHA_RE.test(tip) || !COMMIT_SHA_RE.test(base)) return undefined;
    const key = `${base}..${tip}`;
    const cached = pageCache.get(slug);
    if (cached?.key === key) return cached.pages;
    try {
      const seen = new Set<string>();
      const pages = parseNameStatus(
        runGit(['diff', '-z', '--name-status', '--no-renames', base, tip], path),
      )
        .filter((page) => {
          if (!isPagePath(page.path) || seen.has(page.path)) return false;
          seen.add(page.path);
          return true;
        })
        .sort((a, b) => a.path.localeCompare(b.path));
      pageCache.set(slug, { key, pages });
      return pages;
    } catch {
      return undefined;
    }
  }

  function pagesOf(slug: string, record: ProposalRecord): ChangedPage[] {
    return gitPages(slug, record) ?? record.pages;
  }

  function asDraft(record: ProposalRecord): DraftRecord {
    const slug = proposalSlug(record.number);
    return {
      slug,
      branch: record.head,
      title: record.title,
      base: record.base,
      baseSha: record.baseSha ?? '',
      author: record.author,
      createdAt: record.firstSeen,
      updatedAt: record.updatedAt || record.firstSeen,
      status: 'review',
      pull: record.number,
      reviews: record.reviews,
      requests:
        record.requested.length === 0
          ? []
          : [
              {
                id: `host-${record.number}`,
                by: record.author,
                logins: record.requested.map((login) => login.toLowerCase()),
                note: '',
                at: record.firstSeen,
              },
            ],
    };
  }

  function summary(slug: string): DraftSummary {
    const record = requireKnown(slug);
    const draft = asDraft(record);
    return {
      slug,
      branch: draft.branch,
      title: draft.title,
      status: draft.status,
      author: draft.author,
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
      base: draft.base,
      pullUrl: record.url,
      reviews: draft.reviews,
      requests: draft.requests,
      pages: pagesOf(slug, record),
      agent: false,
      closedAt: null,
      closedBy: null,
    };
  }

  function waiting(record: ProposalRecord, user: SessionUser): boolean {
    const me = user.login.toLowerCase();
    if (record.author.id === user.id) return false;
    return record.requested.some((login) => login.toLowerCase() === me);
  }

  async function list(user: SessionUser): Promise<ProposalSummary[]> {
    await refresh();
    return store
      .all()
      .filter((record) => known(proposalSlug(record.number)) !== undefined)
      .sort((a, b) => b.number - a.number)
      .map((record) => {
        const slug = proposalSlug(record.number);
        return {
          slug,
          number: record.number,
          title: record.title,
          url: record.url,
          branch: record.head,
          headRepo: record.headRepo,
          fork: record.fork,
          hostDraft: record.draft,
          author: record.author,
          requested: record.requested,
          waiting: waiting(record, user),
          pages: pagesOf(slug, record),
          reviews: record.reviews,
          updatedAt: record.updatedAt,
        };
      });
  }

  function changes(slug: string): PageChange[] {
    const record = requireKnown(slug);
    const path = gitDir(slug);
    const tip = record.checkedOut;
    const base = record.baseSha;
    if (path === undefined || tip === undefined || base === undefined) return [];
    return pagesOf(slug, record).map((page) => ({
      ...page,
      before: clipText(page.change === 'added' ? null : fileAt(runGit, path, base, page.path)),
      after: clipText(page.change === 'deleted' ? null : fileAt(runGit, path, tip, page.path)),
    }));
  }

  function review(
    slug: string,
    user: SessionUser,
    verdict: 'approved' | 'changes' | 'comment',
    note: string,
    atSha?: string,
  ): DraftRecord {
    const record = requireKnown(slug);
    if (record.author.id === user.id) {
      throw new DraftError(403, 'own-draft', 'You cannot give a verdict on your own change.');
    }
    const login = user.login.toLowerCase();
    const reviews = [
      ...record.reviews.filter((entry) => entry.login.toLowerCase() !== login),
      {
        login: user.login,
        ...(user.name ? { name: user.name } : {}),
        verdict,
        note: note.trim(),
        at: now().toISOString(),
        ...(atSha === undefined ? {} : { atSha }),
      },
    ];
    const next = { ...record, reviews };
    store.put(next);
    return asDraft(next);
  }

  async function adoption(slug: string): Promise<AdoptInput> {
    const record = requireKnown(slug);
    if (record.fork) {
      throw new DraftError(
        403,
        'review-only',
        'This change comes from another repository. It can be reviewed, not opened as a draft.',
      );
    }
    await prepare(slug);
    const fresh = requireKnown(slug);
    if (fresh.baseSha === undefined || fresh.baseSha === '') {
      throw new DraftError(
        503,
        'proposal-unavailable',
        'The pull request could not be fetched from the host. Try again in a moment.',
      );
    }
    const draft = asDraft(fresh);
    return {
      slug,
      pull: fresh.number,
      branch: fresh.head,
      fork: fresh.fork,
      title: fresh.title,
      base: fresh.base,
      baseSha: fresh.baseSha,
      author: fresh.author,
      reviews: fresh.reviews,
      requests: draft.requests.map((request) => ({ ...request, id: `${request.id}-adopted` })),
    };
  }

  function forget(slug: string): void {
    dropCheckout(slug);
    store.remove(slug);
  }

  function openedSlugs(): string[] {
    return store
      .all()
      .filter((record) => record.opened === true)
      .map((record) => proposalSlug(record.number))
      .filter((slug) => known(slug) !== undefined);
  }

  async function follow(): Promise<void> {
    await refresh(true);
    for (const slug of openedSlugs()) {
      try {
        await prepare(slug);
      } catch (err) {
        deps.log.warn({ err, draft: slug }, '[gitquire-drafts] could not update a pull request');
      }
    }
  }

  return {
    host: deps.host,
    list,
    refresh,
    has: (slug) => known(slug) !== undefined,
    record: (slug) => {
      const record = known(slug);
      return record === undefined ? undefined : asDraft(record);
    },
    summary,
    dir,
    head,
    prepare,
    changes,
    review,
    adoption,
    forget,
    openedSlugs,
    follow,
  };
}

export function withProposals(service: DraftService, proposals: Proposals): DraftService {
  return {
    ...service,
    get: (slug) => service.get(slug) ?? proposals.record(slug),
    requireOpen: (slug) => proposals.record(slug) ?? service.requireOpen(slug),
    summary: (draft) =>
      proposals.has(draft.slug) ? proposals.summary(draft.slug) : service.summary(draft),
    review: (slug, user, verdict, note, atSha) =>
      proposals.has(slug)
        ? proposals.review(slug, user, verdict, note, atSha)
        : service.review(slug, user, verdict, note, atSha),
    ensurePull: async (slug) => proposals.record(slug)?.pull ?? service.ensurePull(slug),
    pushDraft: async (slug) => {
      if (proposals.has(slug)) return;
      await service.pushDraft(slug);
    },
  };
}
