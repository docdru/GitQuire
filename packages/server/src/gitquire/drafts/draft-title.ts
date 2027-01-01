import { posix } from 'node:path';
import type { ChangedPage, DraftPerson, DraftRecord } from './model.ts';

const MAX_NAME = 50;
const MAX_NAMED = 2;
const PAGE_EXTENSION = /\.mdx?$/i;
const VERBS = { added: 'Add', modified: 'Edit', deleted: 'Delete' } as const;

export function assistantDraftTitle(person: Omit<DraftPerson, 'id'>): string {
  return `AI changes for ${person.name || person.login}`;
}

export function isNamedByChanges(draft: DraftRecord): boolean {
  if (draft.agentFor === undefined) return false;
  if (draft.titleFrom !== undefined) return draft.titleFrom === 'changes';
  return draft.title === assistantDraftTitle(draft.author);
}

function clip(text: string): string {
  const characters = [...text];
  return characters.length > MAX_NAME ? `${characters.slice(0, MAX_NAME - 1).join('')}…` : text;
}

function nameOf(path: string): string {
  return clip(posix.basename(path).replace(PAGE_EXTENSION, ''));
}

function sharedFolder(paths: string[]): string {
  const [first = [], ...rest] = paths.map((path) => path.split('/').slice(0, -1));
  const end = first.findIndex((part, index) => rest.some((folders) => folders[index] !== part));
  return (end === -1 ? first : first.slice(0, end)).at(-1) ?? '';
}

export function titleFromChanges(pages: readonly ChangedPage[]): string | undefined {
  const [first] = pages;
  if (first === undefined) return undefined;
  const verb = pages.every((page) => page.change === first.change) ? VERBS[first.change] : 'Change';
  const names = [...new Set(pages.map((page) => nameOf(page.path)))];
  if (names.length <= MAX_NAMED) return `${verb} ${names.join(' and ')}`;
  const paths = pages.map((page) => page.path);
  const noun = paths.every((path) => PAGE_EXTENSION.test(path)) ? 'pages' : 'files';
  const folder = sharedFolder(paths);
  return `${verb} ${pages.length} ${noun}${folder === '' ? '' : ` in ${clip(folder)}`}`;
}
