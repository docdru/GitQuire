import { useSyncExternalStore } from 'react';
import { docNameFromHash, hashFromDocName } from '@/lib/doc-hash';

export const PRESENT_SEARCH_PARAM = 'present';

const listeners = new Set<() => void>();
let presentedDocName: string | null = null;
let readInitialUrl = false;

function emit(): void {
  for (const listener of listeners) listener();
}

export function searchWithPresent(search: string, on: boolean): string {
  const parts = search
    .replace(/^\?/, '')
    .split('&')
    .filter((part) => part !== '' && part.split('=')[0] !== PRESENT_SEARCH_PARAM);
  if (on) parts.push(PRESENT_SEARCH_PARAM);
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

function writePresentParam(on: boolean): void {
  const { pathname, search, hash } = window.location;
  const next = searchWithPresent(search, on);
  if (next === search) return;
  window.history.replaceState(window.history.state, '', `${pathname}${next}${hash}`);
}

function presentedDocFromUrl(): string | null {
  if (!new URLSearchParams(window.location.search).has(PRESENT_SEARCH_PARAM)) return null;
  return docNameFromHash(window.location.hash);
}

function ensureInitialUrlRead(): void {
  if (readInitialUrl || typeof window === 'undefined') return;
  readInitialUrl = true;
  presentedDocName = presentedDocFromUrl();
}

export function openPresentation(docName: string): void {
  ensureInitialUrlRead();
  presentedDocName = docName;
  writePresentParam(true);
  emit();
}

export function closePresentation(): void {
  ensureInitialUrlRead();
  if (presentedDocName === null) return;
  presentedDocName = null;
  writePresentParam(false);
  emit();
}

export function presentationLink(docName: string): string {
  const { origin, pathname, search } = window.location;
  return `${origin}${pathname}${searchWithPresent(search, true)}${hashFromDocName(docName)}`;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): string | null {
  ensureInitialUrlRead();
  return presentedDocName;
}

export function usePresentedDocName(): string | null {
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}

export function resetPresentationRouteForTests(): void {
  presentedDocName = null;
  readInitialUrl = false;
  listeners.clear();
}
