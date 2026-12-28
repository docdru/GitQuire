// oxlint-disable gq/no-physical-direction-utility -- pre-rule backlog — physical margin/padding/inset utilities predate the rule; drain by swapping ml/mr → ms/me, pl/pr → ps/pe, left/right → start/end, then deleting this line. See https://github.com/inkeep/open-knowledge/blob/main/lint-plugins/gq-rules/README.md#no-physical-direction-utility

import { humanFormat } from '@gitquire/core/config/errors';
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
  Paperclip,
  SquarePen,
  UnfoldVertical,
} from 'lucide-react';
import {
  type FC,
  type MouseEventHandler,
  type ReactElement,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';
import { ConflictsSection } from '@/components/ConflictsSection';
import { FileTree, type FileTreeHandle } from '@/components/FileTree';
import { defaultInitialDir, hasOkPathSegment } from '@/components/file-tree-utils';
import { subscribeToFilesSectionReveal } from '@/components/files-section-reveal-store';
import { useOptionalPageList } from '@/components/PageListContext';
import {
  SidebarToolbarButton as ToolbarButton,
  type SidebarToolbarButtonProps as ToolbarButtonProps,
} from '@/components/SidebarToolbarButton';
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
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useDocumentContext } from '@/editor/DocumentContext';
import { useFolderConfig } from '@/hooks/use-folder-config';
import { useIsEmbedded } from '@/hooks/use-is-embedded';
import { useSettingsLoadingReason } from '@/lib/config-context';
import { useConfigContext } from '@/lib/config-provider';
import { subscribeToCreateTopLevelFile } from '@/lib/create-file-events';
import {
  resolveActiveTargetAbsPath,
  resolveActiveTargetRelativePath,
} from '@/lib/file-menu-target-resolvers';
import {
  emitFileTreeMenuActionDelete,
  emitFileTreeMenuActionDuplicate,
  emitFileTreeMenuActionRename,
} from '@/lib/file-tree-menu-action-events';
import { createAssetFolders, hasAssetFolders } from '@/lib/gitquire/asset-folders';
import { useGitQuireRepository } from '@/lib/gitquire/repository';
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

const ToolbarDropdownTrigger: FC<ToolbarButtonProps> = ({ icon: Icon, label, ...props }) => {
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

function SettingsLoadingMenuGroupTooltip({
  children,
  reason,
}: {
  children: ReactElement;
  reason: string | null;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      {reason === null ? null : <TooltipContent>{reason}</TooltipContent>}
    </Tooltip>
  );
}

function FileSidebarInner() {
  const { t } = useLingui();
  const fileSidebarSide = useFileSidebarSide();
  const fileSidebarEdge = physicalSide(fileSidebarSide, useDocumentDirection());
  const settingsLoadingReasonId = useId();
  const [tree, setTree] = useState<FileTreeHandle | null>(null);
  const suppressTreeMenuFocusRestoreRef = useRef(false);

  const { activeDocName, activeTarget } = useDocumentContext();
  const activeCreateDir =
    activeTarget?.kind === 'folder' || activeTarget?.kind === 'folder-index'
      ? activeTarget.folderPath
      : defaultInitialDir(activeDocName);
  const baseCreateDir = hasOkPathSegment(activeCreateDir) ? '' : activeCreateDir;
  const [treeCreationCleared, setTreeCreationCleared] = useState(false);
  const initialCreateDir = treeCreationCleared ? '' : baseCreateDir;

  const { state: sidebarState, toggleSidebar, setOpen, cover, dismissCover } = useSidebar();
  const isEmbedded = useIsEmbedded();

  const [folderState, setFolderState] = useState(EMPTY_FOLDER_STATE);

  useEffect(() => {
    if (tree === null) return;
    const sync = () => {
      setFolderState(tree.getFolderState());
      setTreeCreationCleared(tree.isCreationTargetCleared());
    };
    sync();
    return tree.subscribe(sync);
  }, [tree]);

  useEffect(() => {
    if (tree === null) return;
    return subscribeToCreateTopLevelFile((request) => {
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
  const { projectLocalBinding, projectLocalSynced, userBinding, userSynced, merged } =
    useConfigContext();
  const pageList = useOptionalPageList();
  const projectLocalBindingReady = projectLocalSynced && projectLocalBinding !== null;
  const settingsLoadingReason = useSettingsLoadingReason();
  const pendingSettingsReason = projectLocalBindingReady ? null : settingsLoadingReason;
  const showHiddenFiles = merged?.appearance?.sidebar?.showHiddenFiles ?? false;
  const showOkFolders = merged?.appearance?.sidebar?.showOkFolders ?? false;
  const showOnlyMarkdownFiles = merged?.appearance?.sidebar?.showOnlyMarkdownFiles ?? false;
  const showAssetFolders = merged?.appearance?.sidebar?.showAssetFolders ?? false;
  const wikiHasAssetFolders =
    pageList !== null &&
    hasAssetFolders(
      createAssetFolders(merged?.content?.attachmentFolderPath, pageList.pages),
      pageList,
    );
  const [filesOpen, setFilesOpen] = useState(true);
  useEffect(() => subscribeToFilesSectionReveal(() => setFilesOpen(true)), []);
  const showExpandAll = hasFolders && !allExpanded;
  const showCollapseAll = hasFolders && !noneExpanded;
  const showTreeStateSection = showExpandAll || showCollapseAll;
  const suppressCreateMenuFocusRestoreRef = useRef(false);
  const handleCreateMenuCloseAutoFocus = (event: Event) => {
    if (!suppressCreateMenuFocusRestoreRef.current) return;
    suppressCreateMenuFocusRestoreRef.current = false;
    event.preventDefault();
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

  const handleEmptySpaceCreateFile = () => {
    if (!workspace) return;
    suppressCreateMenuFocusRestoreRef.current = true;
    tree?.startCreating('file', '');
  };
  const handleEmptySpaceSelectTemplate = (templateName: string) => {
    if (!workspace) return;
    suppressCreateMenuFocusRestoreRef.current = true;
    tree?.createFromTemplate('', templateName);
  };
  const handleEmptySpaceCreateFolder = () => {
    if (!workspace) return;
    suppressCreateMenuFocusRestoreRef.current = true;
    tree?.startCreating('folder', '');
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
  const patchSidebarVisibility = (sidebar: {
    showHiddenFiles?: boolean;
    showOkFolders?: boolean;
    showOnlyMarkdownFiles?: boolean;
  }) => {
    if (!projectLocalBindingReady) {
      toast.info(settingsLoadingReason, { id: 'sidebar-settings-not-ready' });
      return;
    }
    const result = projectLocalBinding.patch({ appearance: { sidebar } });
    if (!result.ok) {
      console.warn('[FileSidebar] sidebar visibility toggle rejected:', humanFormat(result.error));
      toast.error(t`Could not update sidebar settings`, {
        description: humanFormat(result.error),
      });
    }
  };
  const setAssetFoldersShown = (shown: boolean) => {
    if (!userSynced || !userBinding) {
      toast.info(settingsLoadingReason, { id: 'sidebar-settings-not-ready' });
      return;
    }
    const result = userBinding.patch({ appearance: { sidebar: { showAssetFolders: shown } } });
    if (!result.ok) {
      console.warn('[FileSidebar] asset folders toggle rejected:', humanFormat(result.error));
      toast.error(t`Could not update sidebar settings`, {
        description: humanFormat(result.error),
      });
    }
  };
  const preventPendingSettingsSelection = (event: Event) => {
    if (!projectLocalBindingReady) event.preventDefault();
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
      showAssetFolders,
      showOkFolders,
      showOnlyMarkdownFiles,
      canExpandAll: showExpandAll,
      canCollapseAll: showCollapseAll,
      sidebarVisible: sidebarState === 'expanded',
    };
    setViewMenuState(snapshot);
  }, [
    showHiddenFiles,
    showAssetFolders,
    showOkFolders,
    showOnlyMarkdownFiles,
    showExpandAll,
    showCollapseAll,
    sidebarState,
  ]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: patchSidebarVisibility and setAssetFoldersShown are behaviorally stable — their binding, readiness, and t inputs are already deps; listing the helpers themselves would re-create the subscription every render (sibling pattern: CommandPalette's refreshSemanticStatus).
  useEffect(() => {
    return subscribeLocalMenuAction((action) => {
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
          patchSidebarVisibility({ showOkFolders: !showOkFolders });
          return;
        }
        case 'toggle-show-hidden-files': {
          revealEditorBeforeActing();
          patchSidebarVisibility({ showHiddenFiles: !showHiddenFiles });
          return;
        }
        case 'toggle-show-asset-folders': {
          revealEditorBeforeActing();
          setAssetFoldersShown(!showAssetFolders);
          return;
        }
        case 'toggle-show-only-markdown-files': {
          revealEditorBeforeActing();
          patchSidebarVisibility({ showOnlyMarkdownFiles: !showOnlyMarkdownFiles });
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
    projectLocalBinding,
    projectLocalBindingReady,
    userBinding,
    userSynced,
    settingsLoadingReason,
    showHiddenFiles,
    showAssetFolders,
    showOkFolders,
    showOnlyMarkdownFiles,
    toggleSidebar,
    t,
  ]);

  return (
    <Sidebar variant="inset" side={fileSidebarEdge} className="pt-0">
      {pendingSettingsReason ? (
        <span id={settingsLoadingReasonId} className="sr-only">
          {pendingSettingsReason}
        </span>
      ) : null}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div // oxlint-disable-line jsx-a11y/no-static-element-interactions -- ContextMenuTrigger delegation surface — display:contents wrapper for the asChild Slot's single-child requirement. Keyboard equivalents live on the individual interactive controls inside (toolbar buttons, Pierre tree rows, sidebar rail); this wrapper has no perceivable interactive surface of its own. The onContextMenu handler delegates the button-target opt-out for the sidebar-wide context menu — same a11y semantics as a Radix Slot.
            className="contents"
            onContextMenu={handleSidebarSurfaceContextMenu}
          >
            <SidebarContent>
              {cover ? null : <ConflictsSection />}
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
                    {cover ? (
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
                    ) : null}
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
                        <ToolbarDropdownTrigger icon={ListCollapse} label={t`Tree view options`} />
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
                            <SettingsLoadingMenuGroupTooltip reason={pendingSettingsReason}>
                              <DropdownMenuGroup aria-label={t`Show`}>
                                <DropdownMenuLabel>
                                  <Trans>Show</Trans>
                                </DropdownMenuLabel>
                                <DropdownMenuCheckboxItem
                                  checked={showHiddenFiles}
                                  onCheckedChange={(checked) =>
                                    patchSidebarVisibility({ showHiddenFiles: checked })
                                  }
                                  aria-disabled={pendingSettingsReason ? true : undefined}
                                  onSelect={preventPendingSettingsSelection}
                                  aria-describedby={
                                    pendingSettingsReason ? settingsLoadingReasonId : undefined
                                  }
                                  data-testid="tree-options-show-hidden-files"
                                >
                                  <Trans>Hidden files</Trans>
                                </DropdownMenuCheckboxItem>
                                <DropdownMenuCheckboxItem
                                  checked={showOkFolders}
                                  onCheckedChange={(checked) =>
                                    patchSidebarVisibility({ showOkFolders: checked })
                                  }
                                  aria-disabled={pendingSettingsReason ? true : undefined}
                                  onSelect={preventPendingSettingsSelection}
                                  aria-describedby={
                                    pendingSettingsReason ? settingsLoadingReasonId : undefined
                                  }
                                  data-testid="tree-options-show-ok-folders"
                                >
                                  <Trans>.gitquire folders</Trans>
                                </DropdownMenuCheckboxItem>
                                <DropdownMenuCheckboxItem
                                  checked={showOnlyMarkdownFiles}
                                  onCheckedChange={(checked) =>
                                    patchSidebarVisibility({ showOnlyMarkdownFiles: checked })
                                  }
                                  aria-disabled={pendingSettingsReason ? true : undefined}
                                  onSelect={preventPendingSettingsSelection}
                                  aria-describedby={
                                    pendingSettingsReason ? settingsLoadingReasonId : undefined
                                  }
                                  data-testid="tree-options-show-only-markdown-files"
                                >
                                  <Trans>Only markdown files</Trans>
                                </DropdownMenuCheckboxItem>
                              </DropdownMenuGroup>
                            </SettingsLoadingMenuGroupTooltip>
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
                      {wikiHasAssetFolders ? (
                        <ToolbarButton
                          icon={Paperclip}
                          label={t`Show asset folders`}
                          aria-pressed={showAssetFolders}
                          className="aria-pressed:bg-sidebar-accent aria-pressed:text-sidebar-accent-foreground"
                          onClick={() => setAssetFoldersShown(!showAssetFolders)}
                          data-testid="toggle-asset-folders"
                        />
                      ) : null}
                      <ToolbarButton
                        icon={SquarePen}
                        label={t`New file`}
                        onClick={() => tree?.startCreating('file', initialCreateDir)}
                        shortcutId="new-item"
                      />
                      {activeFolderHasTemplates ? (
                        <DropdownMenu>
                          <ToolbarDropdownTrigger icon={FilePlus} label={t`New from template`} />
                          <DropdownMenuContent
                            align="end"
                            className="min-w-52"
                            onCloseAutoFocus={handleCreateMenuCloseAutoFocus}
                          >
                            <TemplateMenuRows
                              parentDir={initialCreateDir}
                              onSelectTemplate={(templateName) => {
                                suppressCreateMenuFocusRestoreRef.current = true;
                                tree?.createFromTemplate(initialCreateDir, templateName);
                              }}
                              ItemComponent={DropdownMenuItem}
                            />
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                      <ToolbarButton
                        icon={FolderPlus}
                        label={t`New folder`}
                        onClick={() => tree?.startCreating('folder', initialCreateDir)}
                      />
                    </div>
                  </SidebarGroupLabel>
                  <CollapsibleContent className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <FileTree ref={setTree} />
                  </CollapsibleContent>
                </SidebarGroup>
              </Collapsible>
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
          <SettingsLoadingMenuGroupTooltip reason={pendingSettingsReason}>
            <ContextMenuGroup>
              <ContextMenuCheckboxItem
                checked={showHiddenFiles}
                onCheckedChange={(checked) => patchSidebarVisibility({ showHiddenFiles: checked })}
                aria-disabled={pendingSettingsReason ? true : undefined}
                onSelect={preventPendingSettingsSelection}
                aria-describedby={pendingSettingsReason ? settingsLoadingReasonId : undefined}
                data-testid="empty-space-menu-show-hidden-files"
              >
                <Trans>Show hidden files</Trans>
              </ContextMenuCheckboxItem>
              <ContextMenuCheckboxItem
                checked={showOkFolders}
                onCheckedChange={(checked) => patchSidebarVisibility({ showOkFolders: checked })}
                aria-disabled={pendingSettingsReason ? true : undefined}
                onSelect={preventPendingSettingsSelection}
                aria-describedby={pendingSettingsReason ? settingsLoadingReasonId : undefined}
                data-testid="empty-space-menu-show-ok-folders"
              >
                <Trans>Show .gitquire folders</Trans>
              </ContextMenuCheckboxItem>
              <ContextMenuCheckboxItem
                checked={showOnlyMarkdownFiles}
                onCheckedChange={(checked) =>
                  patchSidebarVisibility({ showOnlyMarkdownFiles: checked })
                }
                aria-disabled={pendingSettingsReason ? true : undefined}
                onSelect={preventPendingSettingsSelection}
                aria-describedby={pendingSettingsReason ? settingsLoadingReasonId : undefined}
                data-testid="empty-space-menu-show-only-markdown-files"
              >
                <Trans>Show only markdown files</Trans>
              </ContextMenuCheckboxItem>
            </ContextMenuGroup>
          </SettingsLoadingMenuGroupTooltip>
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
