import type { GateLogger } from './access-gate.ts';
import type { AgentTokenStore } from './agent-tokens.ts';
import type { BotAccess } from './host/types.ts';

export type AccessVerdict = 'allowed' | 'denied' | 'unknown';

export function verdictFor(access: BotAccess): AccessVerdict {
  if (access === 'write' || access === 'admin') return 'allowed';
  if (access === 'none') return 'denied';
  return 'unknown';
}

export interface AccessSweep {
  runOnce: () => Promise<number>;
  stop: () => void;
}

export function startAccessSweep(
  store: AgentTokenStore,
  check: (login: string, id: number) => Promise<AccessVerdict>,
  deps: { log: GateLogger; intervalMs?: number; reason?: string },
): AccessSweep {
  let running = false;
  async function runOnce(): Promise<number> {
    if (running) return 0;
    running = true;
    let revoked = 0;
    try {
      for (const owner of store.owners()) {
        const verdict = await check(owner.login, owner.id);
        if (verdict !== 'denied') continue;
        const removed = store.revokeOwner(owner.id);
        revoked += removed;
        deps.log.warn(
          { login: owner.login, removed },
          deps.reason ??
            '[gitquire-agents] revoked agent access: user no longer has access to the repository',
        );
      }
    } finally {
      running = false;
    }
    return revoked;
  }
  const timer = setInterval(
    () => {
      runOnce().catch((err: unknown) => {
        deps.log.warn({ err }, '[gitquire-agents] access check failed');
      });
    },
    deps.intervalMs ?? 10 * 60 * 1000,
  );
  timer.unref?.();
  return { runOnce, stop: () => clearInterval(timer) };
}
