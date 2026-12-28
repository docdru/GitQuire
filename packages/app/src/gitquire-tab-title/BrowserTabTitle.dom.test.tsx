import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ResolvedNavigationTarget } from '@/components/navigation-targets';
import { setUnreadMentions } from '@/lib/gitquire/unread-mentions-store';
import { BrowserTabTitle } from './BrowserTabTitle';

const state = vi.hoisted(() => ({
  activeTarget: null as ResolvedNavigationTarget | null,
  viewing: null as { slug: string } | null,
}));

vi.mock('@/editor/DocumentContext', () => ({
  useDocumentContext: () => ({ activeTarget: state.activeTarget }),
}));
vi.mock('@/components/PageListContext', () => ({
  usePageList: () => ({ pageTitles: new Map([['notes/meeting', 'Meeting notes']]) }),
}));
vi.mock('@/lib/gitquire/drafts-store', () => ({
  useDraftState: () => ({ loaded: true, list: null, current: { viewing: state.viewing } }),
}));
vi.mock('@/lib/gitquire/repository', () => ({
  useGitQuireRepository: () => ({ owner: 'alice', name: 'team-wiki', url: '', host: 'GitHub' }),
}));
vi.mock('@/lib/use-workspace', () => ({ useWorkspace: () => null }));

const MEETING: ResolvedNavigationTarget = {
  kind: 'doc',
  target: 'notes/meeting',
  docName: 'notes/meeting',
};

beforeEach(() => {
  state.activeTarget = null;
  state.viewing = null;
  document.title = 'GitQuire';
});

afterEach(() => {
  cleanup();
  setUnreadMentions(0);
});

test('follows the open page', () => {
  const { rerender } = render(<BrowserTabTitle />);
  expect(document.title).toBe('team-wiki · GitQuire');
  state.activeTarget = MEETING;
  rerender(<BrowserTabTitle key="open" />);
  expect(document.title).toBe('Meeting notes · team-wiki');
});

test('marks a draft and counts unread mentions as they arrive', () => {
  state.activeTarget = MEETING;
  state.viewing = { slug: 'draft-1' };
  render(<BrowserTabTitle />);
  expect(document.title).toBe('Draft: Meeting notes · team-wiki');
  act(() => setUnreadMentions(2));
  expect(document.title).toBe('(2) Draft: Meeting notes · team-wiki');
  act(() => setUnreadMentions(0));
  expect(document.title).toBe('Draft: Meeting notes · team-wiki');
});

test('marks a draft with no page open', () => {
  state.viewing = { slug: 'draft-1' };
  render(<BrowserTabTitle />);
  expect(document.title).toBe('Draft: team-wiki · GitQuire');
});
