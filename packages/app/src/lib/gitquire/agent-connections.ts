import { type ApiDeps, gitquireRequest } from './branch-api';
import { FRONT_DOOR_API } from './wiki-prefix';

export interface AgentWiki {
  key: string;
  name: string;
}

export interface AgentConnection {
  id: string;
  kind: 'personal' | 'connector';
  label: string;
  address: string | null;
  wikis: string[] | null;
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number;
}

export interface AgentConnections {
  wikis: AgentWiki[];
  connections: AgentConnection[];
}

const AGENTS_PATH_RE = /^\/auth\/([a-z][a-z0-9-]*)\/agents$/;
const MAX_ADDRESS_NAME = 32;

export function connectionsApi(agentsPath: string): string | null {
  const host = AGENTS_PATH_RE.exec(agentsPath)?.[1];
  return host === undefined ? null : `${FRONT_DOOR_API}/agents/${host}`;
}

export function typedAddressName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, MAX_ADDRESS_NAME);
}

export function namedConnectorUrl(url: string, name: string): string {
  const clean = typedAddressName(name).replace(/-$/, '');
  return clean === '' ? url : `${url}/${clean}`;
}

export function fetchConnections(api: string, deps: ApiDeps = {}): Promise<AgentConnections> {
  return gitquireRequest(api, {}, deps);
}

export function saveConnectionWikis(
  api: string,
  id: string,
  choice: { wikis: string[]; shown: string[] } | 'all',
  deps: ApiDeps = {},
): Promise<AgentConnections> {
  const body = choice === 'all' ? { wikis: null } : choice;
  return gitquireRequest(`${api}/${id}`, { method: 'PUT', body }, deps);
}

export function revokeConnection(
  api: string,
  id: string,
  deps: ApiDeps = {},
): Promise<AgentConnections> {
  return gitquireRequest(`${api}/${id}`, { method: 'DELETE' }, deps);
}
