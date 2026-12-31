// oxlint-disable gq/no-physical-direction-utility -- pre-rule backlog — physical margin/padding/inset utilities predate the rule; drain by swapping ml/mr → ms/me, pl/pr → ps/pe, left/right → start/end, then deleting this line. See https://github.com/inkeep/open-knowledge/blob/main/lint-plugins/gq-rules/README.md#no-physical-direction-utility

import { Trans, useLingui } from '@lingui/react/macro';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  FilePlus,
  FolderPlus,
  FoldVertical,
  ListCollapse,
  PanelLeftClose,
  Plus,
  SquarePen,
  UnfoldVertical,
} from 'lucide-react';
import {
  type ComponentProps,
  type FC,
  type MouseEventHandler,
  useEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import { ConflictsSection } from '@/components/ConflictsSection';
import { FileTree, type FileTreeHandle } from '@/components/FileTree';
import { defaultInitialDir, hasOkPathSegment } from '@/components/file-tree-utils';
import { subscribeToFilesSectionReveal } from '@/components/files-section-reveal-store';
import { TemplateMenuRows } from '@/components/template-menu-rows';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarRail,
  useSidebar,
} from '@/components/ui/sidebar';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useDocumentContext } from '@/editor/DocumentContext';
import { FavoritesList } from '@/gitquire-favorites/FavoritesList';
import { useFolderConfig } from '@/hooks/use-folder-config';
import { useIsEmbedded } from '@/hooks/use-is-embedded';
import { subscribeToCreateTopLevelFile } from '@/lib/create-file-events';
import type { GqMenuAction } from '@/lib/desktop-bridge-types';
import {
  resolveActiveTargetAbsPath,
  resolveActiveTargetRelativePath,
} from '@/lib/file-menu-target-resolvers';
import {
  emitFileTreeMenuActionDelete,
  emitFileTreeMenuActionDuplicate,
  emitFileTreeMenuActionRename,
} from '@/lib/file-tree-menu-action-events';
import { setSidebarTab, useFavorites } from '@/lib/gitquire/favorites';
import { useGitQuireRepository } from '@/lib/gitquire/repository';
import { setTreeView, useTreeView } from '@/lib/gitquire/tree-view-store';
import { formatShortcut, formatShortcutLabel } from '@/lib/keyboard-shortcuts';
import { subscribeLocalMenuAction } from '@/lib/local-menu-action-bus';
import { isOverlayLayerOpen } from '@/lib/overlay-layers';
import { ProfilerBoundary } from '@/lib/perf';
import { revealEditorBeforeActing } from '@/lib/reveal-editor';
import { physicalSide, useFileSidebarSide } from '@/lib/sidebar-side-store';
import { useDocumentDirection } from '@/lib/use-document-direction';
import { useWorkspace } from '@/lib/use-workspace';
import { cn } from '@/lib/utils';
import { setViewMenuState } from '@/lib/view-menu-state-store';

const EMPTY_FOLDER_STATE: { folderCount: number; expandedCount: number } = {
  folderCount: 0,
  expandedCount: 0,
};

const SIDEBAR_INTERACTIVE_CONTROL_SELECTOR =
  'button, [role="button"], [role="menuitem"], input, textarea, select, a[href]';

export function isInteractiveSidebarControl(target: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false;
  return target.closest(SIDEBAR_INTERACTIVE_CONTROL_SELECTOR) !== null;
}

export function FileSidebar() {
  return (
    <ProfilerBoundary name="file-sidebar">
      <FileSidebarInner />
    </ProfilerBoundary>
  );
}

interface ToolbarDropdownTriggerProps extends ComponentProps<typeof Button> {
  icon: FC<ComponentProps<'svg'>>;
  label: string;
}

const ToolbarDropdownTrigger: FC<ToolbarDropdownTriggerProps> = ({
  icon: Icon,
  label,
  ...props
}) => {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={label} {...props}>
            <Icon aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
};

function showFilesTab(): void {
  flushSync(() => setSidebarTab('files'));
}

const FILES_TAB_ACTIONS: ReadonlySet<GqMenuAction> = new Set([
  'new-doc',
  'new-folder',
  'new-from-template',
  'rename',
  'toggle-show-hidden-files',
  'toggle-show-ok-folders',
  'toggle-show-other-files',
  'expand-all-tree',
  'collapse-all-tree',
]);

function FileSidebarInner() {
  const { t } = useLingui();
  const fileSidebarSide = useFileSidebarSide();
  const fileSidebarEdge = physicalSide(fileSidebarSide, useDocumentDirection());
  const [tree, setTree] = useState<FileTreeHandle | null>(null);
  const suppressTreeMenuFocusRestoreRef = useRef(false);

  const { activeDocName, activeTarget } = useDocumentContext();
  const activeCreateDir =
    activeTarget?.kind === 'folder' || activeTarget?.kind === 'folder-index'
      ? activeTarget.folderPath
      : defaultInitialDir(activeDocName);
  const baseCreateDir = hasOkPathSegment(activeCreateDir) ? '' : activeCreateDir;
  const [treeCreationCleared, setTreeCreationCleared] = useState(false);
  const [unfoldedFolder, setUnfoldedFolder] = useState<string | null>(null);
  const initialCreateDir = treeCreationCleared ? '' : (unfoldedFolder ?? baseCreateDir);

  const { state: sidebarState, toggleSidebar, setOpen, cover, dismissCover } = useSidebar();
  const isEmbedded = useIsEmbedded();

  const { enabled: favoritesEnabled, tab: sidebarTab } = useFavorites();

  const [folderState, setFolderState] = useState(EMPTY_FOLDER_STATE);

  useEffect(() => {
    if (tree === null) return;
    const sync = () => {
      setFolderState(tree.getFolderState());
      setTreeCreationCleared(tree.isCreationTargetCleared());
      setUnfoldedFolder(tree.getUnfoldedFolder());
    };
    sync();
    return tree.subscribe(sync);
  }, [tree]);

  useEffect(() => {
    if (tree === null) return;
    return subscribeToCreateTopLevelFile((request) => {
      showFilesTab();
      const dir = request.initialDir ?? '';
      if (request.template) {
        tree.createFromTemplate(request.template.folder, request.template.name);
        return;
      }
      tree.startCreating(request.kind ?? 'file', dir);
    });
  }, [tree]);
  const hasFolders = folderState.folderCount > 0;
  const allExpanded = hasFolders && folderState.expandedCount === folderState.folderCount;
  const noneExpanded = folderState.expandedCount === 0;

  const rootFolderConfig = useFolderConfig('');
  const activeFolderSelfFetch = useFolderConfig(initialCreateDir === '' ? null : initialCreateDir);
  const activeFolderConfig = initialCreateDir === '' ? rootFolderConfig : activeFolderSelfFetch;
  const rootHasTemplates =
    rootFolderConfig.state.status === 'ready'
      ? (rootFolderConfig.state.data.folder.templates_available?.length ?? 0) > 0
      : true;
  const activeFolderHasTemplates =
    activeFolderConfig.state.status === 'ready'
      ? (activeFolderConfig.state.data.folder.templates_available?.length ?? 0) > 0
      : true;

  const workspace = useWorkspace();
  const repository = useGitQuireRepository();
  const projectName =
    repository?.name || workspace?.contentDir.split('/').filter(Boolean).pop() || t`Files`;
  const { showHiddenFiles, showOkFolders, showOtherFiles } = useTreeView();
  const [filesOpen, setFilesOpen] = useState(true);
  useEffect(() => subscribeToFilesSectionReveal(() => setFilesOpen(true)), []);
  const showExpandAll = hasFolders && !allExpanded;
  const showCollapseAll = hasFolders && !noneExpanded;
  const showTreeStateSection = showExpandAll || showCollapseAll;
  const createAfterMenuCloseRef = useRef<(() => void) | null>(null);
  const handleCreateMenuCloseAutoFocus = (event: Event) => {
    const create = createAfterMenuCloseRef.current;
    if (!create) return;
    createAfterMenuCloseRef.current = null;
    event.preventDefault();
    create();
  };

  const handleSidebarSurfaceContextMenu: MouseEventHandler<HTMLDivElement> = (event) => {
    if (
      event.target instanceof Element &&
      event.target.closest('[data-sidebar-root-context]') !== null
    ) {
      return;
    }
    if (isInteractiveSidebarControl(event.target)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const handleToolbarCreate = (kind: 'file' | 'folder') => {
    createAfterMenuCloseRef.current = () => tree?.startCreating(kind, initialCreateDir);
  };
  const handleToolbarSelectTemplate = (templateName: string) => {
    createAfterMenuCloseRef.current = () =>
      tree?.createFromTemplate(initialCreateDir, templateName);
  };

  const handleEmptySpaceCreateFile = () => {
    if (!workspace) return;
    createAfterMenuCloseRef.current = () => tree?.startCreating('file', '');
  };
  const handleEmptySpaceSelectTemplate = (templateName: string) => {
    if (!workspace) return;
    createAfterMenuCloseRef.current = () => tree?.createFromTemplate('', templateName);
  };
  const handleEmptySpaceCreateFolder = () => {
    if (!workspace) return;
    createAfterMenuCloseRef.current = () => tree?.startCreating('folder', '');
  };
  const handleEmptySpaceCopyFullPath = async () => {
    if (!workspace) return;
    try {
      await navigator.clipboard.writeText(workspace.contentDir);
      toast.success(t`Copied full path`, { description: workspace.contentDir });
    } catch (err) {
      console.warn('[FileSidebar] clipboard write failed:', err);
      toast.error(t`Could not copy full path`);
    }
  };
  const handleEmptySpaceExpandAll = () => {
    tree?.expandAll();
  };
  const handleEmptySpaceCollapseAll = () => {
    tree?.collapseAll();
  };

  useEffect(() => {
    const snapshot = {
      showHiddenFiles,
      showOkFolders,
      showOtherFiles,
      canExpandAll: showExpandAll,
      canCollapseAll: showCollapseAll,
      sidebarVisible: sidebarState === 'expanded',
    };
    setViewMenuState(snapshot);
  }, [
    showHiddenFiles,
    showOkFolders,
    showOtherFiles,
    showExpandAll,
    showCollapseAll,
    sidebarState,
  ]);

  useEffect(() => {
    return subscribeLocalMenuAction((action) => {
      if (FILES_TAB_ACTIONS.has(action)) showFilesTab();
      const isOkManagedTarget =
        activeTarget !== null && hasOkPathSegment(resolveActiveTargetRelativePath(activeTarget));
      switch (action) {
        case 'new-doc': {
          if (!workspace || !tree) return;
          revealEditorBeforeActing();
          tree.startCreating('file', initialCreateDir);
          return;
        }
        case 'new-folder': {
          if (!workspace || !tree) return;
          revealEditorBeforeActing();
          tree.startCreating('folder', initialCreateDir);
          return;
        }
        case 'new-from-template': {
          if (!workspace || !tree) return;
          revealEditorBeforeActing();
          tree.startCreatingFromTemplate(initialCreateDir);
          return;
        }
        case 'rename': {
          if (!activeTarget || isOkManagedTarget) return;
          revealEditorBeforeActing();
          emitFileTreeMenuActionRename(activeTarget);
          return;
        }
        case 'duplicate': {
          if (!activeTarget || isOkManagedTarget) return;
          revealEditorBeforeActing();
          emitFileTreeMenuActionDuplicate(activeTarget);
          return;
        }
        case 'move-to-trash': {
          if (!activeTarget || isOkManagedTarget) return;
          revealEditorBeforeActing();
          emitFileTreeMenuActionDelete(activeTarget);
          return;
        }
        case 'reveal-in-finder':
        case 'send-to-ai':
          return;
        case 'copy-full-path': {
          if (!workspace) return;
          const absPath = resolveActiveTargetAbsPath(activeTarget, workspace);
          void navigator.clipboard
            .writeText(absPath)
            .then(() => toast.success(t`Copied full path`, { description: absPath }))
            .catch((err: unknown) => {
              console.warn('[FileSidebar] clipboard write failed:', err);
              toast.error(t`Could not copy full path`);
            });
          return;
        }
        case 'copy-relative-path': {
          const relPath = resolveActiveTargetRelativePath(activeTarget);
          if (relPath === '') {
            toast.error(t`No file or folder selected`);
            return;
          }
          void navigator.clipboard
            .writeText(relPath)
            .then(() => toast.success(t`Copied relative path`, { description: relPath }))
            .catch((err: unknown) => {
              console.warn('[FileSidebar] clipboard write failed:', err);
              toast.error(t`Could not copy relative path`);
            });
          return;
        }
        case 'toggle-show-ok-folders': {
          revealEditorBeforeActing();
          setTreeView({ showOkFolders: !showOkFolders });
          return;
        }
        case 'toggle-show-hidden-files': {
          revealEditorBeforeActing();
          setTreeView({ showHiddenFiles: !showHiddenFiles });
          return;
        }
        case 'toggle-show-other-files': {
          revealEditorBeforeActing();
          setTreeView({ showOtherFiles: !showOtherFiles });
          return;
        }
        case 'expand-all-tree': {
          revealEditorBeforeActing();
          tree?.expandAll();
          return;
        }
        case 'collapse-all-tree': {
          revealEditorBeforeActing();
          tree?.collapseAll();
          return;
        }
        case 'toggle-sidebar': {
          revealEditorBeforeActing();
          toggleSidebar();
          return;
        }
        case 'delete':
        case 'toggle-source':
        case 'save-version':
        case 'version-history':
        case 'focus-search':
        case 'focus-command-palette':
        case 'close-active-tab-or-window':
        case 'toggle-doc-panel':
          return;
      }
    });
  }, [
    tree,
    workspace,
    activeTarget,
    initialCreateDir,
    showHiddenFiles,
    showOkFolders,
    showOtherFiles,
    toggleSidebar,
    t,
  ]);

  const backButton = (
    <Button
      data-files-back=""
      variant="ghost"
      size="icon-sm"
      aria-label={t`Back to editor`}
      title={t`Back to editor`}
      onClick={() => dismissCover()}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || isOverlayLayerOpen()) return;
        event.preventDefault();
        dismissCover();
      }}
    >
      <ChevronLeft aria-hidden="true" />
    </Button>
  );

  return (
    <Sidebar variant="inset" side={fileSidebarEdge} className="pt-0">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div // oxlint-disable-line jsx-a11y/no-static-element-interactions -- ContextMenuTrigger delegation surface — display:contents wrapper for the asChild Slot's single-child requirement. Keyboard equivalents live on the individual interactive controls inside (toolbar buttons, Pierre tree rows, sidebar rail); this wrapper has no perceivable interactive surface of its own. The onContextMenu handler delegates the button-target opt-out for the sidebar-wide context menu — same a11y semantics as a Radix Slot.
            className="contents"
            onContextMenu={handleSidebarSurfaceContextMenu}
          >
            <SidebarContent>
              {cover ? null : <ConflictsSection />}
              <Tabs
                value={sidebarTab}
                onValueChange={(value) => setSidebarTab(value === 'favorites' ? value : 'files')}
                className="min-h-0 flex-1 gap-0"
              >
                {favoritesEnabled ? (
                  <div
                    className={cn(
                      'flex shrink-0 items-center gap-1 px-2 pt-2',
                      cover && 'sticky top-0 z-10 bg-sidebar',
                    )}
                  >
                    {cover ? backButton : null}
                    <TabsList className="w-full" aria-label={t`Files and favorites`}>
                      <TabsTrigger value="files">
                        <Trans>Files</Trans>
                      </TabsTrigger>
                      <TabsTrigger value="favorites">
                        <Trans>Favorites</Trans>
                      </TabsTrigger>
                    </TabsList>
                  </div>
                ) : null}
                <div className="relative flex min-h-0 flex-1 flex-col">
                  <TabsContent
                    value="files"
                    forceMount
                    tabIndex={-1}
                    className="flex min-h-0 flex-1 flex-col data-[state=inactive]:invisible data-[state=inactive]:absolute data-[state=inactive]:inset-0"
                    {...(favoritesEnabled ? {} : { role: undefined, 'aria-labelledby': undefined })}
                  >
                    <Collapsible
                      open={filesOpen}
                      onOpenChange={setFilesOpen}
                      className="group/files flex min-h-0 flex-col data-[state=open]:min-h-48 data-[state=open]:flex-1"
                    >
                      <SidebarGroup className="min-h-0 flex-1 px-0 pt-0">
                        <SidebarGroupLabel
                          data-sidebar-project-row=""
                          className={cn(
                            'h-11 shrink-0 gap-1 rounded-none',
                            cover && 'sticky top-0 z-10 bg-sidebar',
                          )}
                        >
                          {cover && !favoritesEnabled ? backButton : null}
                          <CollapsibleTrigger
                            data-sidebar-root-context
                            className="flex min-w-0 flex-1 items-center gap-1.5"
                          >
                            <ChevronRight className="size-4 shrink-0 text-tree-muted transition-transform group-data-[state=open]/files:rotate-90" />
                            <span className="truncate text-sm font-normal text-muted-foreground">
                              {projectName}
                            </span>
                          </CollapsibleTrigger>
                          {/* biome-ignore lint/a11y/useSemanticElements: a toolbar cluster is not a form-control set, so the semantic alternative would impose form-field semantics and chrome. */}
                          <div
                            role="group"
                            aria-label={t`Files toolbar`}
                            data-testid="sidebar-toolbar"
                            className={cn('flex items-center gap-0.5')}
                          >
                            <DropdownMenu>
                              <ToolbarDropdownTrigger
                                icon={ListCollapse}
                                label={t`Tree view options`}
                              />
                              {sidebarState === 'expanded' ? (
                                <DropdownMenuContent
                                  align="end"
                                  className="min-w-52"
                                  data-testid="tree-options-menu"
                                  onCloseAutoFocus={(event) => {
                                    if (!suppressTreeMenuFocusRestoreRef.current) return;
                                    suppressTreeMenuFocusRestoreRef.current = false;
                                    event.preventDefault();
                                  }}
                                >
                                  {showExpandAll ? (
                                    <DropdownMenuItem onSelect={() => tree?.expandAll()}>
                                      <UnfoldVertical aria-hidden="true" />
                                      <Trans>Expand all</Trans>
                                    </DropdownMenuItem>
                                  ) : null}
                                  {showCollapseAll ? (
                                    <DropdownMenuItem onSelect={() => tree?.collapseAll()}>
                                      <FoldVertical aria-hidden="true" />
                                      <Trans>Collapse all</Trans>
                                    </DropdownMenuItem>
                                  ) : null}
                                  {showTreeStateSection ? <DropdownMenuSeparator /> : null}
                                  <DropdownMenuGroup aria-label={t`Show`}>
                                    <DropdownMenuLabel>
                                      <Trans>Show</Trans>
                                    </DropdownMenuLabel>
                                    <DropdownMenuCheckboxItem
                                      checked={showHiddenFiles}
                                      onCheckedChange={(checked) =>
                                        setTreeView({ showHiddenFiles: checked })
                                      }
                                      data-testid="tree-options-show-hidden-files"
                                    >
                                      <Trans>Hidden files</Trans>
                                    </DropdownMenuCheckboxItem>
                                    <DropdownMenuCheckboxItem
                                      checked={showOkFolders}
                                      onCheckedChange={(checked) =>
                                        setTreeView({ showOkFolders: checked })
                                      }
                                      data-testid="tree-options-show-ok-folders"
                                    >
                                      <Trans>.gitquire folders</Trans>
                                    </DropdownMenuCheckboxItem>
                                    <DropdownMenuCheckboxItem
                                      checked={showOtherFiles}
                                      onCheckedChange={(checked) =>
                                        setTreeView({ showOtherFiles: checked })
                                      }
                                      data-testid="tree-options-show-other-files"
                                    >
                                      <Trans>Other files</Trans>
                                    </DropdownMenuCheckboxItem>
                                  </DropdownMenuGroup>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuGroup>
                                    <DropdownMenuItem
                                      data-files-hide=""
                                      onSelect={() => {
                                        suppressTreeMenuFocusRestoreRef.current = true;
                                        setOpen(false);
                                        dismissCover();
                                      }}
                                    >
                                      <PanelLeftClose aria-hidden="true" />
                                      <Trans>Hide Files</Trans>
                                    </DropdownMenuItem>
                                  </DropdownMenuGroup>
                                </DropdownMenuContent>
                              ) : null}
                            </DropdownMenu>
                            <DropdownMenu>
                              <ToolbarDropdownTrigger icon={Plus} label={t`New`} />
                              <DropdownMenuContent
                                align="end"
                                className="min-w-52"
                                data-testid="new-item-menu"
                                onCloseAutoFocus={handleCreateMenuCloseAutoFocus}
                              >
                                <DropdownMenuItem onSelect={() => handleToolbarCreate('file')}>
                                  <SquarePen aria-hidden="true" />
                                  <Trans>New file</Trans>
                                  <DropdownMenuShortcut
                                    aria-label={formatShortcutLabel('new-item')}
                                  >
                                    {formatShortcut('new-item')}
                                  </DropdownMenuShortcut>
                                </DropdownMenuItem>
                                {activeFolderHasTemplates ? (
                                  <DropdownMenuSub>
                                    <DropdownMenuSubTrigger>
                                      <FilePlus aria-hidden="true" />
                                      <Trans>New from template</Trans>
                                    </DropdownMenuSubTrigger>
                                    <DropdownMenuSubContent>
                                      <TemplateMenuRows
                                        parentDir={initialCreateDir}
                                        onSelectTemplate={handleToolbarSelectTemplate}
                                        ItemComponent={DropdownMenuItem}
                                      />
                                    </DropdownMenuSubContent>
                                  </DropdownMenuSub>
                                ) : null}
                                <DropdownMenuItem onSelect={() => handleToolbarCreate('folder')}>
                                  <FolderPlus aria-hidden="true" />
                                  <Trans>New folder</Trans>
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </SidebarGroupLabel>
                        <CollapsibleContent className="flex min-h-0 flex-1 flex-col overflow-hidden">
                          <FileTree ref={setTree} />
                        </CollapsibleContent>
                      </SidebarGroup>
                    </Collapsible>
                  </TabsContent>
                  {favoritesEnabled ? (
                    <TabsContent
                      value="favorites"
                      tabIndex={-1}
                      className="subtle-scrollbar min-h-0 overflow-y-auto pt-1"
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                      }}
                    >
                      <FavoritesList />
                    </TabsContent>
                  ) : null}
                </div>
              </Tabs>
              {cover ? <ConflictsSection /> : null}
            </SidebarContent>
            <SidebarRail
              enableToggle={false}
              enableDrag={!(isEmbedded && sidebarState === 'collapsed')}
              direction={fileSidebarEdge === 'left' ? 'right' : 'left'}
            />
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="min-w-52" onCloseAutoFocus={handleCreateMenuCloseAutoFocus}>
          <ContextMenuItem
            disabled={!workspace}
            onSelect={handleEmptySpaceCreateFile}
            data-testid="empty-space-menu-new-file"
          >
            <SquarePen aria-hidden="true" />
            <Trans>New file</Trans>
          </ContextMenuItem>
          {rootHasTemplates ? (
            <ContextMenuSub>
              <ContextMenuSubTrigger
                disabled={!workspace}
                data-testid="empty-space-menu-new-from-template"
              >
                <FilePlus aria-hidden="true" />
                <Trans>New from template</Trans>
              </ContextMenuSubTrigger>
              <ContextMenuSubContent>
                <TemplateMenuRows
                  parentDir=""
                  onSelectTemplate={handleEmptySpaceSelectTemplate}
                  ItemComponent={ContextMenuItem}
                />
              </ContextMenuSubContent>
            </ContextMenuSub>
          ) : null}
          <ContextMenuItem
            disabled={!workspace}
            onSelect={handleEmptySpaceCreateFolder}
            data-testid="empty-space-menu-new-folder"
          >
            <FolderPlus aria-hidden="true" />
            <Trans>New folder</Trans>
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            disabled={!workspace}
            onSelect={handleEmptySpaceCopyFullPath}
            data-testid="empty-space-menu-copy-full-path"
            aria-label={workspace ? t`Copy full path` : t`Copy full path, No workspace`}
          >
            <Copy aria-hidden="true" />
            <span className="flex-1">
              <Trans>Copy full path</Trans>
            </span>
            {!workspace ? (
              <span aria-hidden="true" className="ml-2 text-muted-foreground text-xs">
                <Trans>No workspace</Trans>
              </span>
            ) : null}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuGroup>
            <ContextMenuCheckboxItem
              checked={showHiddenFiles}
              onCheckedChange={(checked) => setTreeView({ showHiddenFiles: checked })}
              data-testid="empty-space-menu-show-hidden-files"
            >
              <Trans>Show hidden files</Trans>
            </ContextMenuCheckboxItem>
            <ContextMenuCheckboxItem
              checked={showOkFolders}
              onCheckedChange={(checked) => setTreeView({ showOkFolders: checked })}
              data-testid="empty-space-menu-show-ok-folders"
            >
              <Trans>Show .gitquire folders</Trans>
            </ContextMenuCheckboxItem>
            <ContextMenuCheckboxItem
              checked={showOtherFiles}
              onCheckedChange={(checked) => setTreeView({ showOtherFiles: checked })}
              data-testid="empty-space-menu-show-other-files"
            >
              <Trans>Show other files</Trans>
            </ContextMenuCheckboxItem>
          </ContextMenuGroup>
          {showTreeStateSection ? <ContextMenuSeparator /> : null}
          {showExpandAll ? (
            <ContextMenuItem
              onSelect={handleEmptySpaceExpandAll}
              data-testid="empty-space-menu-expand-all"
            >
              <UnfoldVertical aria-hidden="true" />
              <Trans>Expand all</Trans>
            </ContextMenuItem>
          ) : null}
          {showCollapseAll ? (
            <ContextMenuItem
              onSelect={handleEmptySpaceCollapseAll}
              data-testid="empty-space-menu-collapse-all"
            >
              <FoldVertical aria-hidden="true" />
              <Trans>Collapse all</Trans>
            </ContextMenuItem>
          ) : null}
        </ContextMenuContent>
      </ContextMenu>
    </Sidebar>
  );
}
