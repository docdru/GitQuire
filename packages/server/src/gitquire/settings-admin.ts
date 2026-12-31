import type { IncomingMessage } from 'node:http';
import {
  CONFIG_DOC_NAME_OKIGNORE,
  CONFIG_DOC_NAME_PROJECT,
  CONFIG_DOC_NAME_PROJECT_LOCAL,
  CONFIG_DOC_NAME_USER,
} from '@gitquire/core';
import { requestFromAuthPayload } from './principal-directory.ts';

type AdminResolver = (req: IncomingMessage) => boolean;

let resolver: AdminResolver | undefined;

const READ_ONLY_FOR_MEMBERS: ReadonlySet<string> = new Set([
  CONFIG_DOC_NAME_PROJECT,
  CONFIG_DOC_NAME_PROJECT_LOCAL,
  CONFIG_DOC_NAME_OKIGNORE,
]);

export function setAdminResolver(next: AdminResolver | undefined): void {
  resolver = next;
}

export function mayChangeWikiSettings(req: IncomingMessage): boolean {
  return resolver === undefined || resolver(req);
}

export function isServerOnlySettingsDoc(documentName: string): boolean {
  return resolver !== undefined && documentName === CONFIG_DOC_NAME_USER;
}

interface AuthPayloadLike {
  documentName: string;
  context: unknown;
  requestHeaders?: unknown;
  request?: { headers?: unknown };
  connectionConfig: { readOnly: boolean };
}

function isMember(payload: AuthPayloadLike): boolean {
  if (resolver === undefined) return false;
  const req = requestFromAuthPayload(payload) ?? ({ headers: {} } as IncomingMessage);
  return !resolver(req);
}

export function applySettingsAccess(payload: AuthPayloadLike): void {
  if (READ_ONLY_FOR_MEMBERS.has(payload.documentName) && isMember(payload)) {
    payload.connectionConfig.readOnly = true;
  }
}
