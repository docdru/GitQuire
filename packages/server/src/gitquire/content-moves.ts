import { getLogger } from '../logger.ts';

export interface ContentMove {
  readonly kind: 'page' | 'file' | 'folder';
  readonly from: string;
  readonly to: string;
}

type ContentMoveListener = (moves: readonly ContentMove[]) => void;

const log = getLogger('content-moves');
const listeners = new Set<ContentMoveListener>();

export function onContentMoved(listener: ContentMoveListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function reportContentMoves(moves: readonly ContentMove[]): void {
  const real = moves.filter(({ from, to }) => from !== to);
  if (real.length === 0) return;
  for (const listener of listeners) {
    try {
      listener(real);
    } catch (err) {
      log.warn({ err, moves: real.length }, '[content-moves] a listener could not follow a move');
    }
  }
}
