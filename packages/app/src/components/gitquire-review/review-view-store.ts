import { useSyncExternalStore } from 'react';

const PARAM = 'review';

let current: string | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function writeAddress(slug: string | null): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (slug === null) url.searchParams.delete(PARAM);
  else url.searchParams.set(PARAM, slug);
  if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
}

export function openReview(slug: string): void {
  current = slug;
  writeAddress(slug);
  emit();
}

export function closeReview(): void {
  current = null;
  writeAddress(null);
  emit();
}

export function reviewFromAddress(): string | null {
  if (typeof window === 'undefined') return null;
  const slug = new URL(window.location.href).searchParams.get(PARAM);
  return slug === null || slug.trim() === '' ? null : slug;
}

export function openReviewFromAddress(): void {
  const slug = reviewFromAddress();
  if (slug !== null && slug !== current) openReview(slug);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function reviewSlugSnapshot(): string | null {
  return current;
}

export function useReviewSlug(): string | null {
  return useSyncExternalStore(subscribe, reviewSlugSnapshot, () => null);
}
