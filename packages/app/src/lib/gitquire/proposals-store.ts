import { useSyncExternalStore } from 'react';
import { fetchProposals, type ProposalList } from './proposals-api';

const POLL_MS = 60_000;

let state: ProposalList | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let inFlight: Promise<void> | undefined;
const listeners = new Set<() => void>();

function emit(next: ProposalList | null): void {
  state = next;
  for (const listener of listeners) listener();
}

export function refreshProposals(): Promise<void> {
  if (inFlight !== undefined) return inFlight;
  inFlight = fetchProposals()
    .then(
      (list) => emit(list),
      () => emit(state ?? { host: null, proposals: [] }),
    )
    .finally(() => {
      inFlight = undefined;
    });
  return inFlight;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === undefined) {
    void refreshProposals();
    timer = setInterval(() => void refreshProposals(), POLL_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

function snapshot(): ProposalList | null {
  return state;
}

export function useProposals(): ProposalList | null {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}
