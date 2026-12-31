import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  MouseSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  ArrowDown,
  ArrowDownAZ,
  ArrowUp,
  Folder,
  MoreHorizontal,
  Star,
  StarOff,
} from 'lucide-react';
import { useState } from 'react';
import { FileEntryIcon } from '@/components/file-entry-icon';
import { largeFileNavigationTarget } from '@/components/navigation-targets';
import { usePageList } from '@/components/PageListContext';
import { UserText } from '@/components/UserText';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useSidebar } from '@/components/ui/sidebar';
import { useDocumentContext } from '@/editor/DocumentContext';
import { previewOpenDisposition } from '@/editor/preview-open-disposition';
import { useConfigContext } from '@/lib/config-provider';
import { hashFromDocName, hashFromFolderPath, pushHashWithoutNavigation } from '@/lib/doc-hash';
import { type Favorite, favoriteKey, useFavorites } from '@/lib/gitquire/favorites';
import { useFolderIcons } from '@/lib/gitquire/folder-icons';
import { cn } from '@/lib/utils';
import { saveFavorites } from './favorite-actions';
import { favoriteName, parentFolder, sortedByName, withVisibleOrder } from './favorite-order';

function FavoriteIcon({ favorite }: { favorite: Favorite }) {
  const { pageMeta } = usePageList();
  const folderIcon = useFolderIcons().get(favorite.path);
  if (favorite.kind === 'page') {
    return (
      <FileEntryIcon
        kind="file"
        path={favorite.path}
        docExt={pageMeta.get(favorite.path)?.docExt}
        className="size-3.5 text-tree-muted"
        showExtensionBadge={false}
      />
    );
  }
  if (folderIcon === undefined) {
    return <Folder aria-hidden="true" className="size-3.5 shrink-0 text-tree-muted" />;
  }
  return (
    <span aria-hidden="true" className="w-3.5 shrink-0 text-center text-sm leading-none">
      {folderIcon}
    </span>
  );
}

interface FavoriteRowProps {
  favorite: Favorite;
  active: boolean;
  onOpen: () => void;
  onMoveUp: (() => void) | undefined;
  onMoveDown: (() => void) | undefined;
  onSort: (() => void) | undefined;
}

function FavoriteRow({ favorite, active, onOpen, onMoveUp, onMoveDown, onSort }: FavoriteRowProps) {
  const { t } = useLingui();
  const [menuOpen, setMenuOpen] = useState(false);
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: favoriteKey(favorite),
  });
  const name = favoriteName(favorite);
  const parent = parentFolder(favorite);
  return (
    <li
      ref={setNodeRef}
      data-testid="favorite-row"
      data-favorite-path={favorite.path}
      style={{
        transform: CSS.Translate.toString(transform && { ...transform, x: 0 }),
        transition,
      }}
      className={cn(
        'group/favorite relative flex items-center rounded-md hover:bg-sidebar-hover',
        active && 'bg-sidebar-accent hover:bg-sidebar-accent',
        isDragging && 'z-10 bg-sidebar-hover shadow-sm',
      )}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(true);
      }}
      {...listeners}
    >
      <Button
        variant="ghost"
        size="sm"
        aria-current={active ? 'page' : undefined}
        title={favorite.path}
        onClick={onOpen}
        className={cn(
          'h-7 min-w-0 flex-1 justify-start gap-2 px-2 font-normal text-foreground text-sm hover:bg-transparent pointer-coarse:h-10 dark:hover:bg-transparent',
          active && 'text-sidebar-accent-foreground hover:text-sidebar-accent-foreground',
        )}
      >
        <FavoriteIcon favorite={favorite} />
        <UserText className="min-w-0 shrink-0 max-w-[70%] truncate text-start">{name}</UserText>
        {parent === '' ? null : (
          <UserText className="ms-auto min-w-0 truncate text-muted-foreground text-xs">
            {favoriteName({ kind: 'folder', path: parent })}
          </UserText>
        )}
      </Button>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t`Options for ${name}`}
            onMouseDown={(event) => event.stopPropagation()}
            className="me-1 shrink-0 text-muted-foreground opacity-0 focus-visible:opacity-100 group-hover/favorite:opacity-100 data-[state=open]:opacity-100 pointer-coarse:size-9 pointer-coarse:opacity-100"
          >
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuItem disabled={onMoveUp === undefined} onSelect={onMoveUp}>
            <ArrowUp aria-hidden="true" />
            <Trans>Move up</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={onMoveDown === undefined} onSelect={onMoveDown}>
            <ArrowDown aria-hidden="true" />
            <Trans>Move down</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={onSort === undefined} onSelect={onSort}>
            <ArrowDownAZ aria-hidden="true" />
            <Trans>Sort all A to Z</Trans>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void saveFavorites({ action: 'remove', favorite })}>
            <StarOff aria-hidden="true" />
            <Trans>Remove from favorites</Trans>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

function NoFavorites() {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center text-muted-foreground text-sm">
      <Star aria-hidden="true" className="size-5" />
      <p className="font-medium text-foreground">
        <Trans>No favorites yet</Trans>
      </p>
      <p className="text-pretty">
        <Trans>Open a page or folder and click its star to keep it here.</Trans>
      </p>
    </div>
  );
}

export function FavoritesList() {
  const { t } = useLingui();
  const { favorites, loaded } = useFavorites();
  const { pages, folderPaths, pageMeta, loading } = usePageList();
  const { activeDocName, activeTarget, openTarget } = useDocumentContext();
  const { notifySidebarFileSelected } = useSidebar();
  const { merged } = useConfigContext();
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 4 } }));

  if (!loaded || (loading && pages.size === 0)) return null;

  const exists = (favorite: Favorite) =>
    favorite.kind === 'page' ? pages.has(favorite.path) : folderPaths.has(favorite.path);
  const visible = favorites.filter(exists);
  if (visible.length === 0) return <NoFavorites />;

  const activeFolder =
    activeTarget?.kind === 'folder' || activeTarget?.kind === 'folder-index'
      ? activeTarget.folderPath
      : null;
  const isActive = ({ kind, path }: Favorite) =>
    kind === 'folder' ? path === activeFolder : activeFolder === null && path === activeDocName;

  const saveOrder = (order: readonly Favorite[]) =>
    void saveFavorites({ action: 'order', favorites: withVisibleOrder(favorites, exists, order) });
  const move = (from: number, to: number) => saveOrder(arrayMove(visible, from, to));

  function open({ kind, path }: Favorite) {
    const disposition = previewOpenDisposition(merged?.editor?.previewTabs ?? true);
    const options = { disposition, consumeActiveNewTab: true };
    if (kind === 'folder') {
      openTarget({ kind: 'folder', target: path, folderPath: path }, options);
      pushHashWithoutNavigation(hashFromFolderPath(path), disposition);
      notifySidebarFileSelected();
      return;
    }
    const large = largeFileNavigationTarget(path, pageMeta.get(path)?.size);
    openTarget(large ?? { kind: 'doc', target: path, docName: path }, options);
    pushHashWithoutNavigation(hashFromDocName(path), disposition);
    notifySidebarFileSelected(large === null ? path : null);
  }

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (over === null || active.id === over.id) return;
    const from = visible.findIndex((favorite) => favoriteKey(favorite) === active.id);
    const to = visible.findIndex((favorite) => favoriteKey(favorite) === over.id);
    if (from >= 0 && to >= 0) move(from, to);
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <SortableContext items={visible.map(favoriteKey)} strategy={verticalListSortingStrategy}>
        <ul aria-label={t`Favorites`} className="flex flex-col gap-1 px-2 py-1">
          {visible.map((favorite, index) => (
            <FavoriteRow
              key={favoriteKey(favorite)}
              favorite={favorite}
              active={isActive(favorite)}
              onOpen={() => open(favorite)}
              onMoveUp={index > 0 ? () => move(index, index - 1) : undefined}
              onMoveDown={index < visible.length - 1 ? () => move(index, index + 1) : undefined}
              onSort={visible.length > 1 ? () => saveOrder(sortedByName(visible)) : undefined}
            />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  );
}
