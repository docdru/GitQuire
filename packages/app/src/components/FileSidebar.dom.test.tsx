import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  cloneElement,
  isValidElement,
  type MouseEventHandler,
  type ReactElement,
  type ReactNode,
  useEffect,
} from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { resetFavorites } from '@/lib/gitquire/favorites';
import { getTreeView, resetTreeView } from '@/lib/gitquire/tree-view-store';
import { formatShortcut } from '@/lib/keyboard-shortcuts';
import { emitLocalMenuAction } from '@/lib/local-menu-action-bus';
import { renderLinguiTemplate } from '@/test-utils/lingui-mock';
import { expectVisualClassTokens } from '@/test-utils/visual-contract';

function PassThrough({ children }: { children?: ReactNode }) {
  return <>{children}</>;
}

function TriggerPassThrough({
  children,
  asChild: _asChild,
  ...props
}: {
  children?: ReactNode;
  asChild?: boolean;
  [key: string]: unknown;
}) {
  if (!isValidElement(children)) return children;
  return cloneElement(children as ReactElement<Record<string, unknown>>, props);
}

function ElementPassThrough({
  children,
  asChild: _asChild,
  ...props
}: {
  children?: ReactNode;
  asChild?: boolean;
  [key: string]: unknown;
}) {
  return <div {...props}>{children}</div>;
}

function Button({
  children,
  asChild: _asChild,
  onCheckedChange: _onCheckedChange,
  onClick,
  onSelect,
  size: _size,
  variant: _variant,
  ...props
}: {
  children?: ReactNode;
  asChild?: boolean;
  onCheckedChange?: unknown;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  onSelect?: () => void;
  size?: unknown;
  variant?: unknown;
  [key: string]: unknown;
}) {
  return (
    <button
      type="button"
      onClick={(event) => {
        onClick?.(event);
        onSelect?.();
      }}
      {...props}
    >
      {children}
    </button>
  );
}

function MenuContent({
  children,
  onCloseAutoFocus,
  ...props
}: {
  children?: ReactNode;
  onCloseAutoFocus?: (event: Event) => void;
  [key: string]: unknown;
}) {
  return (
    <div
      role="menu"
      tabIndex={-1}
      onClick={() => onCloseAutoFocus?.(new Event('closeAutoFocus', { cancelable: true }))}
      onKeyDown={() => {}}
      {...props}
    >
      {children}
    </div>
  );
}

type FolderState = { folderCount: number; expandedCount: number };

let sidebarState: 'expanded' | 'collapsed' = 'expanded';
let workspace: { contentDir: string; pathSeparator: string } | null = {
  contentDir: '/tmp/open-knowledge',
  pathSeparator: '/',
};
let activeDocName: string | null = 'docs/current';
let activeTarget: { kind: 'folder'; folderPath: string } | null = {
  kind: 'folder',
  folderPath: 'docs',
};
let folderState: FolderState = { folderCount: 2, expandedCount: 1 };
let hasTemplates = true;
let toastSuccesses: unknown[][] = [];
let toastErrors: unknown[][] = [];
let toastInfos: unknown[][] = [];
const treeListeners = new Set<() => void>();

const treeCalls = {
  collapseAll: vi.fn(() => {}),
  createFromTemplate: vi.fn((_parentDir: string, _templateName: string) => {}),
  expandAll: vi.fn(() => {}),
  startCreating: vi.fn((_kind: 'file' | 'folder', _parentDir: string) => {}),
  startCreatingFromTemplate: vi.fn((_parentDir: string) => {}),
};
function newMenuItem(name: string): HTMLElement {
  return within(screen.getByTestId('new-item-menu')).getByRole('button', {
    name: new RegExp(`^${name}`),
  });
}
function setFolderState(next: FolderState) {
  folderState = next;
  for (const listener of treeListeners) listener();
}

import * as actualLinguiMacro from '@lingui/react/macro';

vi.doMock('@lingui/react/macro', () => ({
  ...actualLinguiMacro,
  Trans: ({ children }: { children?: ReactNode }) => <>{children}</>,
  useLingui: () => ({ t: renderLinguiTemplate }),
}));

vi.doMock('@/lib/perf', () => ({
  ProfilerBoundary: PassThrough,
}));

vi.doMock('@/components/FileTree', () => ({
  FileTree: ({ ref }: { ref?: (handle: unknown) => void }) => {
    useEffect(() => {
      const handle = {
        collapseAll: treeCalls.collapseAll,
        createFromTemplate: treeCalls.createFromTemplate,
        expandAll: treeCalls.expandAll,
        getFolderState: () => folderState,
        isCreationTargetCleared: () => false,
        getUnfoldedFolder: () => null,
        startCreating: treeCalls.startCreating,
        startCreatingFromTemplate: treeCalls.startCreatingFromTemplate,
        subscribe: (listener: () => void) => {
          treeListeners.add(listener);
          return () => treeListeners.delete(listener);
        },
      };
      ref?.(handle);
      return () => ref?.(null);
    }, [ref]);
    return <div data-testid="file-tree-stub" />;
  },
}));

vi.doMock('@/gitquire-favorites/FavoritesList', () => ({
  FavoritesList: () => <div data-testid="favorites-stub" />,
}));

vi.doMock('@/components/ConflictsSection', () => ({
  ConflictsSection: () => <div data-testid="conflicts-section" />,
}));

vi.doMock('@/components/ui/button', () => ({
  Button,
}));

vi.doMock('@/components/ui/context-menu', () => ({
  ContextMenu: PassThrough,
  ContextMenuContent: MenuContent,
  ContextMenuGroup: ElementPassThrough,
  ContextMenuItem: ({
    children,
    disabled,
    onSelect,
    ...props
  }: {
    children?: ReactNode;
    disabled?: boolean;
    onSelect?: () => void;
    [key: string]: unknown;
  }) => (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={() => {
        if (!disabled) onSelect?.();
      }}
      {...props}
    >
      {children}
    </button>
  ),
  ContextMenuCheckboxItem: ({
    checked,
    children,
    disabled,
    onCheckedChange,
    onSelect,
    ...props
  }: {
    checked?: boolean;
    children?: ReactNode;
    disabled?: boolean;
    onCheckedChange?: (checked: boolean) => void;
    onSelect?: (event: Event) => void;
    [key: string]: unknown;
  }) => (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked ? 'true' : 'false'}
      disabled={disabled}
      onClick={() => {
        if (disabled) return;
        onSelect?.(new Event('menu.itemSelect', { cancelable: true }));
        onCheckedChange?.(!checked);
      }}
      {...props}
    >
      {children}
    </button>
  ),
  ContextMenuSeparator: () => <hr data-testid="context-menu-separator" />,
  ContextMenuSub: PassThrough,
  ContextMenuSubContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ContextMenuSubTrigger: Button,
  ContextMenuTrigger: PassThrough,
}));

vi.doMock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: PassThrough,
  DropdownMenuCheckboxItem: ({
    checked,
    children,
    disabled,
    onCheckedChange,
    onSelect,
    ...props
  }: {
    checked?: boolean;
    children?: ReactNode;
    disabled?: boolean;
    onCheckedChange?: (checked: boolean) => void;
    onSelect?: (event: Event) => void;
    [key: string]: unknown;
  }) => (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked ? 'true' : 'false'}
      disabled={disabled}
      onClick={() => {
        if (disabled) return;
        onSelect?.(new Event('menu.itemSelect', { cancelable: true }));
        onCheckedChange?.(!checked);
      }}
      {...props}
    >
      {children}
    </button>
  ),
  DropdownMenuContent: MenuContent,
  DropdownMenuGroup: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) => (
    <fieldset {...props}>{children}</fieldset>
  ),
  DropdownMenuItem: Button,
  DropdownMenuLabel: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuSeparator: () => <hr data-testid="dropdown-menu-separator" />,
  DropdownMenuShortcut: ({ children }: { children?: ReactNode }) => <kbd>{children}</kbd>,
  DropdownMenuSub: PassThrough,
  DropdownMenuSubContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuSubTrigger: Button,
  DropdownMenuTrigger: TriggerPassThrough,
}));

vi.doMock('@/components/ui/sidebar', () => ({
  Sidebar: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) => (
    <aside data-testid="sidebar" {...props}>
      {children}
    </aside>
  ),
  SidebarContent: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) => (
    <main data-testid="sidebar-content" {...props}>
      {children}
    </main>
  ),
  SidebarFooter: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) => (
    <footer data-testid="sidebar-footer" {...props}>
      {children}
    </footer>
  ),
  SidebarHeader: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) => (
    <header data-testid="sidebar-header" {...props}>
      {children}
    </header>
  ),
  SidebarMenu: ElementPassThrough,
  SidebarMenuItem: ElementPassThrough,
  SidebarGroup: ElementPassThrough,
  SidebarGroupContent: ElementPassThrough,
  SidebarGroupLabel: ElementPassThrough,
  SidebarRail: ({ enableToggle }: { enableToggle?: boolean }) => (
    <button data-enable-toggle={String(enableToggle)} data-testid="sidebar-rail" type="button" />
  ),
  useSidebar: () => ({ state: sidebarState }),
}));

vi.doMock('@/editor/DocumentContext', () => ({
  useDocumentContext: () => ({
    activeDocName,
    activeTarget,
  }),
}));

function templateEntries(folderPath: string | null) {
  if (!hasTemplates) return [];
  if (folderPath === '') {
    return [
      {
        name: 'root-daily',
        path: '.gitquire/templates/root-daily.md',
        scope: 'local',
        source_folder: '',
        title: 'Root daily',
      },
    ];
  }
  return [
    {
      name: 'daily',
      path: `${folderPath ?? ''}/.gitquire/templates/daily.md`,
      scope: 'local',
      source_folder: folderPath ?? '',
      title: 'Daily',
    },
  ];
}

vi.doMock('@/hooks/use-folder-config', () => ({
  useFolderConfig: (folderPath: string | null) => ({
    state: {
      status: 'ready',
      data: { folder: { templates_available: templateEntries(folderPath) } },
    },
  }),
}));

vi.doMock('@/lib/use-workspace', () => ({
  useWorkspace: () => workspace,
}));

vi.doMock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => toastErrors.push(args),
    info: (...args: unknown[]) => toastInfos.push(args),
    success: (...args: unknown[]) => toastSuccesses.push(args),
  },
}));

async function renderSidebar() {
  const { FileSidebar } = await import('./FileSidebar');
  return render(<FileSidebar />, {
    wrapper: ({ children }) => <TooltipProvider delayDuration={0}>{children}</TooltipProvider>,
  });
}

describe('FileSidebar runtime behavior', () => {
  beforeEach(() => {
    cleanup();
    try {
      window.localStorage.clear();
    } catch {}
    sidebarState = 'expanded';
    workspace = { contentDir: '/tmp/open-knowledge', pathSeparator: '/' };
    activeDocName = 'docs/current';
    activeTarget = { kind: 'folder', folderPath: 'docs' };
    folderState = { folderCount: 2, expandedCount: 1 };
    hasTemplates = true;
    resetTreeView();
    resetFavorites();
    toastSuccesses = [];
    toastErrors = [];
    toastInfos = [];
    treeListeners.clear();
    for (const fn of [
      treeCalls.collapseAll,
      treeCalls.createFromTemplate,
      treeCalls.expandAll,
      treeCalls.startCreating,
      treeCalls.startCreatingFromTemplate,
    ]) {
      fn.mockClear();
    }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(() => Promise.resolve()),
      },
    });
  });

  afterEach(() => {
    cleanup();
  });

  for (const state of ['expanded', 'collapsed'] as const) {
    test(`${state}, the file list has no top bar, and the project row is its first row`, async () => {
      sidebarState = state;
      const { container } = await renderSidebar();

      expect(screen.queryByTestId('sidebar-header')).toBeNull();
      const content = screen.getByTestId('sidebar-content');
      const projectRow = container.querySelector('[data-sidebar-project-row]') as HTMLElement;
      const conflicts = screen.getByTestId('conflicts-section');
      const rowsAbove = Array.from(content.querySelectorAll('*')).filter(
        (element) =>
          element !== conflicts &&
          !conflicts.contains(element) &&
          !element.contains(projectRow) &&
          (element.compareDocumentPosition(projectRow) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
      );
      expect(rowsAbove, 'only the sync-conflicts slot may sit above the project row').toEqual([]);
      expect(projectRow.textContent).toContain('open-knowledge');
      expect(projectRow.contains(screen.getByTestId('sidebar-toolbar'))).toBe(true);
      expectVisualClassTokens(projectRow.className, ['h-11']);
      expect(screen.queryByRole('button', { name: /^Search/ })).toBeNull();
      expect(screen.queryByText('Project switcher')).toBeNull();
    });
  }

  test('has no tabs while favorites are off', async () => {
    await renderSidebar();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('tabpanel')).toBeNull();
  });

  test('switches to favorites, remembers it, and returns to the tree to create a file', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify({ enabled: true, favorites: [] })),
    ) as typeof fetch;
    try {
      const user = userEvent.setup();
      await renderSidebar();
      const tree = screen.getByTestId('file-tree-stub');
      await user.click(await screen.findByRole('tab', { name: 'Favorites' }));
      expect(screen.getByTestId('favorites-stub')).toBeTruthy();
      expect(screen.getByTestId('file-tree-stub')).toBe(tree);
      resetFavorites();
      expect(screen.getByRole('tab', { name: 'Favorites' }).ariaSelected).toBe('true');

      act(() => emitLocalMenuAction('new-doc'));
      expect(screen.getByRole('tab', { name: 'Files' }).ariaSelected).toBe('true');
      expect(treeCalls.startCreating).toHaveBeenCalledWith('file', 'docs');
      expect(screen.queryByTestId('favorites-stub')).toBeNull();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test('the toolbar holds the tree options and one menu for everything new', async () => {
    const user = userEvent.setup();
    await renderSidebar();
    const toolbar = screen.getByTestId('sidebar-toolbar');
    const menus = [
      within(toolbar).getByTestId('tree-options-menu'),
      within(toolbar).getByTestId('new-item-menu'),
    ];
    const toolbarButtons = within(toolbar)
      .getAllByRole('button')
      .filter((button) => !menus.some((menu) => menu.contains(button)));
    expect(toolbarButtons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Tree view options',
      'New',
    ]);
    expect(newMenuItem('New file').querySelector('kbd')?.textContent).toBe(
      formatShortcut('new-item'),
    );

    await user.hover(within(toolbar).getByRole('button', { name: 'New' }));
    expect(await screen.findByRole('tooltip', { name: 'New' })).toBeTruthy();
  });

  test('toolbar actions use the active folder while tree-state actions smart-hide no-op menu items', async () => {
    await renderSidebar();
    await waitFor(() => expect(treeListeners.size).toBe(1));

    fireEvent.click(newMenuItem('New file'));
    fireEvent.click(newMenuItem('New from template'));
    fireEvent.click(screen.getByRole('button', { name: 'Daily' }));
    fireEvent.click(newMenuItem('New folder'));
    expect(treeCalls.startCreating).toHaveBeenCalledWith('file', 'docs');
    expect(treeCalls.createFromTemplate).toHaveBeenCalledWith('docs', 'daily');
    expect(treeCalls.startCreating).toHaveBeenCalledWith('folder', 'docs');

    expect(screen.getByRole('button', { name: 'Expand all' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Collapse all' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(treeCalls.expandAll).toHaveBeenCalledTimes(1);
    expect(treeCalls.collapseAll).toHaveBeenCalledTimes(1);

    act(() => setFolderState({ folderCount: 2, expandedCount: 2 }));
    expect(screen.queryByRole('button', { name: 'Expand all' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Collapse all' })).toBeTruthy();

    act(() => setFolderState({ folderCount: 2, expandedCount: 0 }));
    expect(screen.getByRole('button', { name: 'Expand all' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Collapse all' })).toBeNull();
  });

  test('toolbar create actions fall back to the workspace root for a revealed .gitquire folder', async () => {
    activeTarget = { kind: 'folder', folderPath: 'notes/.gitquire/templates' };
    await renderSidebar();
    await waitFor(() => expect(treeListeners.size).toBe(1));

    fireEvent.click(newMenuItem('New file'));
    fireEvent.click(newMenuItem('New from template'));
    fireEvent.click(screen.getByRole('button', { name: 'Root daily' }));
    fireEvent.click(newMenuItem('New folder'));

    expect(treeCalls.startCreating).toHaveBeenCalledWith('file', '');
    expect(treeCalls.createFromTemplate).toHaveBeenCalledWith('', 'root-daily');
    expect(treeCalls.startCreating).toHaveBeenCalledWith('folder', '');
  });

  test('toolbar create actions keep a nested non-.ok dotfolder as the create dir', async () => {
    activeTarget = { kind: 'folder', folderPath: 'notes/.obsidian' };
    await renderSidebar();
    await waitFor(() => expect(treeListeners.size).toBe(1));

    fireEvent.click(newMenuItem('New file'));

    expect(treeCalls.startCreating).toHaveBeenCalledWith('file', 'notes/.obsidian');
  });

  test('tree-options trigger stays visible with zero folders and the popover keeps its state-independent items', async () => {
    folderState = { folderCount: 0, expandedCount: 0 };
    await renderSidebar();
    await waitFor(() => expect(treeListeners.size).toBe(1));

    expect(screen.getByRole('button', { name: 'Tree view options' })).toBeTruthy();
    const menu = screen.getByTestId('tree-options-menu');
    expect(within(menu).queryByRole('button', { name: 'Expand all' })).toBeNull();
    expect(within(menu).queryByRole('button', { name: 'Collapse all' })).toBeNull();
    expect(within(menu).getAllByTestId('dropdown-menu-separator')).toHaveLength(1);
    expect(within(menu).getAllByRole('menuitemcheckbox')).toHaveLength(3);
    expect(within(menu).getByRole('button', { name: 'Hide Files' })).toBeTruthy();
  });

  test.each([
    ['tree-options-show-hidden-files', 'showHiddenFiles'],
    ['tree-options-show-ok-folders', 'showOkFolders'],
    ['tree-options-show-other-files', 'showOtherFiles'],
  ] as const)('%s switches the view for this session', async (testId, field) => {
    await renderSidebar();
    expect(getTreeView()[field]).toBe(false);
    fireEvent.click(within(screen.getByTestId('tree-options-menu')).getByTestId(testId));
    expect(getTreeView()[field]).toBe(true);
  });

  test('toolbar and empty-space menu hide "New from template" when no templates exist', async () => {
    hasTemplates = false;
    await renderSidebar();
    await waitFor(() => expect(treeListeners.size).toBe(1));

    expect(screen.queryByRole('button', { name: 'New from template' })).toBeNull();
    expect(screen.queryByTestId('empty-space-menu-new-from-template')).toBeNull();
    expect(screen.getByTestId('empty-space-menu-new-file')).toBeTruthy();
    expect(screen.getByTestId('empty-space-menu-new-folder')).toBeTruthy();
  });
});
