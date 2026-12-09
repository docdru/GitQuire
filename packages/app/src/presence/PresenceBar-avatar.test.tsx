import type { AgentPresenceEntry } from '@gitquire/core';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { AgentParticipant } from './use-presence';
import * as actualUseSyncStatus from './use-sync-status';
import * as actualUseSyncToasts from './use-sync-toasts';

let currentAgents: AgentParticipant[] = [];
let crossDocAgents: AgentParticipant[] = [];

vi.doMock('./use-sync-status', () => ({
  ...actualUseSyncStatus,
  useSyncStatus: () => ({ state: 'clean' }),
}));

vi.doMock('./use-sync-toasts', () => ({
  ...actualUseSyncToasts,
  useSyncToasts: () => {},
}));

const { PresenceBar } = await import('./PresenceBar');

function agent(
  agentId: string,
  icon = 'claude',
  currentDoc: string | null = 'x.md',
): AgentParticipant {
  const presence: AgentPresenceEntry = {
    displayName: `Agent-${agentId}`,
    icon,
    color: '#d97757',
    currentDoc,
    mode: 'idle',
    ts: Date.now(),
  };
  return { kind: 'agent', agentId, presence };
}

function render(): string {
  return renderToString(
    <TooltipProvider>
      <PresenceBar current={currentAgents} crossDoc={crossDocAgents} />
    </TooltipProvider>,
  );
}

afterEach(() => {
  currentAgents = [];
  crossDocAgents = [];
});

describe('PresenceBar agent avatars', () => {
  test('a current-doc agent avatar is an image named after the agent, not a button', () => {
    currentAgents = [agent('abc', 'claude', 'notes.md')];
    const html = render();
    expect(html).toContain('data-presence-badge="agent"');
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Agent-abc"');
    expect(html).not.toContain('<button');
  });

  test('a cross-doc agent avatar is marked as cross-doc', () => {
    crossDocAgents = [agent('zzz', 'cursor', 'other.md')];
    const html = render();
    expect(html).toContain('data-presence-badge="agent"');
    expect(html).toContain('data-presence-crossdoc="true"');
    expect(html).not.toContain('<button');
  });

  test('presence bar renders an overflow chip when current-doc agents exceed the primary limit', () => {
    currentAgents = [
      agent('a', 'claude', 'x.md'),
      agent('b', 'cursor', 'x.md'),
      agent('c', 'windsurf', 'x.md'),
      agent('d', 'openai', 'x.md'),
      agent('e', 'cline', 'x.md'),
    ];
    expect(render()).toContain('data-slot="presence-overflow"');
  });
});
