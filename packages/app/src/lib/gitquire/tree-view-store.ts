import { useSyncExternalStore } from 'react';

export interface TreeView {
  readonly showOtherFiles: boolean;
  readonly showHiddenFiles: boolean;
  readonly showOkFolders: boolean;
}

const PAGES_ONLY: TreeView = {
  showOtherFiles: false,
  showHiddenFiles: false,
  showOkFolders: false,
};

let view = PAGES_ONLY;
const listeners = new Set<() => void>();

export function getTreeView(): TreeView {
  return view;
}

export function setTreeView(change: Partial<TreeView>): void {
  view = { ...view, ...change };
  for (const listener of listeners) listener();
}

export function resetTreeView(): void {
  setTreeView(PAGES_ONLY);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTreeView(): TreeView {
  return useSyncExternalStore(subscribe, getTreeView, getTreeView);
}
