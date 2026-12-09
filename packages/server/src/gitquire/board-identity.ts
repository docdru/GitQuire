import type { IncomingMessage } from 'node:http';
import { principalFromUser } from './access-gate.ts';
import {
  type GitQuirePrincipal,
  sanitizeDisplayName,
  sessionPrincipal,
} from './principal-directory.ts';
import { proxiedCoAuthor } from './request-person.ts';

export const BOARD_CLIENT_NAME = 'gitquire-board';

export interface BoardWriterIdentity {
  agentId: string;
  agentName: string;
  colorSeed: string;
  clientName: string;
  clientVersion: undefined;
  label: undefined;
  principalId: string;
}

export function boardAgentId(principalId: string): string {
  return `board-${principalId}`;
}

export function boardWriterIdentity(
  req: IncomingMessage,
  clientName: string | undefined,
): BoardWriterIdentity | undefined {
  if (clientName !== BOARD_CLIENT_NAME) return undefined;
  const person = sessionPrincipal(req);
  if (person === undefined) return undefined;
  return {
    agentId: boardAgentId(person.id),
    agentName: sanitizeDisplayName(person.name, person.login),
    colorSeed: person.id,
    clientName: BOARD_CLIENT_NAME,
    clientVersion: undefined,
    label: undefined,
    principalId: person.id,
  };
}

export function boardCoAuthor(
  req: IncomingMessage,
  clientName: string | undefined,
): GitQuirePrincipal | undefined {
  if (clientName !== BOARD_CLIENT_NAME) return undefined;
  const writer = sessionPrincipal(req);
  const coAuthor = proxiedCoAuthor(req);
  if (writer === undefined || coAuthor === undefined) return undefined;
  const principal = principalFromUser(coAuthor);
  return principal.id === writer.id ? undefined : principal;
}
