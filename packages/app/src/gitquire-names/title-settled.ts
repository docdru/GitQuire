export interface SettledTitle {
  docName: string;
  title: string;
  previousTitle: string | undefined;
  hasTitleProperty: boolean;
}

type Listener = (settled: SettledTitle) => void;

const listeners = new Set<Listener>();

export function announceTitle(settled: SettledTitle): void {
  for (const listener of listeners) listener(settled);
}

export function onTitleSettled(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
