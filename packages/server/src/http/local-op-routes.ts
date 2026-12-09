import { type SpawnOptions, spawn } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  GqCliCommand,
  LocalOpAuthCancelRequestSchema,
  LocalOpAuthEmptySuccessSchema,
  type LocalOpAuthHostRequest,
  LocalOpAuthHostRequestSchema,
  LocalOpAuthSetIdentityRequestSchema,
  LocalOpAuthStatusSuccessSchema,
  okUserHomeDisplayPath,
  type ProblemType,
} from '@gitquire/core';
import { LOCAL_OP_PIPE_STDIO_OPTIONS } from '../child-process-options.ts';
import { writeGitIdentity } from '../git-identity.ts';
import type { ConcurrencyGuard } from '../local-op-security.ts';
import {
  type AuthEvent,
  createGhBinaryPathResolver,
  runDeviceFlowSubprocess,
  runGhDeviceLoginSubprocess,
} from '../local-ops/index.ts';
import { LocalOpSubprocessLifetime } from '../local-ops/subprocess-lifetime.ts';
import type { PinoLogger } from '../logger.ts';
import { readDeclaredGitHubHosts, resolveGitHubAuthHost } from '../share/git-context.ts';
import type { SyncEngine } from '../sync-engine.ts';
import { type ApiRouteGroup, type ApiRouteRecord, createApiRouteGroup } from './api-pipeline.ts';
import { catchErrors } from './catch-errors.ts';
import { createStreamingErrorWriter, errorResponse } from './error-response.ts';
import { withValidation } from './request-validation.ts';
import { successResponse } from './success-response.ts';

function onAuthCredentialLanded(getSyncEngine?: () => SyncEngine | null): void {
  const engine = getSyncEngine?.();
  if (!engine) return;
  void engine.notifyCredentialsChanged().catch(() => {});
  void engine.refreshPushPermission().catch(() => {});
}

export function resumeSyncOnAuthEvent(
  event: AuthEvent,
  getSyncEngine?: () => SyncEngine | null,
): void {
  if (event.type !== 'complete') return;
  onAuthCredentialLanded(getSyncEngine);
}

export interface LocalOpRouteDeps {
  declaredGitHubHosts?: ReadonlySet<string>;
  projectDir: string | undefined;
  contentDir: string;
  log: PinoLogger;
  checkLocalOpSecurity: (
    req: IncomingMessage,
    res: ServerResponse,
    opts: { handler: string },
  ) => boolean;
  localOpCliArgs: readonly string[] | undefined;
  localOpGuard: ConcurrencyGuard;
  getSyncEngine: (() => SyncEngine | null) | undefined;
  authStreamHeartbeatMs: number | undefined;
}

export function createLocalOpRoutes(
  deps: LocalOpRouteDeps,
): ApiRouteGroup & { shutdown(): Promise<void> } {
  const {
    projectDir,
    contentDir,
    log,
    checkLocalOpSecurity,
    localOpCliArgs,
    localOpGuard,
    getSyncEngine,
    authStreamHeartbeatMs,
  } = deps;
  const okCli = GqCliCommand.resolve({
    host: localOpCliArgs === undefined ? undefined : { cliArgs: localOpCliArgs },
  });

  function rejectDevFallback(
    res: ServerResponse,
    handler: string,
    type: ProblemType,
    command: readonly string[],
  ): boolean {
    const refused = okCli.refusalFor(command);
    if (refused === undefined) return false;
    errorResponse(res, 409, type, 'This dev build has no built CLI.', { handler, detail: refused });
    return true;
  }
  const subprocessLifetime = new LocalOpSubprocessLifetime();
  const resolveGhBinaryPath = createGhBinaryPathResolver(subprocessLifetime);

  const LOCAL_OP_TIMEOUT_MS = 10 * 60 * 1000;
  const LOCAL_OP_IGNORED_STDIO_OPTIONS: Pick<SpawnOptions, 'stdio'> = {
    stdio: 'ignore',
  };

  const LOCAL_OP_AUTH_LOGIN_KEY = '/api/local-op/auth/login';
  const LOCAL_OP_AUTH_STATUS_KEY = '/api/local-op/auth/status';
  const LOCAL_OP_AUTH_REPOS_KEY = '/api/local-op/auth/repos';
  const LOCAL_OP_AUTH_SIGNOUT_KEY = '/api/local-op/auth/signout';
  const LOCAL_OP_AUTH_GH_LOGIN_KEY = '/api/local-op/auth/gh-login';

  const LOCAL_OP_AUTH_SUBPROCESS_TIMEOUT_MS = 30_000;

  const AUTH_STREAM_HEARTBEAT_MS = authStreamHeartbeatMs ?? 15_000;

  const AUTH_DEVICE_FLOW_TIMEOUT_MS = 16 * 60 * 1000;

  const authProjectDir = projectDir ?? contentDir;
  const authDeclaredGitHubHosts = deps.declaredGitHubHosts ?? readDeclaredGitHubHosts();
  function resolveAuthHost(
    res: ServerResponse,
    handler: string,
    explicitHost: string | undefined,
  ): string | null {
    const result = resolveGitHubAuthHost(authProjectDir, explicitHost, authDeclaredGitHubHosts);
    if (result.kind === 'ok') return result.host;
    const rejectedHost = result.host;
    const detail =
      rejectedHost === null
        ? "The project's origin URL could not be parsed to determine its host. Set a supported origin URL or explicitly select a GitHub host."
        : `${rejectedHost} is not a declared GitHub host. If it runs GitHub Enterprise Server, declare git.hosts.${rejectedHost}.provider as github in ${okUserHomeDisplayPath('global.yml')} and restart GitQuire.`;
    errorResponse(
      res,
      409,
      'urn:ok:error:non-github-origin',
      'GitHub sign-in is unavailable for this host.',
      {
        handler,
        detail,
        extensions: { host: rejectedHost },
      },
    );
    return null;
  }

  type StreamingAuthController = { done: Promise<void>; cancel(): void };
  type InFlightAuthStream = { cancel(): void; notifyDisplaced(): void };
  const authLoginInFlight: { current: InFlightAuthStream | null } = { current: null };
  const authGhLoginInFlight: { current: InFlightAuthStream | null } = { current: null };

  function shutdown(): Promise<void> {
    return subprocessLifetime.shutdown();
  }

  function rejectShuttingDown(res: ServerResponse, handler: string, err?: unknown): boolean {
    if (!subprocessLifetime.stopped) return false;
    if (err !== undefined) log.debug({ err, handler }, '[local-op] error after server shutdown');
    errorResponse(res, 503, 'urn:ok:error:auth-failed', 'The server is shutting down.', {
      handler,
    });
    return true;
  }

  const DISPLACED_STREAM_MESSAGE = 'Sign-in was replaced by a newer sign-in attempt.';

  function streamAuthFlow(cfg: {
    res: ServerResponse;
    handler: string;
    guardKey: string;
    inFlight: { current: InFlightAuthStream | null };
    concurrentMessage: string;
    streamErrorMessage: string;
    makeFlow: (onEvent: (event: AuthEvent) => void) => StreamingAuthController;
  }): void {
    const { res, handler, guardKey, inFlight, concurrentMessage, streamErrorMessage, makeFlow } =
      cfg;

    if (rejectShuttingDown(res, handler)) return;

    if (!localOpGuard.tryAcquire(guardKey)) {
      const stale = inFlight.current;
      if (!stale) {
        console.error(
          JSON.stringify({
            event: 'ok-local-op:auth-flow-slot-no-controller',
            channel: 'auth',
            transport: 'http',
            handler,
          }),
        );
        errorResponse(res, 429, 'urn:ok:error:concurrent-operation', concurrentMessage, {
          handler,
          extraHeaders: { 'Retry-After': '5' },
        });
        return;
      }
      stale.notifyDisplaced();
      stale.cancel();
      inFlight.current = null;
      console.warn(
        JSON.stringify({
          event: 'ok-local-op:idempotent-start-replaced-stale-slot',
          channel: 'auth',
          transport: 'http',
          handler,
        }),
      );
    }

    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson',
      'Transfer-Encoding': 'chunked',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-cache',
    });
    const writeStreamError = createStreamingErrorWriter(res, handler);

    const writeLine = (line: string): void => {
      if (res.writableEnded || res.destroyed) return;
      try {
        res.write(line);
      } catch {}
    };

    let heartbeat: ReturnType<typeof setInterval> | null = setInterval(() => {
      writeLine(`${JSON.stringify({ type: 'ping' })}\n`);
    }, AUTH_STREAM_HEARTBEAT_MS);
    heartbeat.unref();
    const stopHeartbeat = (): void => {
      if (heartbeat === null) return;
      clearInterval(heartbeat);
      heartbeat = null;
    };

    const flow = makeFlow((event: AuthEvent) => {
      if (subprocessLifetime.stopped) return;
      if (event.type === 'error') {
        writeStreamError(500, 'urn:ok:error:auth-failed', streamErrorMessage, {
          cause: event.message ? new Error(event.message) : undefined,
        });
        return;
      }
      resumeSyncOnAuthEvent(event, getSyncEngine);
      writeLine(`${JSON.stringify(event)}\n`);
    });
    const slot: InFlightAuthStream = {
      cancel: () => {
        flow.cancel();
      },
      notifyDisplaced: () => {
        stopHeartbeat();
        if (res.writableEnded || res.destroyed) return;
        writeStreamError(409, 'urn:ok:error:concurrent-operation', DISPLACED_STREAM_MESSAGE);
      },
    };
    inFlight.current = slot;

    const onClientClose = () => {
      stopHeartbeat();
      if (inFlight.current !== slot) return;
      console.warn(
        JSON.stringify({
          event: 'ok-local-op:auth-stream-detached',
          channel: 'auth',
          transport: 'http',
          handler,
        }),
      );
    };
    res.on('close', onClientClose);

    const finish = () => {
      stopHeartbeat();
      res.off('close', onClientClose);
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.end();
        } catch {}
      }
      if (inFlight.current === slot) {
        inFlight.current = null;
        localOpGuard.release(guardKey);
      }
    };
    subprocessLifetime.track(flow.done.then(finish, finish));
  }

  const HANDLE_LOCAL_OP_AUTH_LOGIN = 'local-op-auth-login';
  const handleLocalOpAuthLogin = withValidation(
    LocalOpAuthHostRequestSchema,
    handleLocalOpAuthLoginInner,
    {
      handler: HANDLE_LOCAL_OP_AUTH_LOGIN,
      method: 'POST',
      preBodyGate: (req, res) =>
        checkLocalOpSecurity(req, res, { handler: HANDLE_LOCAL_OP_AUTH_LOGIN }),
    },
  );
  async function handleLocalOpAuthLoginInner(
    _req: IncomingMessage,
    res: ServerResponse,
    body: LocalOpAuthHostRequest,
  ): Promise<void> {
    if (rejectShuttingDown(res, HANDLE_LOCAL_OP_AUTH_LOGIN)) return;
    const host = resolveAuthHost(res, HANDLE_LOCAL_OP_AUTH_LOGIN, body.host);
    if (host === null) return;
    if (
      rejectDevFallback(res, HANDLE_LOCAL_OP_AUTH_LOGIN, 'urn:ok:error:auth-failed', [
        'auth',
        'login',
      ])
    ) {
      return;
    }
    streamAuthFlow({
      res,
      handler: HANDLE_LOCAL_OP_AUTH_LOGIN,
      guardKey: LOCAL_OP_AUTH_LOGIN_KEY,
      inFlight: authLoginInFlight,
      concurrentMessage: 'An auth login operation is already in progress.',
      streamErrorMessage: 'Auth subprocess reported an error.',
      makeFlow: (onEvent) =>
        runDeviceFlowSubprocess({
          lifetime: subprocessLifetime,
          cli: okCli,
          cwd: authProjectDir,
          host,
          timeoutMs: AUTH_DEVICE_FLOW_TIMEOUT_MS,
          onEvent,
        }),
    });
  }

  const HANDLE_LOCAL_OP_AUTH_GH_LOGIN = 'local-op-auth-gh-login';
  const handleLocalOpAuthGhLogin = withValidation(
    LocalOpAuthHostRequestSchema,
    async (_req, res, body) => {
      if (rejectShuttingDown(res, HANDLE_LOCAL_OP_AUTH_GH_LOGIN)) return;
      const host = resolveAuthHost(res, HANDLE_LOCAL_OP_AUTH_GH_LOGIN, body.host);
      if (host === null) return;
      const finish = subprocessLifetime.begin();
      try {
        const ghPath = await resolveGhBinaryPath();
        if (rejectShuttingDown(res, HANDLE_LOCAL_OP_AUTH_GH_LOGIN)) return;
        if (ghPath === null) {
          errorResponse(
            res,
            400,
            'urn:ok:error:auth-failed',
            'The GitHub CLI (gh) is not installed.',
            { handler: HANDLE_LOCAL_OP_AUTH_GH_LOGIN },
          );
          return;
        }

        streamAuthFlow({
          res,
          handler: HANDLE_LOCAL_OP_AUTH_GH_LOGIN,
          guardKey: LOCAL_OP_AUTH_GH_LOGIN_KEY,
          inFlight: authGhLoginInFlight,
          concurrentMessage: 'A gh sign-in is already in progress.',
          streamErrorMessage: 'gh sign-in reported an error.',
          makeFlow: (onEvent) =>
            runGhDeviceLoginSubprocess({
              lifetime: subprocessLifetime,
              host,
              ghPath,
              cwd: authProjectDir,
              timeoutMs: AUTH_DEVICE_FLOW_TIMEOUT_MS,
              onEvent,
            }),
        });
      } finally {
        finish();
      }
    },
    {
      handler: HANDLE_LOCAL_OP_AUTH_GH_LOGIN,
      method: 'POST',
      preBodyGate: (req, res) =>
        checkLocalOpSecurity(req, res, { handler: HANDLE_LOCAL_OP_AUTH_GH_LOGIN }),
    },
  );

  const HANDLE_LOCAL_OP_AUTH_CANCEL = 'local-op-auth-cancel';
  const handleLocalOpAuthCancel = withValidation(
    LocalOpAuthCancelRequestSchema,
    catchErrors(
      async (_req, res, body) => {
        const target =
          body.channel === 'gh-login'
            ? { inFlight: authGhLoginInFlight, guardKey: LOCAL_OP_AUTH_GH_LOGIN_KEY }
            : { inFlight: authLoginInFlight, guardKey: LOCAL_OP_AUTH_LOGIN_KEY };
        const flow = target.inFlight.current;
        if (flow) {
          flow.cancel();
          target.inFlight.current = null;
          localOpGuard.release(target.guardKey);
        }
        successResponse(
          res,
          200,
          LocalOpAuthEmptySuccessSchema,
          {},
          { handler: HANDLE_LOCAL_OP_AUTH_CANCEL },
        );
      },
      { handler: HANDLE_LOCAL_OP_AUTH_CANCEL, title: 'Failed to cancel the sign-in.' },
    ),
    {
      handler: HANDLE_LOCAL_OP_AUTH_CANCEL,
      method: 'POST',
      preBodyGate: (req, res) =>
        checkLocalOpSecurity(req, res, { handler: HANDLE_LOCAL_OP_AUTH_CANCEL }),
    },
  );

  const HANDLE_LOCAL_OP_AUTH_STATUS = 'local-op-auth-status';
  const handleLocalOpAuthStatus = withValidation(
    LocalOpAuthHostRequestSchema,
    async (_req, res, body) => {
      if (rejectShuttingDown(res, HANDLE_LOCAL_OP_AUTH_STATUS)) return;
      const host = resolveAuthHost(res, HANDLE_LOCAL_OP_AUTH_STATUS, body.host);
      if (host === null) return;

      if (!localOpGuard.tryAcquire(LOCAL_OP_AUTH_STATUS_KEY)) {
        errorResponse(
          res,
          429,
          'urn:ok:error:concurrent-operation',
          'An auth status operation is already in progress.',
          { handler: HANDLE_LOCAL_OP_AUTH_STATUS, extraHeaders: { 'Retry-After': '5' } },
        );
        return;
      }

      const finish = subprocessLifetime.begin();
      try {
        const invocation = okCli.spawn(['auth', 'status', '--json', '--host', host], process.env);
        if ('refused' in invocation) throw new Error(invocation.refused);

        const output = await new Promise<string>((resolve, reject) => {
          const child = subprocessLifetime.spawn(() =>
            spawn(invocation.command, invocation.args, {
              ...LOCAL_OP_PIPE_STDIO_OPTIONS,
              env: invocation.env,
              cwd: authProjectDir,
            }),
          );
          let settled = false;
          const killTimer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try {
              child.kill('SIGKILL');
            } catch {}
            child.stdout.destroy();
            child.stderr.destroy();
            reject(
              new Error(
                `auth status subprocess timed out after ${LOCAL_OP_AUTH_SUBPROCESS_TIMEOUT_MS}ms`,
              ),
            );
          }, LOCAL_OP_AUTH_SUBPROCESS_TIMEOUT_MS);
          killTimer.unref?.();
          const chunks: Buffer[] = [];
          child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
          child.on('close', () => {
            if (settled) return;
            settled = true;
            clearTimeout(killTimer);
            resolve(Buffer.concat(chunks).toString('utf-8'));
          });
          child.on('error', (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(killTimer);
            reject(err);
          });
        });

        const lines = output
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        let parsed: unknown = null;
        for (let i = lines.length - 1; i >= 0; i--) {
          try {
            parsed = JSON.parse(lines[i] as string);
            break;
          } catch {}
        }
        if (rejectShuttingDown(res, HANDLE_LOCAL_OP_AUTH_STATUS)) return;
        const ghAvailable = (await resolveGhBinaryPath()) !== null;
        if (rejectShuttingDown(res, HANDLE_LOCAL_OP_AUTH_STATUS)) return;
        if (parsed !== null) {
          successResponse(
            res,
            200,
            LocalOpAuthStatusSuccessSchema,
            { ...(parsed as Record<string, unknown>), ghAvailable },
            { handler: HANDLE_LOCAL_OP_AUTH_STATUS },
          );
        } else {
          successResponse(
            res,
            200,
            LocalOpAuthStatusSuccessSchema,
            { authenticated: false, ghAvailable },
            { handler: HANDLE_LOCAL_OP_AUTH_STATUS },
          );
        }
      } catch (err) {
        if (rejectShuttingDown(res, HANDLE_LOCAL_OP_AUTH_STATUS, err)) return;
        errorResponse(res, 500, 'urn:ok:error:auth-failed', 'Auth status check failed.', {
          handler: HANDLE_LOCAL_OP_AUTH_STATUS,
          cause: err,
        });
      } finally {
        localOpGuard.release(LOCAL_OP_AUTH_STATUS_KEY);
        finish();
      }
    },
    {
      handler: HANDLE_LOCAL_OP_AUTH_STATUS,
      method: 'POST',
      preBodyGate: (req, res) =>
        checkLocalOpSecurity(req, res, { handler: HANDLE_LOCAL_OP_AUTH_STATUS }),
    },
  );

  const HANDLE_LOCAL_OP_AUTH_REPOS = 'local-op-auth-repos';
  const handleLocalOpAuthRepos = withValidation(
    LocalOpAuthHostRequestSchema,
    handleLocalOpAuthReposInner,
    {
      handler: HANDLE_LOCAL_OP_AUTH_REPOS,
      method: 'POST',
      preBodyGate: (req, res) =>
        checkLocalOpSecurity(req, res, { handler: HANDLE_LOCAL_OP_AUTH_REPOS }),
    },
  );
  async function handleLocalOpAuthReposInner(
    _req: IncomingMessage,
    res: ServerResponse,
    body: LocalOpAuthHostRequest,
  ): Promise<void> {
    if (rejectShuttingDown(res, HANDLE_LOCAL_OP_AUTH_REPOS)) return;
    const host = resolveAuthHost(res, HANDLE_LOCAL_OP_AUTH_REPOS, body.host);
    if (host === null) return;

    if (!localOpGuard.tryAcquire(LOCAL_OP_AUTH_REPOS_KEY)) {
      errorResponse(
        res,
        429,
        'urn:ok:error:concurrent-operation',
        'An auth repos operation is already in progress.',
        { handler: HANDLE_LOCAL_OP_AUTH_REPOS, extraHeaders: { 'Retry-After': '5' } },
      );
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson',
      'Transfer-Encoding': 'chunked',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-cache',
    });

    const writeStreamError = createStreamingErrorWriter(res, HANDLE_LOCAL_OP_AUTH_REPOS);

    const invocation = okCli.spawn(['auth', 'repos', '--json', '--host', host], process.env);
    if ('refused' in invocation) throw new Error(invocation.refused);

    let settled = false;
    let stdoutBuffer = '';
    const finish = subprocessLifetime.begin();
    const child = (() => {
      try {
        return subprocessLifetime.spawn(() =>
          spawn(invocation.command, invocation.args, {
            ...LOCAL_OP_PIPE_STDIO_OPTIONS,
            env: invocation.env,
            cwd: authProjectDir,
          }),
        );
      } catch (err) {
        finish();
        localOpGuard.release(LOCAL_OP_AUTH_REPOS_KEY);
        throw err;
      }
    })();

    const killTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGKILL');
      } catch {}
      child.stdout.destroy();
      child.stderr.destroy();
      if (!res.writableEnded) {
        writeStreamError(
          500,
          'urn:ok:error:auth-failed',
          `Auth repos subprocess timed out after ${LOCAL_OP_TIMEOUT_MS}ms.`,
        );
      }
      res.end();
      localOpGuard.release(LOCAL_OP_AUTH_REPOS_KEY);
    }, LOCAL_OP_TIMEOUT_MS);
    killTimer.unref?.();

    child.stdout.on('data', (chunk: Buffer) => {
      if (subprocessLifetime.stopped) return;
      stdoutBuffer += chunk.toString('utf-8');
      const lines = stdoutBuffer.split('\n');
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        let evt: { type?: unknown; message?: unknown } | null = null;
        try {
          evt = JSON.parse(line) as { type?: unknown; message?: unknown };
        } catch {}
        if (evt && evt.type === 'error') {
          const detail = typeof evt.message === 'string' ? evt.message : undefined;
          writeStreamError(
            500,
            'urn:ok:error:auth-failed',
            'Auth repos subprocess reported an error.',
            { detail },
          );
          continue;
        }
        if (!res.writableEnded && !res.destroyed) {
          try {
            res.write(`${line}\n`);
          } catch {}
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      log.debug({ msg: chunk.toString('utf-8').trim() }, '[local-op/auth/repos] stderr');
    });

    child.on('close', (code) => {
      finish();
      clearTimeout(killTimer);
      if (!settled) {
        settled = true;
        if (code !== 0 && !res.writableEnded) {
          writeStreamError(
            500,
            'urn:ok:error:auth-failed',
            `Auth repos subprocess exited with code ${code}.`,
          );
        }
        res.end();
        localOpGuard.release(LOCAL_OP_AUTH_REPOS_KEY);
      }
    });

    child.on('error', (err) => {
      clearTimeout(killTimer);
      if (!settled) {
        settled = true;
        if (!res.writableEnded) {
          writeStreamError(
            500,
            'urn:ok:error:auth-failed',
            'Failed to spawn the auth repos subprocess.',
            { cause: err },
          );
          res.end();
        }
        localOpGuard.release(LOCAL_OP_AUTH_REPOS_KEY);
      }
    });

    res.on('close', () => {
      if (!settled) {
        settled = true;
        clearTimeout(killTimer);
        if (!subprocessLifetime.stopped) child.kill('SIGTERM');
        localOpGuard.release(LOCAL_OP_AUTH_REPOS_KEY);
      }
    });
  }

  const HANDLE_LOCAL_OP_AUTH_SIGNOUT = 'local-op-auth-signout';
  const handleLocalOpAuthSignout = withValidation(
    LocalOpAuthHostRequestSchema,
    async (_req, res, body) => {
      if (rejectShuttingDown(res, HANDLE_LOCAL_OP_AUTH_SIGNOUT)) return;
      const host = body.host ?? resolveAuthHost(res, HANDLE_LOCAL_OP_AUTH_SIGNOUT, undefined);
      if (host === null) return;
      if (
        rejectDevFallback(res, HANDLE_LOCAL_OP_AUTH_SIGNOUT, 'urn:ok:error:auth-failed', [
          'auth',
          'signout',
        ])
      ) {
        return;
      }

      if (!localOpGuard.tryAcquire(LOCAL_OP_AUTH_SIGNOUT_KEY)) {
        errorResponse(
          res,
          429,
          'urn:ok:error:concurrent-operation',
          'An auth signout operation is already in progress.',
          { handler: HANDLE_LOCAL_OP_AUTH_SIGNOUT, extraHeaders: { 'Retry-After': '5' } },
        );
        return;
      }

      const finish = subprocessLifetime.begin();
      try {
        const invocation = okCli.spawn(['auth', 'signout', '--host', host], process.env);
        if ('refused' in invocation) throw new Error(invocation.refused);

        await new Promise<void>((resolve, reject) => {
          const child = subprocessLifetime.spawn(() =>
            spawn(invocation.command, invocation.args, {
              ...LOCAL_OP_IGNORED_STDIO_OPTIONS,
              env: invocation.env,
              cwd: authProjectDir,
            }),
          );
          let settled = false;
          const killTimer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try {
              child.kill('SIGKILL');
            } catch {}
            reject(
              new Error(
                `auth signout subprocess timed out after ${LOCAL_OP_AUTH_SUBPROCESS_TIMEOUT_MS}ms`,
              ),
            );
          }, LOCAL_OP_AUTH_SUBPROCESS_TIMEOUT_MS);
          killTimer.unref?.();
          child.on('close', () => {
            if (settled) return;
            settled = true;
            clearTimeout(killTimer);
            resolve();
          });
          child.on('error', (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(killTimer);
            reject(err);
          });
        });

        if (rejectShuttingDown(res, HANDLE_LOCAL_OP_AUTH_SIGNOUT)) return;
        successResponse(
          res,
          200,
          LocalOpAuthEmptySuccessSchema,
          {},
          {
            handler: HANDLE_LOCAL_OP_AUTH_SIGNOUT,
          },
        );
      } catch (err) {
        if (rejectShuttingDown(res, HANDLE_LOCAL_OP_AUTH_SIGNOUT, err)) return;
        errorResponse(res, 500, 'urn:ok:error:auth-failed', 'Auth signout failed.', {
          handler: HANDLE_LOCAL_OP_AUTH_SIGNOUT,
          cause: err,
        });
      } finally {
        localOpGuard.release(LOCAL_OP_AUTH_SIGNOUT_KEY);
        finish();
      }
    },
    {
      handler: HANDLE_LOCAL_OP_AUTH_SIGNOUT,
      method: 'POST',
      preBodyGate: (req, res) =>
        checkLocalOpSecurity(req, res, { handler: HANDLE_LOCAL_OP_AUTH_SIGNOUT }),
    },
  );

  const LOCAL_OP_AUTH_SET_IDENTITY_KEY = '/api/local-op/auth/set-identity';

  const HANDLE_LOCAL_OP_AUTH_SET_IDENTITY = 'local-op-auth-set-identity';
  const handleLocalOpAuthSetIdentity = withValidation(
    LocalOpAuthSetIdentityRequestSchema,
    async (_req, res, body) => {
      const name = body.name.trim();
      const email = body.email.trim();

      if (!projectDir) {
        errorResponse(res, 503, 'urn:ok:error:no-project-dir', 'No project directory configured.', {
          handler: HANDLE_LOCAL_OP_AUTH_SET_IDENTITY,
        });
        return;
      }

      if (!localOpGuard.tryAcquire(LOCAL_OP_AUTH_SET_IDENTITY_KEY)) {
        errorResponse(
          res,
          429,
          'urn:ok:error:concurrent-operation',
          'A set-identity operation is already in progress.',
          { handler: HANDLE_LOCAL_OP_AUTH_SET_IDENTITY, extraHeaders: { 'Retry-After': '5' } },
        );
        return;
      }

      try {
        writeGitIdentity(projectDir, name, email);
        void getSyncEngine?.()
          ?.refreshIdentity()
          .catch(() => {});
        successResponse(
          res,
          200,
          LocalOpAuthEmptySuccessSchema,
          {},
          {
            handler: HANDLE_LOCAL_OP_AUTH_SET_IDENTITY,
          },
        );
      } catch (err) {
        errorResponse(res, 500, 'urn:ok:error:internal-server-error', 'Set-identity failed.', {
          handler: HANDLE_LOCAL_OP_AUTH_SET_IDENTITY,
          cause: err,
        });
      } finally {
        localOpGuard.release(LOCAL_OP_AUTH_SET_IDENTITY_KEY);
      }
    },
    {
      handler: HANDLE_LOCAL_OP_AUTH_SET_IDENTITY,
      method: 'POST',
      preBodyGate: (req, res) =>
        checkLocalOpSecurity(req, res, { handler: HANDLE_LOCAL_OP_AUTH_SET_IDENTITY }),
    },
  );

  const routes = {
    '/api/local-op/auth/login': handleLocalOpAuthLogin,
    '/api/local-op/auth/status': handleLocalOpAuthStatus,
    '/api/local-op/auth/gh-login': handleLocalOpAuthGhLogin,
    '/api/local-op/auth/cancel': handleLocalOpAuthCancel,
    '/api/local-op/auth/repos': handleLocalOpAuthRepos,
    '/api/local-op/auth/signout': handleLocalOpAuthSignout,
    '/api/local-op/auth/set-identity': handleLocalOpAuthSetIdentity,
  } satisfies ApiRouteRecord;

  return {
    ...createApiRouteGroup(routes, {
      mutatingPrefixes: ['/api/local-op/'],
      dynamic: {
        prefix: '/api/local-op/',
        template: '/api/local-op/:op',
        dispatch: () => undefined,
      },
    }),
    shutdown,
  };
}
