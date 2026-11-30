import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { PinoLogger } from '../logger.ts';
import { AGENTS_PAGE_PATH } from './agent-pages.ts';
import { isAppIconPath } from './app-icons.ts';
import { hostNames } from './host/names.ts';
import { sendJson } from './http-util.ts';
import {
  type GitQuirePrincipal,
  principalIdForUser,
  sanitizeDisplayName,
} from './principal-directory.ts';

export interface SessionUser {
  id: number;
  login: string;
  name: string;
  avatarUrl: string;
  repoAdmin?: boolean;
}

export type GateLogger = Pick<PinoLogger, 'info' | 'warn' | 'error'>;

export interface AccessGate {
  handleRequest: (req: IncomingMessage, res: ServerResponse) => boolean;
  admitUpgrade: (req: IncomingMessage, socket: Duplex) => boolean;
  sessionUser: (req: IncomingMessage) => SessionUser | undefined;
  isAdminRequest: (req: IncomingMessage) => boolean;
  agentOwner: (req: IncomingMessage) => SessionUser | undefined;
}

export function safeNextPath(raw: string | null | undefined): string {
  if (raw === null || raw === undefined || raw === '') return '/';
  if (!/^[\x21-\x7e]+$/.test(raw)) return '/';
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/';
  if (raw.startsWith('/auth/') && raw !== AGENTS_PAGE_PATH) return '/';
  return raw;
}

export function noreplyEmail(user: Pick<SessionUser, 'id' | 'login'>): string {
  return hostNames().noreplyEmail(user);
}

export function principalFromUser(user: SessionUser): GitQuirePrincipal {
  return {
    id: principalIdForUser(user.id),
    login: user.login,
    name: sanitizeDisplayName(user.name, user.login),
    email: noreplyEmail(user),
  };
}

export function isPublicAsset(path: string, method: string | undefined): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  return isAppIconPath(path);
}

const IN_APP_AGENT_PREFIXES = ['/api/acp/', '/api/agent-integrations/', '/collab/thread'];

export function isInAppAgentPath(path: string): boolean {
  return IN_APP_AGENT_PREFIXES.some(
    (prefix) => path === prefix.replace(/\/$/, '') || path.startsWith(prefix),
  );
}

const ADMIN_ONLY_WRITE_PREFIXES = ['/api/generated-index/'];

function isAdminOnlyApi(path: string, method: string | undefined): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  return ADMIN_ONLY_WRITE_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export function refuseForPerson(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  user: SessionUser,
  admin: boolean,
  now: () => number,
): boolean {
  if (path === '/api/principal' && req.method === 'GET') {
    const principal = principalFromUser(user);
    sendJson(res, 200, {
      id: principal.id,
      display_name: principal.name,
      display_email: principal.email,
      source: 'git-config',
      created_at: new Date(now()).toISOString(),
    });
    return true;
  }
  if (isInAppAgentPath(path)) {
    sendJson(res, 403, { error: 'in-app-agents-removed' });
    return true;
  }
  if (isAdminOnlyApi(path, req.method) && !admin) {
    sendJson(res, 403, { error: 'admin-only' });
    return true;
  }
  if (path.startsWith('/api/local-op/')) {
    const readOnlyStatus = path === '/api/local-op/auth/status' && req.method === 'GET';
    if (!readOnlyStatus && !admin) {
      sendJson(res, 403, { error: 'admin-only' });
      return true;
    }
  }
  return false;
}

interface MeFeatures {
  aiChat: boolean;
  agentToken: boolean;
  connector: boolean;
  canUseTokens: boolean;
  canConnect: boolean;
  agentsPath?: string;
  mcpPath?: string;
}

export function meBody(
  user: SessionUser,
  details: {
    admin: boolean;
    adminLogins: ReadonlySet<string>;
    repo: string | undefined;
    features: MeFeatures;
  },
): Record<string, unknown> {
  return {
    ...user,
    principalId: principalIdForUser(user.id),
    email: noreplyEmail(user),
    admin: details.admin,
    admins: {
      logins: [...details.adminLogins].sort(),
      repo: details.repo ?? null,
    },
    features: details.features,
  };
}
