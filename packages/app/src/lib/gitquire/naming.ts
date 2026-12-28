import {
  DEFAULT_NAMING_RULE,
  type NamingRule,
  nameSegment,
  namesClash,
  parseNamingRule,
} from '@gitquire/core/gitquire/naming';
import { useEffect, useSyncExternalStore } from 'react';

interface NamingResponse {
  rule?: unknown;
}

let rule: NamingRule = DEFAULT_NAMING_RULE;
let loading: Promise<void> | undefined;
const listeners = new Set<() => void>();

export function setNamingRule(next: NamingRule): void {
  if (next === rule) return;
  rule = next;
  for (const listener of listeners) listener();
}

export function loadNamingRule(): Promise<void> {
  loading ??= fetch('/api/gitquire/naming', { credentials: 'same-origin' })
    .then((res): Promise<NamingResponse> => (res.ok ? res.json() : Promise.resolve({})))
    .then((body) => {
      if (typeof body.rule === 'string') setNamingRule(parseNamingRule(body.rule));
    })
    .catch(() => undefined)
    .finally(() => {
      loading = undefined;
    });
  return loading;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useNamingRule(needed = true): NamingRule {
  useEffect(() => {
    if (needed) void loadNamingRule();
  }, [needed]);
  return useSyncExternalStore(
    subscribe,
    () => rule,
    () => rule,
  );
}

export function nameLastSegment(path: string, isFile: boolean, active = rule): string {
  if (active === 'off') return path;
  const trailingSlash = path.endsWith('/');
  const trimmed = trailingSlash ? path.slice(0, -1) : path;
  const slash = trimmed.lastIndexOf('/');
  const leaf = trimmed.slice(slash + 1);
  const named = `${trimmed.slice(0, slash + 1)}${nameSegment(leaf, isFile, active)}`;
  return trailingSlash ? `${named}/` : named;
}

export function changedName(
  path: string,
  isFile: boolean,
  active: NamingRule = rule,
): string | undefined {
  const typed = path.trim().replace(/\/$/, '');
  if (typed === '' || typed.endsWith('/')) return undefined;
  const named = nameLastSegment(typed, isFile, active);
  return named === typed ? undefined : named.slice(named.lastIndexOf('/') + 1);
}

export function nextFreeName(stem: string, takenNames: Iterable<string>): string {
  const taken = [...takenNames];
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? stem : `${stem} ${n}`;
    if (!taken.some((name) => namesClash(candidate, name, false))) return candidate;
  }
}
