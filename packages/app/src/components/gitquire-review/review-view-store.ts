import { useSyncExternalStore } from 'react';

const PARAM = 'review';
const THREAD_PARAM = 'thread';

let current: string | null = null;
let focusThread: string | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function writeAddress(slug: string | null, thread: string | null): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (slug === null) url.searchParams.delete(PARAM);
  else url.searchParams.set(PARAM, slug);
  if (thread === null) url.searchParams.delete(THREAD_PARAM);
  else url.searchParams.set(THREAD_PARAM, thread);
  if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
}

export function openReview(slug: string, thread: string | null = null): void {
  current = slug;
  focusThread = thread;
  writeAddress(slug, thread);
  emit();
}

export function closeReview(): void {
  current = null;
  focusThread = null;
  writeAddress(null, null);
  emit();
}

export function takeFocusThread(): string | null {
  const thread = focusThread;
  focusThread = null;
  if (thread !== null) writeAddress(current, null);
  return thread;
}

export function reviewFromAddress(): string | null {
  if (typeof window === 'undefined') return null;
  const slug = new URL(window.location.href).searchParams.get(PARAM);
  return slug === null || slug.trim() === '' ? null : slug;
}

export function openReviewFromAddress(): void {
  const slug = reviewFromAddress();
  if (slug === null || slug === current) return;
  const thread = new URL(window.location.href).searchParams.get(THREAD_PARAM);
  openReview(slug, thread === null || thread.trim() === '' ? null : thread);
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
