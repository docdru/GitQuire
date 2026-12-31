import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { Favorite } from '@/lib/gitquire/favorites';
import { renderLinguiTemplate } from '@/test-utils/lingui-mock';

const linguiMacroMock = {
  t: renderLinguiTemplate,
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: renderLinguiTemplate }),
};
vi.doMock('@lingui/core/macro', () => linguiMacroMock);
vi.doMock('@lingui/react/macro', () => linguiMacroMock);

const toastErrors: unknown[][] = [];
vi.doMock('sonner', () => ({ toast: { error: (...args: unknown[]) => toastErrors.push(args) } }));
vi.doMock('@/lib/gitquire/folder-icons', () => ({ useFolderIcons: () => new Map() }));
vi.doMock('@/lib/config-provider', () => ({ useConfigContext: () => ({ merged: null }) }));

const openTarget = vi.fn();
const notifySidebarFileSelected = vi.fn();
vi.doMock('@/editor/DocumentContext', () => ({
  useDocumentContext: () => ({ activeDocName: 'team/Plan', activeTarget: null, openTarget }),
}));
vi.doMock('@/components/ui/sidebar', () => ({
  useSidebar: () => ({ notifySidebarFileSelected }),
}));

let pages = new Set<string>();
vi.doMock('@/components/PageListContext', () => ({
  usePageList: () => ({
    pages,
    folderPaths: new Set(['team']),
    pageMeta: new Map(),
    loading: false,
  }),
}));

const { FavoritesList } = await import('./FavoritesList');
const { FavoriteButton } = await import('./FavoriteButton');
const { resetFavorites } = await import('@/lib/gitquire/favorites');

const page = (path: string): Favorite => ({ kind: 'page', path });
const team: Favorite = { kind: 'folder', path: 'team' };
let saved: Favorite[];
let enabled: boolean;
let refuse: { status: number; error: string } | null;
let sent: unknown[];
const realFetch = globalThis.fetch;

beforeEach(() => {
  pages = new Set(['team/Plan', 'Welcome', 'Apples']);
  saved = [page('team/Plan'), page('Deleted'), team, page('Welcome'), page('Apples')];
  enabled = true;
  refuse = null;
  sent = [];
  toastErrors.length = 0;
  window.localStorage.clear();
  resetFavorites();
  globalThis.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const change = JSON.parse(String(init.body));
      sent.push(change);
      if (refuse !== null) {
        return new Response(JSON.stringify({ error: refuse.error }), { status: refuse.status });
      }
      if (change.action === 'order') saved = change.favorites;
      if (change.action === 'add') saved = [...saved, change.favorite];
      if (change.action === 'remove') {
        saved = saved.filter(({ path }) => path !== change.favorite.path);
      }
    }
    return new Response(JSON.stringify({ enabled, favorites: enabled ? saved : [] }));
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

const shown = () =>
  screen.queryAllByTestId('favorite-row').map((row) => row.getAttribute('data-favorite-path'));

async function renderList() {
  render(<FavoritesList />);
  await waitFor(() => expect(shown().length).toBeGreaterThan(0));
}

async function choose(name: string, item: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: `Options for ${name}` }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
}

describe('FavoritesList', () => {
  test('lists what exists in the saved order, with the folder and the open page marked', async () => {
    await renderList();
    expect(shown()).toEqual(['team/Plan', 'team', 'Welcome', 'Apples']);
    const [plan, folder] = screen.getAllByTestId('favorite-row');
    expect(plan.textContent).toBe('Planteam');
    expect(within(plan).getByRole('button', { current: 'page' })).toBeTruthy();
    expect(within(folder).queryByRole('button', { current: 'page' })).toBeNull();
  });

  test('opens pages and folders', async () => {
    const user = userEvent.setup();
    await renderList();
    await user.click(screen.getByRole('button', { name: 'Welcome' }));
    expect(openTarget.mock.lastCall?.[0]).toEqual({
      kind: 'doc',
      target: 'Welcome',
      docName: 'Welcome',
    });
    expect(notifySidebarFileSelected).toHaveBeenLastCalledWith('Welcome');
    await user.click(screen.getByRole('button', { name: 'team' }));
    expect(openTarget.mock.lastCall?.[0]).toMatchObject({ kind: 'folder', folderPath: 'team' });
  });

  test('moves, sorts and removes from the row menu without losing a hidden favorite', async () => {
    await renderList();
    await choose('Welcome', 'Move up');
    expect(shown()).toEqual(['team/Plan', 'Welcome', 'team', 'Apples']);
    await waitFor(() => expect(saved.map(({ path }) => path)[1]).toBe('Deleted'));
    await choose('team', 'Sort all A to Z');
    expect(shown()).toEqual(['Apples', 'team/Plan', 'team', 'Welcome']);
    await choose('Plan', 'Remove from favorites');
    expect(shown()).toEqual(['Apples', 'team', 'Welcome']);
    await waitFor(() => expect(sent).toHaveLength(3));
  });

  test('puts the saved list back and says so when saving fails', async () => {
    await renderList();
    refuse = { status: 500, error: 'internal' };
    await choose('Welcome', 'Move up');
    await waitFor(() => expect(toastErrors).toHaveLength(1));
    expect(shown()).toEqual(['team/Plan', 'team', 'Welcome', 'Apples']);
  });

  test('explains how to add one when there are none', async () => {
    saved = [page('Deleted')];
    render(<FavoritesList />);
    expect(await screen.findByText('No favorites yet')).toBeTruthy();
  });
});

describe('FavoriteButton', () => {
  const star = (path = 'New') =>
    render(<FavoriteButton {...page(path)} />, { wrapper: TooltipProvider });

  test('is not offered for documents the list does not show', async () => {
    star('New');
    await screen.findByRole('button', { name: 'Add to favorites' });
    cleanup();
    for (const path of ['team/flow.mmd', 'team/board.excalidraw', 'team/data.json']) star(path);
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('stars and unstars a page', async () => {
    const user = userEvent.setup();
    star();
    await user.click(await screen.findByRole('button', { name: 'Add to favorites' }));
    await user.click(await screen.findByRole('button', { name: 'Remove from favorites' }));
    expect(await screen.findByRole('button', { name: 'Add to favorites' })).toBeTruthy();
    await waitFor(() =>
      expect(sent).toEqual([
        { action: 'add', favorite: page('New') },
        { action: 'remove', favorite: page('New') },
      ]),
    );
  });

  test('names the limit when the list is full', async () => {
    refuse = { status: 409, error: 'too-many-favorites' };
    star();
    await userEvent.click(await screen.findByRole('button', { name: 'Add to favorites' }));
    await waitFor(() =>
      expect(toastErrors[0]?.[1]).toEqual({
        description: 'You have too many favorites. Remove one first.',
      }),
    );
    expect(screen.getByRole('button', { name: 'Add to favorites' })).toBeTruthy();
  });

  test('is absent without a signed-in person', async () => {
    enabled = false;
    star();
    await act(async () => {});
    expect(screen.queryByRole('button')).toBeNull();
  });
});
