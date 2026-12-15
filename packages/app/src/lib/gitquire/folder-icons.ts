import { FolderIconsSuccessSchema } from '@gitquire/core/schemas/api';
import { useSyncExternalStore } from 'react';
import { resolvePageIcon } from '@/components/page-header-utils';
import { subscribeToDocumentsChanged } from '@/lib/documents-events';

export type FolderIcons = ReadonlyMap<string, string>;

const EMPTY: FolderIcons = new Map();
const REFRESH_COALESCE_MS = 150;

let icons: FolderIcons = EMPTY;
let inFlight: Promise<void> | undefined;
let rerun = false;
let coalesceTimer: ReturnType<typeof setTimeout> | undefined;
let unsubscribeDocuments: (() => void) | undefined;
const listeners = new Set<() => void>();

export function emojiFolderIcons(raw: Record<string, unknown>): FolderIcons {
  const out = new Map<string, string>();
  for (const [folderPath, value] of Object.entries(raw)) {
    const resolved = resolvePageIcon(value);
    if (resolved.kind === 'emoji') out.set(folderPath, resolved.value);
  }
  return out;
}

function sameIcons(a: FolderIcons, b: FolderIcons): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value) return false;
  return true;
}

function emit(next: FolderIcons): void {
  if (sameIcons(icons, next)) return;
  icons = next;
  for (const listener of listeners) listener();
}

async function fetchFolderIcons(): Promise<FolderIcons | null> {
  const res = await fetch('/api/folder-icons');
  if (!res.ok) return null;
  const parsed = FolderIconsSuccessSchema.safeParse(await res.json().catch(() => null));
  return parsed.success ? emojiFolderIcons(parsed.data.icons) : null;
}

export function refreshFolderIcons(): Promise<void> {
  if (inFlight !== undefined) {
    rerun = true;
    return inFlight;
  }
  inFlight = (async () => {
    try {
      const next = await fetchFolderIcons();
      if (next !== null) emit(next);
    } catch {
    } finally {
      inFlight = undefined;
      if (rerun) {
        rerun = false;
        void refreshFolderIcons();
      }
    }
  })();
  return inFlight;
}

function scheduleRefresh(): void {
  if (coalesceTimer !== undefined) return;
  coalesceTimer = setTimeout(() => {
    coalesceTimer = undefined;
    void refreshFolderIcons();
  }, REFRESH_COALESCE_MS);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    unsubscribeDocuments = subscribeToDocumentsChanged((channels) => {
      if (channels.includes('files')) scheduleRefresh();
    });
    void refreshFolderIcons();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      unsubscribeDocuments?.();
      unsubscribeDocuments = undefined;
    }
  };
}

function getSnapshot(): FolderIcons {
  return icons;
}

export function useFolderIcons(): FolderIcons {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
