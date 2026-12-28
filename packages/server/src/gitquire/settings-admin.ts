import type { IncomingMessage } from 'node:http';
import {
  CONFIG_DOC_NAME_OKIGNORE,
  CONFIG_DOC_NAME_PROJECT,
  CONFIG_DOC_NAME_PROJECT_LOCAL,
} from '@gitquire/core';
import type { Extension } from '@hocuspocus/server';
import { parseDocument } from 'yaml';
import * as Y from 'yjs';
import { requestFromAuthPayload } from './principal-directory.ts';

type AdminResolver = (req: IncomingMessage) => boolean;

let resolver: AdminResolver | undefined;

const READ_ONLY_FOR_MEMBERS: ReadonlySet<string> = new Set([
  CONFIG_DOC_NAME_PROJECT,
  CONFIG_DOC_NAME_OKIGNORE,
]);

const MEMBER_ONLY_KEYS_CONTEXT = 'gitquireMemberSettings';

export function setAdminResolver(next: AdminResolver | undefined): void {
  resolver = next;
}

export function mayChangeWikiSettings(req: IncomingMessage): boolean {
  return resolver === undefined || resolver(req);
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
  const governed =
    READ_ONLY_FOR_MEMBERS.has(payload.documentName) ||
    payload.documentName === CONFIG_DOC_NAME_PROJECT_LOCAL;
  if (!governed || !isMember(payload)) return;
  if (READ_ONLY_FOR_MEMBERS.has(payload.documentName)) {
    payload.connectionConfig.readOnly = true;
    return;
  }
  if (typeof payload.context === 'object' && payload.context !== null) {
    (payload.context as Record<string, unknown>)[MEMBER_ONLY_KEYS_CONTEXT] = true;
  }
}

function withoutPersonalViewKeys(source: string): string | null {
  try {
    const yaml = parseDocument(source);
    if (yaml.errors.length > 0) return null;
    const value = (yaml.toJS() ?? {}) as Record<string, unknown>;
    const entries = Object.entries(value).flatMap(([key, entry]): [string, unknown][] => {
      if (key !== 'appearance' || typeof entry !== 'object' || entry === null) {
        return [[key, entry]];
      }
      const rest = Object.entries(entry).filter(([name]) => name !== 'sidebar');
      return rest.length === 0 ? [] : [[key, Object.fromEntries(rest)]];
    });
    return JSON.stringify(Object.fromEntries(entries));
  } catch {
    return null;
  }
}

export function memberSettingsChangeAllowed(before: string, after: string): boolean {
  if (before === after) return true;
  const a = withoutPersonalViewKeys(before);
  const b = withoutPersonalViewKeys(after);
  return a !== null && a === b;
}

export function createSettingsWriteGuard(onRejected: () => void): Extension {
  return {
    async beforeSync({ documentName, document, connection, context, type, payload }) {
      if (documentName !== CONFIG_DOC_NAME_PROJECT_LOCAL || (type !== 1 && type !== 2)) return;
      if ((context as Record<string, unknown> | undefined)?.[MEMBER_ONLY_KEYS_CONTEXT] !== true) {
        return;
      }
      const before = document.getText('source').toString();
      const preview = new Y.Doc();
      let allowed = false;
      try {
        Y.applyUpdate(preview, Y.encodeStateAsUpdate(document));
        Y.applyUpdate(preview, payload);
        allowed = memberSettingsChangeAllowed(before, preview.getText('source').toString());
      } catch {
        allowed = false;
      } finally {
        preview.destroy();
      }
      if (allowed) return;
      connection.readOnly = true;
      onRejected();
      const reason = 'Only wiki admins can change these settings.';
      throw Object.assign(new Error(reason), { code: 4403, reason });
    },
  };
}
