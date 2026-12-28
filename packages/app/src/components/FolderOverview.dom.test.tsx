import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('@/components/PageListContext', () => ({
  usePageList: () => ({
    assetPaths: new Set(['team/alpha.csv', 'team/zeta.pdf']),
    filePaths: new Set<string>(),
    folderPaths: new Set(['team', 'team/middle', 'rules']),
    loading: false,
    pages: new Set(['team/beta', 'team/omega', 'rules/AGENTS', 'rules/plan']),
    pageTitles: new Map<string, string>(),
    pageMeta: new Map([
      ['team/beta', { size: 1, modified: '2026-01-02T00:00:00.000Z', docExt: '.md' }],
      ['team/omega', { size: 1, modified: '2026-01-01T00:00:00.000Z', docExt: '.md' }],
    ]),
  }),
}));
vi.mock('@/lib/config-provider', () => ({ useConfigContext: () => ({ merged: null }) }));
vi.mock('@/hooks/use-folder-config', () => ({
  useFolderConfig: () => ({ state: { status: 'loading' }, refresh: () => {} }),
}));
vi.mock('@/lib/gitquire/folder-icons', () => ({ useFolderIcons: () => new Map() }));
vi.mock('@/components/FolderIconButton', () => ({ FolderIconButton: () => null }));
vi.mock('@/components/FolderPropertiesCard', () => ({ FolderPropertiesCard: () => null }));
vi.mock('@/components/FolderTimelineCard', () => ({ FolderTimelineCard: () => null }));
vi.mock('@/components/TemplatesCard', () => ({ TemplatesCard: () => null }));
vi.mock('@/components/NewItemDialog', () => ({ NewItemDialog: () => null }));

const { FolderOverview } = await import('./FolderOverview');
const { resetTreeView, setTreeView } = await import('@/lib/gitquire/tree-view-store');

function listedNames() {
  return screen.getAllByRole('link').map((link) => link.textContent);
}

afterEach(() => {
  cleanup();
  resetTreeView();
});

describe('FolderOverview', () => {
  test('lists folders, then pages, then other files in every sort order', async () => {
    const user = userEvent.setup();
    render(<FolderOverview folderPath="team" />);
    expect(listedNames()).toEqual(['middle', 'beta', 'omega', 'alpha.csv', 'zeta.pdf']);

    await user.click(screen.getByRole('button', { name: 'Name' }));
    expect(listedNames()).toEqual(['middle', 'omega', 'beta', 'zeta.pdf', 'alpha.csv']);

    await user.click(screen.getByRole('button', { name: 'Modified' }));
    expect(listedNames()).toEqual(['middle', 'omega', 'beta', 'alpha.csv', 'zeta.pdf']);
  });

  test('lists AGENTS only while hidden files are shown', () => {
    render(<FolderOverview folderPath="rules" />);
    expect(listedNames()).toEqual(['plan']);
    act(() => setTreeView({ showHiddenFiles: true }));
    expect(listedNames()).toEqual(['AGENTS', 'plan']);
  });
});
