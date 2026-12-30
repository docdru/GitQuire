import { execFileSync } from 'node:child_process';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { DEFAULT_NAMING_RULE, NAMING_RULES } from '@gitquire/core/gitquire/naming';
import { checkPushPermission, type DetectGhFn } from '../github-permissions.ts';
import type { AccessGate, GateLogger } from './access-gate.ts';
import { principalFromUser } from './access-gate.ts';
import { ensureAgentsFile } from './agents-file.ts';
import {
  createBehindFrontDoorGate,
  resolveBehindFrontDoorSettings,
} from './behind-front-door-gate.ts';
import { createChatFromEnv } from './chat/setup.ts';
import { type DoorSyncConfig, fetchDoorToken, resolveDoorSyncConfig } from './door-token.ts';
import { isOpen } from './drafts/model.ts';
import type { RepoSyncConfig } from './drafts/setup.ts';
import {
  createDrafts,
  type Drafts,
  isDraftInstance,
  type LiveServerHandle,
} from './drafts/setup.ts';
import { createForgejoPullsClient } from './forgejo-pulls.ts';
import {
  type CheckPushPermissionFn,
  createGitHubAppClient,
  type GitHubAppClient,
  type InstallationTokenManager,
  type RetryOptions,
  retryWhileUnavailable,
  startInstallationTokenManager,
} from './github-app.ts';
import { createGitHubPullsClient, type GitHubDraftsClient } from './github-pulls.ts';
import { createForgejoRepoClient } from './host/forgejo-repo.ts';
import { hostNamesFromEnv, setHostNames } from './host/names.ts';
import type { HostNames } from './host/types.ts';
import { startedByFrontDoor } from './internal-request.ts';
import { unknownNamingValue } from './naming.ts';
import type { ScanFilter } from './page-scan.ts';
import { setSessionPrincipalResolver } from './principal-directory.ts';
import { createStopStateRoute, projectStopState } from './process-pool/stop-state.ts';
import {
  bootstrapRepository,
  ensureAutoSyncMode,
  isWikiSetUp,
  runGitSync,
  shareFolderFiles,
} from './repo-bootstrap.ts';
import { createRepoPin, type RepoPin } from './repo-pin.ts';
import type { RequestPerson } from './request-person.ts';
import { createGitQuireRoutes } from './routes.ts';
import { setAdminResolver } from './settings-admin.ts';
import { createSyncNowRoute } from './status/sync-now-route.ts';
import type { SyncStatusSource } from './status/sync-summary.ts';
import { createWikiStatusRoute, wikiProcessStatus } from './status/wiki-status.ts';

export type { AccessGate } from './access-gate.ts';

export { GitHubAppConfigError, GitHubUnavailableError } from './github-app.ts';

function doorRepoClient(door: DoorSyncConfig, retry?: RetryOptions): GitHubAppClient {
  const repoInfo =
    door.host === 'forgejo'
      ? createForgejoRepoClient(
          {
            repo: door.repo,
            branch: door.branch,
            webUrl: door.webUrl,
            apiUrl: door.apiUrl,
            gitHost: door.gitHost,
            botToken: undefined,
            repoToken: '',
          },
          { retry },
        ).repoInfo
      : createGitHubAppClient(
          {
            appId: '',
            privateKeyPem: '',
            repo: door.repo,
            branch: door.branch,
            githubApiUrl: door.apiUrl,
            githubWebUrl: door.webUrl,
            gitHost: door.gitHost,
          },
          { retry },
        ).repoInfo;
  return {
    mintInstallationToken: () => retryWhileUnavailable(() => fetchDoorToken(door.socket), retry),
    repoInfo,
  };
}

export { HostConfigError } from './host/names.ts';
export { RepoNameError } from './repo-ref.ts';

type Env = Readonly<Record<string, string | undefined>>;

export function configureHostFromEnv(env: Env): HostNames {
  const names = hostNamesFromEnv(env);
  setHostNames(names);
  return names;
}

export function createAccessGateFromEnv(env: Env, log: GateLogger): AccessGate | undefined {
  if (!startedByFrontDoor()) return undefined;
  const settings = resolveBehindFrontDoorSettings(env);
  log.info(
    { repo: settings.repo ?? null },
    '[gitquire-auth] behind the front door: only requests with the internal secret are served, the person comes from the front door',
  );
  const gate = createBehindFrontDoorGate(settings, { log });
  installRequestPerson(gate);
  return gate;
}

export function installRequestPerson(
  person: Pick<RequestPerson, 'sessionUser' | 'isAdminRequest'>,
): void {
  setSessionPrincipalResolver((req) => {
    const user = person.sessionUser(req);
    return user === undefined ? undefined : principalFromUser(user);
  });
  setAdminResolver(person.isAdminRequest);
}

export async function startGitHubAppTokensFromEnv(
  env: Env,
  log: GateLogger,
): Promise<InstallationTokenManager | undefined> {
  const door = resolveDoorSyncConfig(env);
  if (door === undefined) return undefined;
  return startInstallationTokenManager(
    door,
    doorRepoClient(door, {
      onRetry: (err, attempt, delayMs) =>
        log.warn({ attempt, delayMs, reason: err.message }, '[gitquire-host] no token yet'),
    }),
    { log, startMessage: "[gitquire-host] using the front door's token for this wiki" },
  );
}

export function doorSyncPinFromEnv(
  env: Env,
  manager: InstallationTokenManager | undefined,
  projectDir: string,
  log: GateLogger,
): RepoPin | undefined {
  const door = resolveDoorSyncConfig(env);
  if (door === undefined || door.repoId === undefined || manager === undefined) return undefined;
  return createRepoPin(
    {
      repoId: door.repoId,
      repo: door.repo,
      apiUrl: door.apiUrl,
      originUrl: () => readOriginUrl(projectDir),
    },
    { token: () => manager.current(), log },
  );
}

function readOriginUrl(projectDir: string): string | undefined {
  try {
    const url = runGitSync(['config', '--get', 'remote.origin.url'], projectDir).trim();
    return url === '' ? undefined : url;
  } catch {
    return undefined;
  }
}

export function withGitHubAppPushCheck(
  manager: InstallationTokenManager | undefined,
): CheckPushPermissionFn | undefined {
  return manager?.wrapCheckPushPermission(checkPushPermission);
}

export function withGitHubAppToken(
  manager: InstallationTokenManager | undefined,
  detectGh: DetectGhFn | undefined,
): DetectGhFn | undefined {
  return manager === undefined ? detectGh : manager.wrapDetectGh(detectGh);
}

interface GitQuireBootstrapResult {
  configured: boolean;
  message: string;
}

export async function runGitQuireBootstrap(
  dir: string,
  env: Env,
  initProject: (dir: string) => void,
  warn: (message: string) => void = () => {},
): Promise<GitQuireBootstrapResult> {
  const door = resolveDoorSyncConfig(env);
  if (door === undefined) {
    return {
      configured: false,
      message: 'A wiki folder is set up only by the front door, which names its repository.',
    };
  }
  const client = doorRepoClient(door, {
    onRetry: (err: Error, attempt: number, delayMs: number) =>
      warn(`${err.message} Retrying in ${Math.round(delayMs / 1000)} s (attempt ${attempt}).`),
  });
  const outcome = await bootstrapRepository(dir, door, client);
  runGitSync(['config', 'fetch.prune', 'true'], dir);
  const newCopy = !isWikiSetUp(dir);
  if (newCopy) initProject(dir);
  shareFolderFiles(dir, { newCopy });
  configureHostFromEnv(env);
  ensureAutoSyncMode(dir);
  const repo = `${door.repo.owner}/${door.repo.name}`;
  const what =
    outcome.action === 'cloned'
      ? `Cloned ${repo} (${outcome.branch})`
      : outcome.action === 'initialized-empty'
        ? `${repo} is empty; started branch ${outcome.branch}`
        : `Using the existing checkout of ${repo}`;
  return { configured: true, message: `${what}.` };
}

export function initProjectWithCli(cliArgs: readonly string[]): (dir: string) => void {
  return (dir) => {
    execFileSync(cliArgs[0] ?? process.execPath, [...cliArgs.slice(1), 'init', '--local-only'], {
      cwd: dir,
      stdio: 'inherit',
    });
  };
}

const INTERACTIVE_RETRY_DELAYS_MS = [500, 2000] as const;

interface RepoSync {
  config: RepoSyncConfig;
  client: (token: () => string | undefined) => GitHubDraftsClient;
}

function repoSyncFromEnv(env: Env): RepoSync | undefined {
  const door = resolveDoorSyncConfig(env);
  if (door === undefined) return undefined;
  return {
    config: {
      host: door.host,
      repo: door.repo,
      branch: door.branch,
      gitHost: door.gitHost,
      webUrl: door.webUrl,
    },
    client: (token) =>
      door.host === 'forgejo'
        ? createForgejoPullsClient(door.repo, {
            token,
            apiUrl: door.apiUrl,
            retry: { delaysMs: INTERACTIVE_RETRY_DELAYS_MS },
          })
        : createGitHubPullsClient(door.repo, {
            token,
            apiUrl: door.apiUrl,
            retry: { delaysMs: INTERACTIVE_RETRY_DELAYS_MS },
          }),
  };
}

function warnOnUnknownNaming(env: Env, log: GateLogger): void {
  const value = unknownNamingValue(env);
  if (value === undefined) return;
  log.warn(
    { value },
    `[gitquire] GITQUIRE_NAMING is not one of ${NAMING_RULES.join(', ')}; using ${DEFAULT_NAMING_RULE}`,
  );
}

function writeAgentsFile(env: Env, dir: string, log: GateLogger): void {
  try {
    const outcome = ensureAgentsFile(dir, env);
    if (outcome === 'created' || outcome === 'updated') {
      log.info({ outcome }, `[gitquire] ${outcome} the GitQuire section of AGENTS.md`);
    }
  } catch (err) {
    log.warn({ err }, '[gitquire] could not write the GitQuire section of AGENTS.md');
  }
}

export function createGitQuireHttp(
  env: Env,
  options: {
    projectDir: string;
    contentDir?: string;
    gate: AccessGate | undefined;
    tokens: InstallationTokenManager | undefined;
    log: GateLogger;
    cli?: readonly string[];
    liveServer?: LiveServerHandle;
    ownPort?: () => number | undefined;
    repoPin?: RepoPin;
    syncStatus?: () => SyncStatusSource | null | undefined;
  },
): GitQuireHttp {
  warnOnUnknownNaming(env, options.log);
  const repoSync = options.tokens === undefined ? undefined : repoSyncFromEnv(env);
  const pulls =
    repoSync === undefined || options.tokens === undefined
      ? undefined
      : repoSync.client(options.tokens.current);
  const appConfig = repoSync?.config;
  const gate = options.gate;
  const drafts: Drafts | undefined =
    gate === undefined
      ? undefined
      : createDrafts({
          env,
          projectDir: options.projectDir,
          log: options.log,
          sessionUser: gate.sessionUser,
          agentOwner: gate.agentOwner,
          appConfig,
          client: pulls,
          token: () => options.tokens?.current(),
          cli: options.cli ?? [process.execPath, process.argv[1] ?? ''],
          initProject: initProjectWithCli(options.cli ?? [process.execPath, process.argv[1] ?? '']),
          liveServer: options.liveServer,
          repoPin: options.repoPin,
        });
  if (!isDraftInstance(env))
    writeAgentsFile(env, options.contentDir ?? options.projectDir, options.log);
  let contentFilter: ScanFilter | undefined;
  const routes = createGitQuireRoutes({
    projectDir: options.projectDir,
    contentDir: options.contentDir,
    contentFilter: () => contentFilter,
    log: options.log,
    pulls,
    baseBranch: appConfig?.branch,
    sessionUser: gate?.sessionUser,
    extraMentions:
      drafts === undefined
        ? undefined
        : () => [...drafts.service.reviewMentions(), ...drafts.reviews.mentions()],
    notify: !isDraftInstance(env),
    chatSettings: !isDraftInstance(env),
  });
  const chat =
    gate === undefined || isDraftInstance(env)
      ? undefined
      : createChatFromEnv(env, {
          projectDir: options.projectDir,
          sessionUser: gate.sessionUser,
          log: options.log,
          ownPort: options.ownPort,
        });
  const stopState = createStopStateRoute(() =>
    projectStopState(
      options.projectDir,
      runGitSync,
      drafts === undefined ? async () => ({ pushedAndClean: true }) : drafts.instances.stopState,
    ),
  );
  const status = createWikiStatusRoute(() =>
    wikiProcessStatus({
      drafts:
        drafts === undefined
          ? undefined
          : {
              openCount: () => drafts.store.all().filter(isOpen).length,
              running: drafts.instances.running,
              pid: drafts.instances.pid,
              busyAnswers: drafts.http.busyAnswers,
            },
      syncStatus: () => options.syncStatus?.(),
    }),
  );
  const syncNow = createSyncNowRoute(() => options.liveServer?.current?.sync?.() ?? false);
  return {
    handleRequest: (req, res) =>
      (gate?.handleRequest(req, res) ?? false) ||
      stopState(req, res) ||
      status(req, res) ||
      syncNow(req, res) ||
      (drafts?.http.handleRequest(req, res) ?? false) ||
      (chat?.handle(req, res) ?? false) ||
      routes.handle(req, res),
    admitUpgrade: (req, socket) => gate?.admitUpgrade(req, socket) ?? true,
    routeUpgrade: (req, socket, head) => drafts?.http.handleUpgrade(req, socket, head) ?? false,
    useContentFilter: (filter) => {
      contentFilter = filter;
    },
    stopChildren: async () => {
      await drafts?.stop();
    },
  };
}

export interface GitQuireHttp extends Pick<AccessGate, 'handleRequest' | 'admitUpgrade'> {
  routeUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean;
  useContentFilter: (filter: ScanFilter) => void;
  stopChildren: () => Promise<void>;
}
