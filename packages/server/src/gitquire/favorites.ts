import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ContentMove } from './content-moves.ts';

export const FAVORITES_API = '/api/gitquire/favorites';
export const MAX_FAVORITES = 200;
const MAX_PATH_LENGTH = 1024;

export interface Favorite {
  kind: 'page' | 'folder';
  path: string;
}

export type FavoriteChange =
  | { action: 'add' | 'remove'; favorite: Favorite }
  | { action: 'order'; favorites: Favorite[] };

export interface FavoriteStore {
  list: (userId: number) => Favorite[];
  change: (userId: number, change: FavoriteChange) => Favorite[] | 'too-many';
  follow: (moves: readonly ContentMove[]) => void;
}

export function favoritesPath(projectDir: string): string {
  return join(projectDir, '.gitquire', 'local', 'gitquire', 'favorites.json');
}

function isContentPath(value: unknown): value is string {
  if (typeof value !== 'string' || value === '' || value.length > MAX_PATH_LENGTH) return false;
  if (value.includes('\0') || value.includes('\\')) return false;
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

function readFavorite(value: unknown): Favorite | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { kind, path } = value as Record<string, unknown>;
  if ((kind !== 'page' && kind !== 'folder') || !isContentPath(path)) return undefined;
  return { kind, path };
}

function readFavorites(value: unknown): Favorite[] {
  if (!Array.isArray(value)) return [];
  return unique(value.map(readFavorite).filter((favorite) => favorite !== undefined));
}

export function parseFavoriteChange(body: Record<string, unknown>): FavoriteChange | undefined {
  if (body.action === 'add' || body.action === 'remove') {
    const favorite = readFavorite(body.favorite);
    return favorite === undefined ? undefined : { action: body.action, favorite };
  }
  if (body.action !== 'order' || !Array.isArray(body.favorites)) return undefined;
  const favorites = body.favorites.map(readFavorite);
  return favorites.every((favorite) => favorite !== undefined)
    ? { action: 'order', favorites }
    : undefined;
}

function keyOf(favorite: Favorite): string {
  return `${favorite.kind}:${favorite.path}`;
}

function unique(favorites: readonly Favorite[]): Favorite[] {
  return [...new Map(favorites.map((favorite) => [keyOf(favorite), favorite])).values()];
}

function changed(current: readonly Favorite[], change: FavoriteChange): Favorite[] {
  if (change.action === 'order') {
    const known = new Set(current.map(keyOf));
    return unique([...change.favorites.filter((entry) => known.has(keyOf(entry))), ...current]);
  }
  if (change.action === 'add') return unique([...current, change.favorite]);
  const removed = keyOf(change.favorite);
  return current.filter((favorite) => keyOf(favorite) !== removed);
}

function movedWithin(path: string, folder: ContentMove): string | undefined {
  if (path === folder.from) return folder.to;
  return path.startsWith(`${folder.from}/`)
    ? `${folder.to}${path.slice(folder.from.length)}`
    : undefined;
}

function folderAfterFileMove(folder: string, file: ContentMove): string | undefined {
  if (!file.from.startsWith(`${folder}/`)) return undefined;
  const inside = file.from.slice(folder.length);
  if (!file.to.endsWith(inside)) return undefined;
  const target = file.to.slice(0, -inside.length);
  return target === '' ? undefined : target;
}

function followed(
  favorite: Favorite,
  moves: readonly ContentMove[],
  folderExists: (path: string) => boolean,
): Favorite {
  for (const move of moves) {
    if (move.kind === 'folder') {
      const path = movedWithin(favorite.path, move);
      if (path !== undefined) return { ...favorite, path };
    } else if (favorite.kind === 'page') {
      if (move.kind === 'page' && favorite.path === move.from)
        return { ...favorite, path: move.to };
    } else {
      const path = folderAfterFileMove(favorite.path, move);
      if (path !== undefined && !folderExists(favorite.path)) return { ...favorite, path };
    }
  }
  return favorite;
}

export function createFavoriteStore(
  file: string,
  folderExists: (path: string) => boolean,
): FavoriteStore {
  let users: Map<string, Favorite[]> | undefined;

  function load(): Map<string, Favorite[]> {
    if (!existsSync(file)) return new Map();
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { users?: Record<string, unknown> };
      return new Map(
        Object.entries(parsed.users ?? {}).map(([userId, value]) => [userId, readFavorites(value)]),
      );
    } catch {
      return new Map();
    }
  }

  function current(): Map<string, Favorite[]> {
    users ??= load();
    return users;
  }

  function save(next: Map<string, Favorite[]>): void {
    mkdirSync(dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    const state = { version: 1, users: Object.fromEntries(next) };
    writeFileSync(temporary, `${JSON.stringify(state)}\n`, { mode: 0o600 });
    renameSync(temporary, file);
    users = next;
  }

  return {
    list: (userId) => current().get(String(userId)) ?? [],
    change: (userId, change) => {
      const before = current().get(String(userId)) ?? [];
      const after = changed(before, change);
      if (after.length > MAX_FAVORITES && after.length > before.length) return 'too-many';
      save(new Map(current()).set(String(userId), after));
      return after;
    },
    follow: (moves) => {
      let moved = false;
      const next = new Map<string, Favorite[]>();
      for (const [userId, favorites] of current()) {
        const after = favorites.map((favorite) => followed(favorite, moves, folderExists));
        if (after.some((favorite, index) => favorite !== favorites[index])) moved = true;
        next.set(userId, unique(after));
      }
      if (moved) save(next);
    },
  };
}
