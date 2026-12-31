import type { Favorite } from '@/lib/gitquire/favorites';

export function favoriteName(favorite: Favorite): string {
  return favorite.path.slice(favorite.path.lastIndexOf('/') + 1);
}

export function parentFolder(favorite: Favorite): string {
  return favorite.path.slice(0, Math.max(0, favorite.path.lastIndexOf('/')));
}

export function withVisibleOrder(
  all: readonly Favorite[],
  isVisible: (favorite: Favorite) => boolean,
  order: readonly Favorite[],
): Favorite[] {
  const next = order[Symbol.iterator]();
  return all.map((favorite) => (isVisible(favorite) ? (next.next().value ?? favorite) : favorite));
}

export function sortedByName(favorites: readonly Favorite[]): Favorite[] {
  return favorites.toSorted((a, b) =>
    favoriteName(a).localeCompare(favoriteName(b), undefined, {
      numeric: true,
      sensitivity: 'base',
    }),
  );
}
