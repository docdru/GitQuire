import type { Server as HttpServer, IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Hocuspocus } from '@hocuspocus/server';
import type { WebSocketServer } from 'ws';
import type { AgentFocusBroadcaster } from './agent-focus.ts';
import type { AgentPresenceBroadcaster } from './agent-presence.ts';
import type { AgentSessionManager } from './agent-sessions.ts';
import { createCollaborationHost } from './collaboration-host.ts';
import type { GitQuireHttp } from './gitquire/index.ts';
import { createContentDispatch } from './http/content-dispatch.ts';
import { errorResponse } from './http/error-response.ts';
import {
  admitRequestSurface,
  createHttpApp,
  type HealthProvider,
  type NativeApiHandle,
} from './http/http-app.ts';
import { createMcpDispatch } from './http/mcp-route.ts';
import {
  buildIngressPolicy,
  type IngressPolicy,
  tripsForwardedHeaderTripwire,
  warnForwardedHeaderRefusalOnce,
} from './ingress-policy.ts';
import type { PinoLogger } from './logger.ts';
import type { MaintenanceCoordinator } from './maintenance-coordinator.ts';
import type { McpHttpHandler } from './mcp-http.ts';

export type { ReadinessState } from './http/http-app.ts';

const HEALTH_PATHS: ReadonlySet<string | undefined> = new Set(['/healthz', '/readyz']);

export interface MountMcpAndApiOptions {
  httpServer: HttpServer;
  hocuspocus: Hocuspocus;
  mcpHttpHandler?: McpHttpHandler;
  log: PinoLogger;
  sessionManager?: AgentSessionManager;
  agentFocusBroadcaster?: AgentFocusBroadcaster | null;
  agentPresenceBroadcaster?: AgentPresenceBroadcaster | null;
  maintenanceCoordinator?: MaintenanceCoordinator;
  keepaliveGraceMs?: number;
  contentAssetMiddleware?: (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
  reactShellMiddleware?: (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
  health?: HealthProvider;
  nativeApi: NativeApiHandle | undefined;
  ingressPolicy?: IngressPolicy;
  contentFolderIsUsable?: () => boolean;
  accessGate?: Pick<GitQuireHttp, 'handleRequest' | 'admitUpgrade' | 'routeUpgrade'>;
}

export interface MountMcpAndApiHandle {
  wss: WebSocketServer;
  shutdown: () => Promise<void>;
}

export function mountMcpAndApi(opts: MountMcpAndApiOptions): MountMcpAndApiHandle {
  const {
    httpServer,
    hocuspocus,
    mcpHttpHandler,
    log,
    sessionManager,
    agentFocusBroadcaster,
    agentPresenceBroadcaster,
    maintenanceCoordinator,
    contentAssetMiddleware,
    reactShellMiddleware,
  } = opts;
  const ingressPolicy = opts.ingressPolicy ?? buildIngressPolicy({});

  const collaborationHost = createCollaborationHost({
    hocuspocus,
    log,
    sessionManager,
    agentFocusBroadcaster,
    agentPresenceBroadcaster,
    maintenanceCoordinator,
    keepaliveGraceMs: opts.keepaliveGraceMs,
    ingressPolicy,
  });

  const onRequest = (req: IncomingMessage, res: ServerResponse): void => {
    const url = req.url?.split('?')[0];
    if (!admitRequestSurface(req, res, ingressPolicy, 'mcp-mount', log)) return;
    hocuspocus
      // biome-ignore lint/suspicious/noExplicitAny: Hocuspocus `hooks()` has no exported payload type for onRequest
      .hooks('onRequest', { request: req, response: res } as any)
      .then(() => {
        if (res.writableEnded || res.headersSent) return;
        errorResponse(res, 404, 'urn:ok:error:not-found', 'API endpoint not found.', {
          handler: 'mcp-mount',
          detail: `No handler for ${req.method ?? 'GET'} ${url}`,
        });
      })
      .catch((err) => {
        log.error({ err }, 'Unhandled onRequest error');
        if (!res.writableEnded && !res.headersSent) {
          errorResponse(res, 500, 'urn:ok:error:internal-server-error', 'Internal server error.', {
            handler: 'mcp-mount',
            cause: err,
          });
        } else if (!res.writableEnded) {
          res.end();
        }
      });
  };

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (collaborationHost.handleUpgrade(req, socket, head)) return;
    if (tripsForwardedHeaderTripwire(req, ingressPolicy)) {
      log.warn(
        { url: req.url, host: req.headers.host },
        '[remote] refused proxied WS upgrade; consent with GITQUIRE_ALLOW_EXTERNAL=1 + GITQUIRE_EXTERNAL_URL (or server.allowExternal + server.externalUrl in config)',
      );
      warnForwardedHeaderRefusalOnce(log, 'ws-upgrade');
    }
    socket.destroy();
  };

  const { requestListener } = createHttpApp({
    health: opts.health,
    nativeApi: opts.nativeApi,
    mcpDispatch:
      mcpHttpHandler !== undefined
        ? createMcpDispatch(mcpHttpHandler, ingressPolicy, log)
        : undefined,
    ingressPolicy,
    legacyDispatch: onRequest,
    contentDispatch: createContentDispatch({
      contentAssetMiddleware,
      reactShellMiddleware,
      ingressPolicy,
      log,
    }),
    log,
  });
  const accessGate = opts.accessGate;
  const contentFolderIsUsable = opts.contentFolderIsUsable ?? (() => true);
  const gatedRequestListener = (req: IncomingMessage, res: ServerResponse): void => {
    if (!HEALTH_PATHS.has(req.url?.split('?')[0]) && !contentFolderIsUsable()) {
      errorResponse(
        res,
        503,
        'urn:ok:error:path-escape',
        'The content folder of this wiki must be a folder inside the wiki.',
        { handler: 'content-folder' },
      );
      return;
    }
    if (accessGate?.handleRequest(req, res)) return;
    requestListener(req, res);
  };
  const gatedUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (!contentFolderIsUsable()) {
      socket.destroy();
      return;
    }
    if (accessGate !== undefined) {
      if (!accessGate.admitUpgrade(req, socket)) return;
      if (accessGate.routeUpgrade(req, socket, head)) return;
    }
    onUpgrade(req, socket, head);
  };
  httpServer.on('request', gatedRequestListener);
  httpServer.on('upgrade', gatedUpgrade);

  let shutdownPromise: Promise<void> | undefined;
  const shutdown = (): Promise<void> => {
    shutdownPromise ??= (async () => {
      httpServer.off('upgrade', gatedUpgrade);
      await collaborationHost.shutdown();
    })();
    return shutdownPromise;
  };

  return {
    wss: collaborationHost.wss,
    shutdown,
  };
}

export { parseKeepaliveConnectionId, parseKeepaliveIdentity } from './collaboration-host.ts';
