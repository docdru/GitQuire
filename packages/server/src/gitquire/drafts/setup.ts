import { appendFileSync, copyFileSync, existsSync, mkdirSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { basename, dirname, join, resolve } from 'node:path';
import type { GateLogger, SessionUser } from '../access-gate.ts';
import { markDraftsAvailable } from '../edit-destination.ts';
import type { GitHubAppConfig } from '../github-app.ts';
import type { GitHubDraftsClient } from '../github-pulls.ts';
import type { HostKind } from '../host/types.ts';
import { internalRequestHeaders, internalSecret } from '../internal-request.ts';
import {
  DEFAULT_PROCESS_HEAP_MB,
  ProcessHeapSettingError,
  processHeapMb,
} from '../process-pool/pool.ts';
import {
  authHeaderEnv,
  ensureAutoSyncMode,
  type RunGit,
  runGitSync,
  shareFolderFiles,
} from '../repo-bootstrap.ts';
import { type RepoPin, withGitConfig } from '../repo-pin.ts';
import { createPublishing, projectRequiredApprovals } from '../reviews/publish.ts';
import { createReviewService, type ReviewService } from '../reviews/service.ts';
import { createReviewStore, reviewsStatePath } from '../reviews/store.ts';
import { createSummaryStore, publishSummariesPath } from '../reviews/summary-store.ts';
import { createReviewSync, type ReviewSync } from '../reviews/sync.ts';
import { createReviewSyncStore, reviewSyncStatePath } from '../reviews/sync-store.ts';
import { fileAt, headSha, isLinked, lastAuthorLogin, linkedServerFile } from './git-ops.ts';
import { createDraftsHttp, type DraftsHttp } from './http.ts';
import { createDraftInstances, DRAFT_INSTANCE_ENV, type DraftInstances } from './instances.ts';
import { type DraftRecord, isOpen } from './model.ts';
import {
  createProposalStore,
  createProposals,
  type Proposals,
  proposalsDir,
  proposalsStatePath,
  withProposals,
} from './proposals.ts';
import { type DraftRemote, forgejoRemote, gitHubRemote, plainGitRemote } from './remote.ts';
import { createDraftService, DraftError, type DraftService } from './service.ts';
import { createDraftStore, type DraftStore, draftsDir, draftsStatePath } from './store.ts';

type Env = Readonly<Record<string, string | undefined>>;

const FOLLOW_REMOTE_MS = 2 * 60 * 1000;
const PROJECT_FILES = ['.gitquire/config.yml', '.okignore'];

export interface DraftsSetupDeps {
  liveServer?: LiveServerHandle;
  repoPin?: RepoPin;
  env: Env;
  projectDir: string;
  log: GateLogger;
  sessionUser: (req: IncomingMessage) => SessionUser | undefined;
  agentOwner: (req: IncomingMessage) => SessionUser | undefined;
  appConfig: RepoSyncConfig | undefined;
  client: GitHubDraftsClient | undefined;
  token: () => string | undefined;
  cli: readonly string[];
  initProject: (dir: string) => void;
  runGit?: RunGit;
}

export interface RepoSyncConfig extends Pick<GitHubAppConfig, 'repo' | 'branch' | 'gitHost'> {
  host: HostKind;
  webUrl: string;
}

export interface Drafts {
  http: DraftsHttp;
  service: DraftService;
  reviews: ReviewService;
  instances: DraftInstances;
  proposals?: Proposals;
  store: DraftStore;
  stop: () => Promise<void>;
}

export interface LiveServerHandle {
  current?: {
    pull: () => Promise<unknown>;
    reread: () => Promise<unknown>;
    sync?: () => boolean;
  };
}

function pullLiveSoon(env: Env, live: LiveServerHandle | undefined): void {
  const inProcess = live?.current;
  if (inProcess !== undefined) {
    void inProcess.pull().catch(() => undefined);
    return;
  }
  const port = Number(env.PORT ?? '') || 8080;
  fetch(`http://127.0.0.1:${port}/api/sync/trigger`, {
    method: 'POST',
    headers: { ...internalRequestHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ op: 'pull' }),
  }).catch(() => undefined);
}

function rereadLiveSoon(env: Env, live: LiveServerHandle | undefined): void {
  const inProcess = live?.current;
  if (inProcess !== undefined) {
    void inProcess.reread().catch(() => undefined);
    return;
  }
  const port = Number(env.PORT ?? '') || 8080;
  fetch(`http://127.0.0.1:${port}/api/documents/reread`, {
    method: 'POST',
    headers: { ...internalRequestHeaders(), 'Content-Type': 'application/json' },
    body: '{}',
  }).catch(() => undefined);
}

export const DRAFT_IDLE_ENV = 'GITQUIRE_DRAFT_IDLE_MINUTES';
const DEFAULT_DRAFT_IDLE_MINUTES = 30;
const DRAFT_CLOSED_IDLE_MINUTES = 10;

export function draftIdle(env: Env, log: GateLogger): { idleMs: number; closedIdleMs: number } {
  const raw = env[DRAFT_IDLE_ENV]?.trim();
  let minutes = DEFAULT_DRAFT_IDLE_MINUTES;
  if (raw !== undefined && raw !== '') {
    const value = Number(raw);
    if (Number.isFinite(value) && value >= 0.01 && value <= 1440) minutes = value;
    else log.warn({ value: raw }, `[gitquire-drafts] ${DRAFT_IDLE_ENV} refused, using 30`);
  }
  const idleMs = Math.round(minutes * 60_000);
  return { idleMs, closedIdleMs: Math.min(idleMs, DRAFT_CLOSED_IDLE_MINUTES * 60_000) };
}

export function draftHeapMb(env: Env, log: GateLogger): number | undefined {
  try {
    return processHeapMb(env);
  } catch (err) {
    if (!(err instanceof ProcessHeapSettingError)) throw err;
    log.warn({ err }, '[gitquire-drafts] heap setting refused, using the default');
    return DEFAULT_PROCESS_HEAP_MB;
  }
}

export function isDraftInstance(env: Env): boolean {
  const value = env[DRAFT_INSTANCE_ENV];
  return value !== undefined && value.trim() !== '';
}

export function pinnedRemote(remote: DraftRemote, beforeRemote: () => Promise<void>): DraftRemote {
  const first =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      await beforeRemote();
      return call(...args);
    };
  return {
    kind: remote.kind,
    headSha: first(remote.headSha),
    createBranch: first(remote.createBranch),
    deleteBranch: first(remote.deleteBranch),
    openReview: first(remote.openReview),
    publish: first(remote.publish),
    close: first(remote.close),
    closedElsewhere: first(remote.closedElsewhere),
    pullUrl: remote.pullUrl,
    ...(remote.reviews === undefined ? {} : { reviews: remote.reviews }),
  };
}

function hasOrigin(runGit: RunGit, dir: string): boolean {
  try {
    return runGit(['remote'], dir)
      .split('\n')
      .some((line) => line.trim() === 'origin');
  } catch {
    return false;
  }
}

export function createDrafts(deps: DraftsSetupDeps): Drafts | undefined {
  const runGit = deps.runGit ?? runGitSync;
  if (isDraftInstance(deps.env) || !hasOrigin(runGit, deps.projectDir)) return undefined;
  const pin = deps.repoPin;
  const authEnv = (): Record<string, string> => {
    const token = deps.token();
    const auth =
      deps.appConfig === undefined || token === undefined
        ? {}
        : authHeaderEnv(deps.appConfig.gitHost, token);
    return pin === undefined ? auth : withGitConfig(auth, pin.current());
  };
  const beforeRemote = async (): Promise<void> => {
    await pin?.refresh();
  };
  const hostRemote: DraftRemote =
    deps.appConfig !== undefined && deps.client !== undefined
      ? deps.appConfig.host === 'forgejo'
        ? forgejoRemote(deps.client, deps.appConfig.repo, deps.appConfig.webUrl, {
            projectDir: deps.projectDir,
            runGit,
            authEnv,
          })
        : gitHubRemote(deps.client, deps.appConfig.repo, deps.appConfig.webUrl, {
            projectDir: deps.projectDir,
            runGit,
            authEnv,
          })
      : plainGitRemote(deps.projectDir, runGit, authEnv);
  const remote = pin === undefined ? hostRemote : pinnedRemote(hostRemote, beforeRemote);

  async function prepare(draft: DraftRecord, dir: string): Promise<void> {
    await beforeRemote();
    mkdirSync(dir, { recursive: true });
    const origin = runGit(['remote', 'get-url', 'origin'], deps.projectDir).trim();
    runGit(
      [
        'clone',
        '--quiet',
        '--no-tags',
        '--single-branch',
        '--branch',
        draft.branch,
        '--reference-if-able',
        deps.projectDir,
        '--dissociate',
        origin,
        dir,
      ],
      deps.projectDir,
      authEnv(),
    );
    runGit(['config', 'fetch.prune', 'true'], dir);
    const linked = linkedServerFile(dir, runGit);
    if (linked !== undefined) {
      throw new DraftError(
        409,
        'linked-settings',
        `The draft cannot be opened because ${linked} is a symbolic link in the repository. Replace it with a real file or folder, or delete it.`,
      );
    }
    for (const file of PROJECT_FILES) {
      const source = join(deps.projectDir, file);
      const target = join(dir, file);
      if (isLinked(deps.projectDir, file)) continue;
      if (existsSync(target) || !existsSync(source)) continue;
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(source, target);
      mkdirSync(join(dir, '.git', 'info'), { recursive: true });
      appendFileSync(join(dir, '.git', 'info', 'exclude'), `\n/${file}\n`);
    }
    deps.initProject(dir);
    shareFolderFiles(dir, { newCopy: true });
    ensureAutoSyncMode(dir);
  }

  async function baseBranch(): Promise<string> {
    if (deps.appConfig?.branch !== undefined) return deps.appConfig.branch;
    if (deps.client !== undefined) return deps.client.defaultBranch();
    return runGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], deps.projectDir).trim() || 'main';
  }

  const store = createDraftStore(draftsStatePath(deps.projectDir));
  const instances = createDraftInstances({
    baseDir: draftsDir(deps.projectDir),
    projectName: basename(resolve(deps.projectDir)),
    cli: deps.cli,
    env: deps.env,
    internalSecret: internalSecret(),
    log: deps.log,
    heapMb: draftHeapMb(deps.env, deps.log),
    ...draftIdle(deps.env, deps.log),
    prepare,
    stillOpen: (slug) => {
      const draft = store.get(slug);
      return draft !== undefined && isOpen(draft);
    },
  });
  for (const draft of store.all().filter(isOpen)) {
    const dir = instances.dir(draft.slug);
    if (!existsSync(join(dir, '.git'))) continue;
    try {
      shareFolderFiles(dir);
    } catch (err) {
      deps.log.warn({ err, draft: draft.slug }, '[gitquire-drafts] could not share folder files');
    }
  }
  const service = createDraftService({
    projectDir: deps.projectDir,
    store,
    instances,
    remote,
    runGit,
    authEnv,
    beforeRemote,
    baseBranch,
    log: deps.log,
    onPublished: () => pullLiveSoon(deps.env, deps.liveServer),
    onLiveFilesChanged: () => rereadLiveSoon(deps.env, deps.liveServer),
  });
  void service.removeLeftFolders().catch((err: unknown) => {
    deps.log.warn({ err }, '[gitquire-drafts] could not remove the folders of closed drafts');
  });
  const proposals: Proposals | undefined =
    deps.client?.openPulls !== undefined && hostRemote.kind !== 'git'
      ? createProposals({
          host: hostRemote.kind,
          client: deps.client,
          store: createProposalStore(proposalsStatePath(deps.projectDir)),
          drafts: () => store.all(),
          baseBranch,
          projectDir: deps.projectDir,
          checkoutDir: proposalsDir(deps.projectDir),
          runGit,
          authEnv,
          beforeRemote,
          log: deps.log,
        })
      : undefined;
  const reviewDrafts = proposals === undefined ? service : withProposals(service, proposals);
  const reviewStore = createReviewStore(reviewsStatePath(deps.projectDir));
  const draftGit = (slug: string): string | undefined => {
    const dir = proposals?.has(slug) ? proposals.dir(slug) : instances.dir(slug);
    return existsSync(join(dir, '.git')) ? dir : undefined;
  };
  const sync: ReviewSync = createReviewSync({
    drafts: reviewDrafts,
    openSlugs: () => [
      ...store
        .all()
        .filter(isOpen)
        .map((draft) => draft.slug),
      ...(proposals?.openedSlugs() ?? []),
    ],
    store: reviewStore,
    syncStore: createReviewSyncStore(reviewSyncStatePath(deps.projectDir)),
    api: remote.reviews,
    remoteHead: async (branch, slug) =>
      proposals?.has(slug) ? proposals.head(slug) : remote.headSha(branch),
    openPull: (slug) => reviewDrafts.ensurePull(slug),
    pushDraft: (slug) => reviewDrafts.pushDraft(slug),
    localHead: (slug) => {
      const dir = draftGit(slug);
      if (dir === undefined) return undefined;
      try {
        return headSha(runGit, dir);
      } catch {
        return undefined;
      }
    },
    fileAt: (slug, sha, path) => {
      const dir = draftGit(slug);
      return dir === undefined ? null : fileAt(runGit, dir, sha, path);
    },
    committedBy: (slug, from, to, path) => {
      const dir = draftGit(slug);
      return dir === undefined ? undefined : lastAuthorLogin(runGit, dir, from, to, path);
    },
    log: deps.log,
  });
  const reviews = createReviewService({
    drafts: reviewDrafts,
    store: reviewStore,
    draftDir: (slug) => (proposals?.has(slug) ? proposals.dir(slug) : instances.dir(slug)),
    runGit,
    log: deps.log,
    mirror: sync,
    allDrafts: () => store.all(),
  });
  const publishing = createPublishing({
    reviews,
    requiredApprovals: projectRequiredApprovals(deps.projectDir, deps.log),
    api: remote.reviews,
    log: deps.log,
    pending: createSummaryStore(publishSummariesPath(deps.projectDir)),
  });
  const http = createDraftsHttp({
    service,
    instances,
    sessionUser: deps.sessionUser,
    agentOwner: deps.agentOwner,
    log: deps.log,
    reviews,
    ...(proposals === undefined ? {} : { proposals }),
    publishing,
  });
  const follow = setInterval(() => {
    service
      .followRemote()
      .catch(() => undefined)
      .then(() => proposals?.follow())
      .catch(() => undefined)
      .then(() => sync.follow())
      .catch(() => undefined)
      .then(() => publishing.follow())
      .catch(() => undefined);
  }, FOLLOW_REMOTE_MS);
  follow.unref();
  markDraftsAvailable();
  deps.log.info({ remote: remote.kind }, '[gitquire-drafts] drafts are on');
  return {
    http,
    service,
    reviews,
    instances,
    ...(proposals === undefined ? {} : { proposals }),
    store,
    stop: async () => {
      clearInterval(follow);
      sync.stop();
      await instances.stopAll();
    },
  };
}
