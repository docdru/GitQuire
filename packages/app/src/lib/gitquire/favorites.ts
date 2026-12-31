import { useSyncExternalStore } from 'react';
import { subscribeToDocumentsChanged } from '@/lib/documents-events';
import { gitquireRequest } from './branch-api';

const FAVORITES_URL = '/api/gitquire/favorites';
const REFRESH_COALESCE_MS = 150;
const TAB_STORAGE_KEY = 'gitquire-sidebar-tab';

export interface Favorite {
  kind: 'page' | 'folder';
  path: string;
}

export type FavoriteChange =
  | { action: 'add' | 'remove'; favorite: Favorite }
  | { action: 'order'; favorites: Favorite[] };

export type SidebarTab = 'files' | 'favorites';

interface FavoritesResponse {
  enabled: boolean;
  favorites: Favorite[];
}

export interface FavoritesState extends FavoritesResponse {
  readonly loaded: boolean;
  readonly tab: SidebarTab;
}

export function favoriteKey(favorite: Favorite): string {
  return `${favorite.kind}:${favorite.path}`;
}

function applyFavoriteChange(favorites: readonly Favorite[], change: FavoriteChange): Favorite[] {
  if (change.action === 'order') return change.favorites;
  const key = favoriteKey(change.favorite);
  const others = favorites.filter((favorite) => favoriteKey(favorite) !== key);
  if (change.action === 'remove') return others;
  return others.length === favorites.length ? [...favorites, change.favorite] : [...favorites];
}

function storedTab(): SidebarTab | null {
  try {
    const stored = window.localStorage.getItem(TAB_STORAGE_KEY);
    return stored === 'files' || stored === 'favorites' ? stored : null;
  } catch {
    return null;
  }
}

function storeTab(tab: SidebarTab | null): void {
  try {
    if (tab === null) window.localStorage.removeItem(TAB_STORAGE_KEY);
    else window.localStorage.setItem(TAB_STORAGE_KEY, tab);
  } catch {}
}

function initialState(): FavoritesState {
  const tab = storedTab();
  return { enabled: tab !== null, loaded: false, favorites: [], tab: tab ?? 'files' };
}

let state = initialState();
let generation = 0;
let unsaved = 0;
let queue: Promise<unknown> = Promise.resolve();
let coalesceTimer: ReturnType<typeof setTimeout> | undefined;
let stopWatching: (() => void) | undefined;
const listeners = new Set<() => void>();

function publish(change: Partial<FavoritesState>): void {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
}

function accept({ enabled, favorites }: FavoritesResponse): void {
  const tab = enabled ? state.tab : 'files';
  storeTab(enabled ? tab : null);
  publish({ enabled, favorites, tab, loaded: true });
}

async function refreshFavorites(): Promise<void> {
  const asked = generation;
  try {
    const response = await gitquireRequest<FavoritesResponse>(FAVORITES_URL, {}, {});
    if (asked === generation && Array.isArray(response?.favorites)) accept(response);
  } catch {}
}

export function changeFavorites(change: FavoriteChange): Promise<void> {
  generation += 1;
  unsaved += 1;
  publish({ favorites: applyFavoriteChange(state.favorites, change) });
  const saved = queue.then(async () => {
    try {
      const response = await gitquireRequest<FavoritesResponse>(
        FAVORITES_URL,
        { method: 'POST', body: change },
        {},
      );
      unsaved -= 1;
      if (unsaved === 0) accept(response);
    } catch (err) {
      unsaved -= 1;
      if (unsaved === 0) await refreshFavorites();
      throw err;
    }
  });
  queue = saved.catch(() => undefined);
  return saved;
}

export function setSidebarTab(tab: SidebarTab): void {
  if (tab === state.tab || (tab === 'favorites' && !state.enabled)) return;
  if (state.enabled) storeTab(tab);
  publish({ tab });
}

function scheduleRefresh(): void {
  if (coalesceTimer !== undefined) return;
  coalesceTimer = setTimeout(() => {
    coalesceTimer = undefined;
    void refreshFavorites();
  }, REFRESH_COALESCE_MS);
}

function watch(): () => void {
  const onVisible = () => {
    if (document.visibilityState === 'visible') scheduleRefresh();
  };
  const stopDocuments = subscribeToDocumentsChanged((channels) => {
    if (channels.includes('files')) scheduleRefresh();
  });
  window.addEventListener('focus', onVisible);
  document.addEventListener('visibilitychange', onVisible);
  void refreshFavorites();
  return () => {
    stopDocuments();
    window.removeEventListener('focus', onVisible);
    document.removeEventListener('visibilitychange', onVisible);
    clearTimeout(coalesceTimer);
    coalesceTimer = undefined;
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  stopWatching ??= watch();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stopWatching?.();
    stopWatching = undefined;
  };
}

function getSnapshot(): FavoritesState {
  return state;
}

export function useFavorites(): FavoritesState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function resetFavorites(): void {
  generation += 1;
  unsaved = 0;
  queue = Promise.resolve();
  publish(initialState());
}
