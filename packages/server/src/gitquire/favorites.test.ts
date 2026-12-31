import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reportContentMoves } from './content-moves.ts';
import { createFavoriteStore, type Favorite, favoritesPath, MAX_FAVORITES } from './favorites.ts';
import { createGitQuireRoutes, type GitQuireRoutes } from './routes.ts';

const page = (path: string): Favorite => ({ kind: 'page', path });
const folder = (path: string): Favorite => ({ kind: 'folder', path });
const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gitquire-favorites-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function store() {
  return createFavoriteStore(favoritesPath(dir), (path) => existsSync(join(dir, path)));
}

function storeWith(...favorites: Favorite[]) {
  const created = store();
  for (const favorite of favorites) created.change(1, { action: 'add', favorite });
  return created;
}

describe('favorite store', () => {
  it('keeps favorites apart for each person, newest last, and reads them back', () => {
    const favorites = storeWith(page('b'), page('a'), page('b'));
    favorites.change(2, { action: 'add', favorite: folder('a') });
    expect(favorites.list(1)).toEqual([page('b'), page('a')]);
    expect(store().list(1)).toEqual([page('b'), page('a')]);
    expect(store().list(2)).toEqual([folder('a')]);
    expect(store().list(3)).toEqual([]);
  });

  it('removes a page without touching a folder of the same name', () => {
    const favorites = storeWith(page('a'), folder('a'));
    expect(favorites.change(1, { action: 'remove', favorite: page('a') })).toEqual([folder('a')]);
  });

  it('orders what it knows, ignores strangers and keeps what was not named', () => {
    const favorites = storeWith(page('a'), page('b'), page('c'));
    expect(
      favorites.change(1, { action: 'order', favorites: [page('c'), page('x'), page('a')] }),
    ).toEqual([page('c'), page('a'), page('b')]);
  });

  it('refuses more than the limit but still removes', () => {
    const favorites = storeWith(
      ...Array.from({ length: MAX_FAVORITES }, (_, index) => page(`p${index}`)),
    );
    expect(favorites.change(1, { action: 'add', favorite: page('more') })).toBe('too-many');
    expect(favorites.change(1, { action: 'remove', favorite: page('p0') })).toHaveLength(
      MAX_FAVORITES - 1,
    );
  });

  it('starts empty when the file cannot be read', () => {
    mkdirSync(dirname(favoritesPath(dir)), { recursive: true });
    writeFileSync(favoritesPath(dir), '{not json');
    expect(store().list(1)).toEqual([]);
  });
});

describe('following moves', () => {
  it('follows a renamed page and keeps its place', () => {
    const favorites = storeWith(page('a'), page('b'));
    favorites.follow([{ kind: 'page', from: 'a', to: 'notes/a2' }]);
    expect(store().list(1)).toEqual([page('notes/a2'), page('b')]);
  });

  it('follows two pages that swap names', () => {
    const favorites = storeWith(page('a'), page('b'), page('c'));
    favorites.follow([
      { kind: 'page', from: 'a', to: 'b' },
      { kind: 'page', from: 'b', to: 'a' },
    ]);
    expect(favorites.list(1)).toEqual([page('b'), page('a'), page('c')]);
  });

  it('follows a renamed folder with the folders and pages in it', () => {
    const favorites = storeWith(folder('team'), folder('team/hr'), page('team/x'), folder('teams'));
    favorites.follow([{ kind: 'folder', from: 'team', to: 'people' }]);
    expect(favorites.list(1)).toEqual([
      folder('people'),
      folder('people/hr'),
      page('people/x'),
      folder('teams'),
    ]);
  });

  it('follows a folder moved in Git once the old folder is gone', () => {
    const favorites = storeWith(folder('team'));
    const move = { kind: 'page', from: 'team/hr/x', to: 'people/hr/x' } as const;
    mkdirSync(join(dir, 'team'));
    favorites.follow([move]);
    expect(favorites.list(1)).toEqual([folder('team')]);
    rmSync(join(dir, 'team'), { recursive: true });
    favorites.follow([move]);
    expect(favorites.list(1)).toEqual([folder('people')]);
  });

  it('follows a folder without pages by the files in it', () => {
    const favorites = storeWith(folder('photos'), page('photos/one.png'));
    favorites.follow([{ kind: 'file', from: 'photos/one.png', to: 'art/photos/one.png' }]);
    expect(favorites.list(1)).toEqual([folder('art/photos'), page('photos/one.png')]);
  });

  it('merges a favorite that lands on another one', () => {
    const favorites = storeWith(page('a'), page('b'));
    favorites.follow([{ kind: 'page', from: 'b', to: 'a' }]);
    expect(favorites.list(1)).toEqual([page('a')]);
  });

  it('writes nothing when no favorite moved', () => {
    const favorites = storeWith(page('a'));
    const before = readFileSync(favoritesPath(dir), 'utf8');
    writeFileSync(favoritesPath(dir), 'untouched');
    favorites.follow([{ kind: 'page', from: 'x', to: 'y' }]);
    expect(readFileSync(favoritesPath(dir), 'utf8')).toBe('untouched');
    expect(before).toContain('"a"');
  });
});

function call(
  routes: GitQuireRoutes,
  init: { body?: unknown; origin?: string } = {},
): Promise<{ status: number | undefined; body: Record<string, unknown> }> {
  const { promise, resolve } = Promise.withResolvers<{
    status: number | undefined;
    body: Record<string, unknown>;
  }>();
  let status: number | undefined;
  const res = {
    headersSent: false,
    writableEnded: false,
    writeHead(code: number) {
      status = code;
      return res;
    },
    end(chunk: string) {
      resolve({ status, body: JSON.parse(chunk) });
      return res;
    },
  };
  const chunks = init.body === undefined ? [] : [Buffer.from(JSON.stringify(init.body))];
  const req = {
    url: '/api/gitquire/favorites',
    method: init.body === undefined ? 'GET' : 'POST',
    headers: { host: 'wiki.example.com', origin: init.origin ?? 'https://wiki.example.com' },
    async *[Symbol.asyncIterator]() {
      yield* chunks;
    },
  } as unknown as IncomingMessage;
  expect(routes.handle(req, res as unknown as ServerResponse)).toBe(true);
  return promise;
}

describe('favorite routes', () => {
  let routes: GitQuireRoutes;

  beforeEach(() => {
    routes = createGitQuireRoutes({
      projectDir: dir,
      log: silentLog,
      sessionUser: () => ({ id: 1, login: 'alice', name: 'Alice', avatarUrl: '' }),
    });
  });

  afterEach(() => {
    routes.stop();
  });

  it('adds, orders and removes favorites of the signed-in person', async () => {
    expect((await call(routes)).body).toEqual({ enabled: true, favorites: [] });
    await call(routes, { body: { action: 'add', favorite: page('a') } });
    await call(routes, { body: { action: 'add', favorite: folder('team') } });
    const ordered = await call(routes, {
      body: { action: 'order', favorites: [folder('team'), page('a')] },
    });
    expect(ordered.body).toEqual({ enabled: true, favorites: [folder('team'), page('a')] });
    await call(routes, { body: { action: 'remove', favorite: page('a') } });
    expect((await call(routes)).body).toEqual({ enabled: true, favorites: [folder('team')] });
  });

  it('follows moves the wiki reports until it stops', async () => {
    await call(routes, { body: { action: 'add', favorite: page('a') } });
    reportContentMoves([{ kind: 'page', from: 'a', to: 'b' }]);
    expect((await call(routes)).body.favorites).toEqual([page('b')]);
    routes.stop();
    reportContentMoves([{ kind: 'page', from: 'b', to: 'c' }]);
    expect((await call(routes)).body.favorites).toEqual([page('b')]);
  });

  it('refuses paths outside the wiki, unknown actions and other origins', async () => {
    for (const body of [
      { action: 'add', favorite: page('../secret') },
      { action: 'add', favorite: { kind: 'asset', path: 'a.png' } },
      { action: 'order', favorites: [page('a'), 3] },
      { action: 'clear' },
    ]) {
      expect((await call(routes, { body })).status, JSON.stringify(body)).toBe(400);
    }
    const foreign = { action: 'add', favorite: page('a') };
    expect((await call(routes, { body: foreign, origin: 'https://evil.example' })).status).toBe(
      403,
    );
    expect((await call(routes)).body.favorites).toEqual([]);
  });

  it('is off for someone who is not signed in', async () => {
    const open = createGitQuireRoutes({ projectDir: dir, log: silentLog });
    expect((await call(open)).body).toEqual({ enabled: false, favorites: [] });
    const refused = await call(open, { body: { action: 'add', favorite: page('a') } });
    expect(refused.status).toBe(401);
    open.stop();
  });
});
