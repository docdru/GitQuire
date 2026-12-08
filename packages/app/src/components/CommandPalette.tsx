// oxlint-disable gq/no-raw-html-interactive-element -- pre-rule backlog — file uses raw <button>/<input>/<textarea> awaiting shadcn migration; tracked at https://github.com/inkeep/open-knowledge/blob/main/lint-plugins/gq-rules/README.md#no-raw-html-interactive-element

// oxlint-disable gq/no-physical-direction-utility -- pre-rule backlog — physical margin/padding/inset utilities predate the rule; drain by swapping ml/mr → ms/me, pl/pr → ps/pe, left/right → start/end, then deleting this line. See https://github.com/inkeep/open-knowledge/blob/main/lint-plugins/gq-rules/README.md#no-physical-direction-utility

import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { Check, FileText, Hash } from 'lucide-react';
import {
  type Dispatch,
  Fragment,
  type SetStateAction,
  useDeferredValue,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  PALETTE_COMMANDS,
  type PaletteCommandContext,
  type PaletteCommandGroup,
  projectContextualTargetKind,
} from '@/components/command-palette-commands';
import {
  filterOmnibarRecents,
  loadOmnibarRecents,
  makeOmnibarRecentKey,
  type OmnibarRecentEntry,
  rememberOmnibarRecent,
  saveOmnibarRecents,
} from '@/components/command-palette-recents';
import {
  buildWorkspaceEntries,
  COMMAND_PALETTE_SEARCH_TIMEOUT_MS,
  classifyOmnibarSearchHint,
  fetchWorkspaceSearchEntries,
  rankRows,
  searchWorkspaceEntries,
  splitTextByQueryMatches,
  type WorkspaceEntry,
  type WorkspaceSearchEntry,
} from '@/components/command-palette-search';
import {
  fetchDocsForTag,
  fetchTagsList,
  filterTagList,
  parseTagPaletteQuery,
  TAG_QUERY_PREFIX,
  type TagDocEntry,
} from '@/components/command-palette-tag-search';
import { FeedbackFormDialog } from '@/components/FeedbackFormDialog';
import { FileEntryIcon } from '@/components/file-entry-icon';
import { defaultInitialDir } from '@/components/file-tree-utils';
import { NewItemDialog } from '@/components/NewItemDialog';
import { usePageList } from '@/components/PageListContext';
import { SeedDialog } from '@/components/SeedDialog';
import { UserText } from '@/components/UserText';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
  useSelectFirstItemOn,
} from '@/components/ui/command';
import { Kbd } from '@/components/ui/kbd';
import { Spinner } from '@/components/ui/spinner';
import { useDocumentContext, useOpenBlobRunner } from '@/editor/DocumentContext';
import type { TagSummaryEntry } from '@/editor/extensions/tag-suggestion';
import { rememberPdfPage } from '@/gitquire-pdf/pdf-page-intent';
import type { GqMenuAction } from '@/lib/desktop-bridge-types';
import { hashFromDocName } from '@/lib/doc-hash';
import { runWithToast as runWithToastBase } from '@/lib/error-state';
import { openExternalUrl as openExternalUrlViaHost } from '@/lib/external-link';
import {
  formatShortcut,
  formatShortcutLabel,
  matchesKeyboardShortcut,
} from '@/lib/keyboard-shortcuts';
import { emitLocalMenuAction } from '@/lib/local-menu-action-bus';
import { isOverlayLayerOpen } from '@/lib/overlay-layers';
import { revealEditor } from '@/lib/reveal-editor';
import { physicalSide, useChatHistorySide } from '@/lib/sidebar-side-store';
import { useDocumentDirection } from '@/lib/use-document-direction';
import { cn } from '@/lib/utils.ts';
import { useViewMenuState } from '@/lib/view-menu-state-store';

const COMMAND_PALETTE_SEARCH_WARMING_POLL_MS = 600;
const COMMAND_PALETTE_SEARCH_MAX_WARMING_POLLS = 20;

export const runWithToast = (
  fn: () => Promise<void>,
  fallback: string,
  toastApi?: { error(msg: string): void },
): Promise<void> => runWithToastBase(fn, fallback, toastApi, 'CommandPalette');

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: Dispatch<SetStateAction<boolean>>;
}

function navigateToDocHash(docName: string): void {
  revealEditor();
  window.location.assign(hashFromDocName(docName));
}

function resolveCreateInitialDir(
  activeTarget: ReturnType<typeof useDocumentContext>['activeTarget'],
  activeDocName: string | null,
): string {
  if (activeTarget?.kind === 'folder' || activeTarget?.kind === 'folder-index') {
    return activeTarget.folderPath;
  }
  return defaultInitialDir(activeDocName);
}

export function NavigationItem({
  entry,
  query = '',
  onSelect,
  disabled = false,
}: {
  entry: WorkspaceEntry | WorkspaceSearchEntry | OmnibarRecentEntry;
  query?: string;
  onSelect: () => void;
  disabled?: boolean;
}) {
  const title =
    'title' in entry && entry.title ? entry.title : (entry.path.split('/').pop() ?? entry.path);
  const snippet = 'snippet' in entry ? entry.snippet : undefined;
  const page = 'page' in entry ? entry.page : undefined;
  const docExt = 'docExt' in entry ? entry.docExt : undefined;
  const bodyIndexed = 'bodyIndexed' in entry ? entry.bodyIndexed : undefined;

  return (
    <CommandItem
      value={`${entry.kind} ${entry.path}`}
      onSelect={onSelect}
      disabled={disabled}
      data-testid={`command-palette-nav-${entry.kind}-${entry.path}`}
      className="items-start"
    >
      <FileEntryIcon
        bodyIndexed={bodyIndexed}
        className="mt-0.5 size-4"
        docExt={docExt}
        kind={entry.kind}
        path={entry.path}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <UserText className="truncate font-medium">
          <HighlightedText query={query} text={title} />
        </UserText>
        <UserText className="truncate text-muted-foreground text-xs">
          <HighlightedText query={query} text={entry.path} />
        </UserText>
        {snippet ? (
          <UserText className="max-h-10 overflow-hidden text-muted-foreground text-xs leading-relaxed">
            {page !== undefined ? (
              <span className="font-medium" data-testid="command-palette-pdf-page">
                <Trans>Page {page}</Trans>
                {' · '}
              </span>
            ) : null}
            <HighlightedText query={query} text={snippet} />
          </UserText>
        ) : null}
      </div>
    </CommandItem>
  );
}

function SearchHint({
  mode,
  inExclusiveMode,
  paletteModeKind,
}: {
  mode: ReturnType<typeof classifyOmnibarSearchHint>;
  inExclusiveMode: boolean;
  paletteModeKind: 'normal' | 'tag-list' | 'tag-docs';
}) {
  if (inExclusiveMode) return null;
  if (paletteModeKind !== 'normal') return null;
  if (mode === 'idle' || mode === 'content') return null;
  return (
    <div
      aria-live="polite"
      data-testid={`command-palette-search-hint-${mode}`}
      className="border-t px-3 py-2 text-muted-foreground text-xs"
    >
      {mode === 'name-only' ? (
        <Trans>
          Search matches file names, paths, and folders. Open a file to search its body{' '}
          <Kbd aria-label={formatShortcutLabel('find')}>{formatShortcut('find')}</Kbd>.
        </Trans>
      ) : mode === 'truncated' ? (
        <Trans>
          Results capped — this workspace has more files than search can index. A missing file may
          be a cap artifact, not a typo.
        </Trans>
      ) : (
        <Trans>No matches. Some files are excluded from search (hidden or ignored files).</Trans>
      )}
    </div>
  );
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const segments = splitTextByQueryMatches(text, query);
  return (
    <>
      {segments.map((segment) => {
        const key = `${segment.start}:${segment.match ? 'match' : 'plain'}`;
        return segment.match ? (
          <mark key={key} className="rounded-sm bg-primary/10 px-0.5 font-semibold text-primary">
            {segment.text}
          </mark>
        ) : (
          <span key={key}>{segment.text}</span>
        );
      })}
    </>
  );
}

export function computeVisibleSearchResults({
  searchResults,
  fallbackSearchResults,
  searchStatus,
}: {
  searchResults: readonly WorkspaceSearchEntry[];
  fallbackSearchResults: readonly WorkspaceEntry[];
  searchStatus: 'idle' | 'loading' | 'success' | 'error';
}): readonly (WorkspaceEntry | WorkspaceSearchEntry)[] {
  if (searchResults.length > 0) return searchResults;
  if (searchStatus === 'success') return [];
  return fallbackSearchResults;
}

export function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  const { t } = useLingui();
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const trimmedDeferredQuery = deferredQuery.trim();
  const [searchResults, setSearchResults] = useState<WorkspaceSearchEntry[]>([]);
  const [searchStatus, setSearchStatus] = useState<'idle' | 'loading' | 'success' | 'error'>(
    'idle',
  );
  const [searchTruncated, setSearchTruncated] = useState(false);
  const [searchIndexWarming, setSearchIndexWarming] = useState(false);
  const [recentNavigation, setRecentNavigation] = useState<OmnibarRecentEntry[]>([]);
  const [createDialogKind, setCreateDialogKind] = useState<'file' | 'folder' | null>(null);
  const [seedDialogOpen, setSeedDialogOpen] = useState(false);

  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const openBlobRunner = useOpenBlobRunner();
  const [tagsList, setTagsList] = useState<TagSummaryEntry[]>([]);
  const [tagsListStatus, setTagsListStatus] = useState<'idle' | 'loading' | 'success' | 'error'>(
    'idle',
  );
  const [tagDocs, setTagDocs] = useState<TagDocEntry[]>([]);
  const [tagDocsStatus, setTagDocsStatus] = useState<'idle' | 'loading' | 'success' | 'error'>(
    'idle',
  );
  const tagsListFetchedRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  useSelectFirstItemOn(listRef, deferredQuery);
  const inputRef = useRef<HTMLInputElement>(null);
  const { activeDocName, activeTarget } = useDocumentContext();
  const {
    pages,
    pageTitles,
    pageMeta,
    folderPaths,
    filePaths,
    loading: pagesLoading,
  } = usePageList();
  const workspaceEntries = buildWorkspaceEntries(
    pages,
    folderPaths,
    pageTitles,
    pageMeta,
    filePaths,
  );
  const validRecentKeys = new Set(
    workspaceEntries.map((entry) => makeOmnibarRecentKey(entry.kind, entry.path)),
  );
  const visibleRecents = filterOmnibarRecents(recentNavigation, validRecentKeys);
  const initialCreateDir = resolveCreateInitialDir(activeTarget, activeDocName);
  const fallbackSearchResults =
    trimmedDeferredQuery === ''
      ? []
      : searchWorkspaceEntries(workspaceEntries, trimmedDeferredQuery, 8);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const isTrigger = matchesKeyboardShortcut(e, 'command-palette');
      if (!isTrigger) return;
      e.preventDefault();
      if (!open && isOverlayLayerOpen()) return;
      onOpenChange(!open);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onOpenChange, open]);

  useEffect(() => {
    if (open) {
      setRecentNavigation(loadOmnibarRecents());
      return;
    }
    setQuery('');
    setTagsList([]);
    setTagsListStatus('idle');
    tagsListFetchedRef.current = false;
    setTagDocs([]);
    setTagDocsStatus('idle');
  }, [open]);

  useEffect(() => {
    void query;
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [query]);

  const knownTagNames = new Set(tagsList.map((tag) => tag.name));
  const paletteMode = parseTagPaletteQuery(deferredQuery, knownTagNames);
  const isTagMode = paletteMode.kind !== 'normal';
  const inExclusiveMode = isTagMode;
  const tagListQuery = paletteMode.kind === 'tag-list' ? paletteMode.query : '';
  const tagDocsName = paletteMode.kind === 'tag-docs' ? paletteMode.tagName : '';
  useEffect(() => {
    if (!open || !isTagMode) return;
    if (tagsListFetchedRef.current) return;
    tagsListFetchedRef.current = true;
    setTagsListStatus('loading');
    let cancelled = false;
    void fetchTagsList()
      .then((tags) => {
        if (cancelled) return;
        setTagsList(tags);
        setTagsListStatus('success');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error('[command-palette-tag] fetch tags failed', err);
        setTagsList([]);
        setTagsListStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [open, isTagMode]);

  const tagDocsTarget = paletteMode.kind === 'tag-docs' ? paletteMode.tagName : null;
  useEffect(() => {
    if (!open || tagDocsTarget === null) {
      setTagDocs([]);
      setTagDocsStatus('idle');
      return;
    }
    setTagDocsStatus('loading');
    setTagDocs([]);
    let cancelled = false;
    void fetchDocsForTag(tagDocsTarget)
      .then((docs) => {
        if (cancelled) return;
        setTagDocs(docs);
        setTagDocsStatus('success');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error('[command-palette-tag] fetch tag docs failed', err);
        setTagDocs([]);
        setTagDocsStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [open, tagDocsTarget]);

  useEffect(() => {
    if (!open || !trimmedDeferredQuery || inExclusiveMode || pagesLoading) {
      setSearchResults([]);
      setSearchStatus('idle');
      setSearchTruncated(false);
      setSearchIndexWarming(false);
      return;
    }

    let cancelled = false;
    let everWarming = false;
    let warmingPolls = 0;
    let activeController: AbortController | null = null;
    let timeoutTimer: number | undefined;
    let retryTimer: number | undefined;
    setSearchStatus('loading');

    const scheduleWarmingRetry = (): boolean => {
      if (cancelled || warmingPolls >= COMMAND_PALETTE_SEARCH_MAX_WARMING_POLLS) return false;
      warmingPolls += 1;
      retryTimer = window.setTimeout(run, COMMAND_PALETTE_SEARCH_WARMING_POLL_MS);
      return true;
    };

    const settleErrorOrRetry = () => {
      if (cancelled) return;
      if (everWarming && scheduleWarmingRetry()) return;
      setSearchResults([]);
      setSearchStatus('error');
      setSearchTruncated(false);
      setSearchIndexWarming(false);
    };

    function run() {
      const controller = new AbortController();
      activeController = controller;
      timeoutTimer = window.setTimeout(() => {
        controller.abort();
        settleErrorOrRetry();
      }, COMMAND_PALETTE_SEARCH_TIMEOUT_MS);

      void fetchWorkspaceSearchEntries(trimmedDeferredQuery, { signal: controller.signal })
        .then(({ entries, truncated, ready }) => {
          window.clearTimeout(timeoutTimer);
          if (cancelled) return;
          if (!ready) {
            if (!everWarming) {
              everWarming = true;
              setSearchResults([]);
              setSearchTruncated(false);
              setSearchIndexWarming(true);
              setSearchStatus('success');
            }
            if (!scheduleWarmingRetry()) setSearchIndexWarming(false);
            return;
          }
          setSearchResults(entries);
          setSearchTruncated(truncated);
          setSearchIndexWarming(false);
          setSearchStatus('success');
        })
        .catch((error: unknown) => {
          window.clearTimeout(timeoutTimer);
          if (cancelled) return;
          if (error instanceof Error && error.name === 'AbortError') return;
          settleErrorOrRetry();
        });
    }
    run();

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutTimer);
      window.clearTimeout(retryTimer);
      activeController?.abort();
    };
  }, [open, trimmedDeferredQuery, inExclusiveMode, pagesLoading]);

  const runAction = (fn: () => Promise<void> | void, fallback = t`Command failed.`) => {
    onOpenChange(false);
    void runWithToast(async () => {
      await fn();
    }, fallback);
  };

  function rememberNavigation(entry: WorkspaceEntry | OmnibarRecentEntry) {
    const nextEntry = {
      kind: entry.kind,
      path: entry.path,
      lastOpenedAt: new Date().toISOString(),
    } satisfies OmnibarRecentEntry;
    const nextRecents = rememberOmnibarRecent(loadOmnibarRecents(), nextEntry);
    saveOmnibarRecents(nextRecents);
    setRecentNavigation(nextRecents);
  }

  function navigateToEntry(entry: WorkspaceEntry | OmnibarRecentEntry) {
    if ('page' in entry && typeof entry.page === 'number') rememberPdfPage(entry.path, entry.page);
    onOpenChange(false);
    rememberNavigation(entry);
    navigateToDocHash(entry.path);
  }

  const showRecentNavigation =
    !inExclusiveMode && trimmedDeferredQuery === '' && visibleRecents.length > 0;
  const visibleSearchResults = computeVisibleSearchResults({
    searchResults,
    fallbackSearchResults,
    searchStatus,
  });
  const showNavigation = !inExclusiveMode && visibleSearchResults.length > 0;
  const showSearchPreparing =
    !inExclusiveMode &&
    trimmedDeferredQuery !== '' &&
    (pagesLoading || searchIndexWarming) &&
    !showNavigation;
  const showSearchLoading =
    !inExclusiveMode &&
    trimmedDeferredQuery !== '' &&
    searchStatus === 'loading' &&
    !showNavigation &&
    !showSearchPreparing;
  const tagListItems =
    paletteMode.kind === 'tag-list' ? filterTagList(tagsList, paletteMode.query) : [];
  const showTagListEmpty =
    paletteMode.kind === 'tag-list' && tagsListStatus !== 'loading' && tagListItems.length === 0;
  const showTagDocsEmpty =
    paletteMode.kind === 'tag-docs' && tagDocsStatus === 'success' && tagDocs.length === 0;

  const viewMenuState = useViewMenuState();
  const chatHistorySide = physicalSide(useChatHistorySide(), useDocumentDirection());
  const runMenuAction = (action: GqMenuAction) => {
    onOpenChange(false);
    emitLocalMenuAction(action, { launcherBorne: true });
  };
  const openExternalUrl = (url: string) => {
    onOpenChange(false);
    openExternalUrlViaHost(url);
  };
  const paletteCtx: PaletteCommandContext = {
    activeDocName,
    contextualTargetKind: projectContextualTargetKind(activeTarget),
    viewMenuState,
    chatHistorySide,
    emitMenuAction: runMenuAction,
    runAction,
    openExternalUrl,
    closePalette: () => onOpenChange(false),
    openNewItemDialog: (kind) => setCreateDialogKind(kind),
    openSeedDialog: () => setSeedDialogOpen(true),
    openFeedbackDialog: () => setFeedbackOpen(true),
    openBlobRun: () => openBlobRunner?.(),
  };
  const visibleFixedCommands = inExclusiveMode
    ? []
    : rankRows(
        PALETTE_COMMANDS.flatMap((cmd) => {
          if (!cmd.available(paletteCtx)) return [];
          if (cmd.visibility === 'search-only' && trimmedDeferredQuery === '') return [];
          return [{ cmd, label: cmd.label(paletteCtx) }];
        }),
        deferredQuery,
        ({ cmd, label }) => ({ label, keywords: cmd.keywords }),
      ).map(({ row, rank }) => ({ ...row, rank }));
  const hasVisibleFixedCommand = visibleFixedCommands.length > 0;
  const commandGroupHeading = (group: PaletteCommandGroup): string => {
    switch (group) {
      case 'commands':
        return t`Commands`;
      case 'project':
        return t`Project`;
      case 'file':
        return t`File`;
      case 'view':
        return t`View`;
      case 'app':
        return t`Application`;
    }
  };
  const renderCommandGroup = (group: PaletteCommandGroup) => {
    const rows = visibleFixedCommands.filter((row) => row.cmd.group === group);
    if (rows.length === 0) return null;
    return (
      <CommandGroup key={group} heading={commandGroupHeading(group)}>
        {rows.map(({ cmd, label }) => {
          const shortcut = cmd.shortcutId !== undefined ? formatShortcut(cmd.shortcutId) : null;
          return (
            <CommandItem
              key={cmd.id}
              value={`${label} ${cmd.keywords.join(' ')}`}
              onSelect={() => cmd.dispatch(paletteCtx)}
              data-testid={`command-palette-${cmd.id}`}
            >
              <cmd.icon />
              <span>{label}</span>
              {cmd.checked?.(paletteCtx) ? (
                <Check className="ml-auto text-muted-foreground" aria-hidden="true" />
              ) : null}
              {shortcut ? <CommandShortcut>{shortcut}</CommandShortcut> : null}
            </CommandItem>
          );
        })}
      </CommandGroup>
    );
  };

  const hasAnyResults =
    inExclusiveMode ||
    showRecentNavigation ||
    showNavigation ||
    showSearchLoading ||
    showSearchPreparing ||
    hasVisibleFixedCommand;

  function navigateToTagDocs(tagName: string) {
    setQuery(`${TAG_QUERY_PREFIX}${tagName}`);
  }

  const firstRank = (rows: readonly { rank: number }[]) =>
    rows[0]?.rank ?? Number.POSITIVE_INFINITY;
  const commandGroupBlock = (group: PaletteCommandGroup) => ({
    key: group,
    rank: firstRank(visibleFixedCommands.filter((row) => row.cmd.group === group)),
    node: renderCommandGroup(group),
  });
  const rankedCommandBlocks = [
    commandGroupBlock('commands'),
    commandGroupBlock('project'),
    commandGroupBlock('file'),
    commandGroupBlock('view'),
    commandGroupBlock('app'),
  ].sort((a, b) => a.rank - b.rank);

  return (
    <>
      <CommandDialog
        open={open}
        onOpenChange={onOpenChange}
        title={t`Workspace Command Palette`}
        description={t`Search files, folders, and commands for the current workspace.`}
        className="sm:max-w-2xl"
        commandProps={{
          shouldFilter: false,
          vimBindings: false,
          className:
            '[&_[cmdk-input-wrapper]_svg]:h-4 [&_[cmdk-input-wrapper]_svg]:w-4 [&_[cmdk-item]_svg]:h-4 [&_[cmdk-item]_svg]:w-4',
        }}
      >
        <CommandInput
          ref={inputRef}
          value={query}
          onValueChange={setQuery}
          placeholder={t`Search files, folders, or commands`}
        />
        <div className="flex flex-wrap gap-1.5 border-b px-3 py-2">
          <button
            type="button"
            onClick={() => {
              setQuery(isTagMode ? '' : TAG_QUERY_PREFIX);
              inputRef.current?.focus();
            }}
            data-testid="command-palette-filter-tag"
            data-active={isTagMode}
            aria-pressed={isTagMode}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
              isTagMode
                ? 'border-primary/30 bg-primary/10 text-primary'
                : 'border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground',
            )}
          >
            <Hash className="size-3.5" />
            <span>
              <Trans>By tag</Trans>
            </span>
          </button>
        </div>
        <CommandList ref={listRef} className="subtle-scrollbar">
          {showSearchPreparing ? (
            <div
              className="flex items-center justify-center gap-2 py-6 text-muted-foreground text-sm"
              role="status"
              aria-live="polite"
              data-testid="command-palette-search-preparing"
            >
              <Spinner aria-hidden="true" className="size-4" />
              <Trans>Preparing search</Trans>
            </div>
          ) : null}
          {showSearchLoading && !showNavigation ? (
            <CommandEmpty>
              <Trans>Searching</Trans>
            </CommandEmpty>
          ) : null}
          {!hasAnyResults ? (
            <CommandEmpty>
              {searchStatus === 'error' ? (
                <Trans>Search failed.</Trans>
              ) : (
                <Trans>No matching commands.</Trans>
              )}
            </CommandEmpty>
          ) : null}

          {paletteMode.kind === 'tag-list' ? (
            <CommandGroup
              heading={paletteMode.query ? t`Tags matching "${tagListQuery}"` : t`All tags`}
            >
              {tagsListStatus === 'loading' ? (
                <CommandEmpty>
                  <Trans>Loading tags</Trans>
                </CommandEmpty>
              ) : null}
              {tagsListStatus === 'error' ? (
                <CommandEmpty>
                  <Trans>
                    Failed to load tags. Press <Kbd aria-label={t`Escape`}>Esc</Kbd> and re-open to
                    retry.
                  </Trans>
                </CommandEmpty>
              ) : null}
              {showTagListEmpty ? (
                <CommandEmpty>
                  {paletteMode.query
                    ? t`No tags match "${tagListQuery}".`
                    : t`No tags yet — author \`#tagname\` in any doc to populate the index.`}
                </CommandEmpty>
              ) : null}
              {tagListItems.map((tag) => (
                <CommandItem
                  key={`tag:${tag.name}`}
                  value={`tag ${tag.name}`}
                  onSelect={() => navigateToTagDocs(tag.name)}
                  data-testid={`command-palette-tag-${tag.name}`}
                >
                  <Hash />
                  <UserText className="min-w-0 flex-1 truncate font-medium">{tag.name}</UserText>
                  <span className="ml-auto shrink-0 text-[11px] text-muted-foreground tabular-nums">
                    <Plural value={tag.count} one="# doc" other="# docs" />
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}

          {paletteMode.kind === 'tag-docs' ? (
            <CommandGroup heading={t`Docs tagged #${tagDocsName}`}>
              {tagDocsStatus === 'loading' ? (
                <CommandEmpty>
                  <Trans>Loading docs</Trans>
                </CommandEmpty>
              ) : null}
              {tagDocsStatus === 'error' ? (
                <CommandEmpty>
                  <Trans>
                    Failed to load docs. Press <Kbd aria-label={t`Escape`}>Esc</Kbd> and re-open to
                    retry.
                  </Trans>
                </CommandEmpty>
              ) : null}
              {showTagDocsEmpty ? (
                <CommandEmpty>{t`No docs registered under #${tagDocsName}.`}</CommandEmpty>
              ) : null}
              {tagDocs.map((doc) => {
                const title = doc.title || doc.docName.split('/').pop() || doc.docName;
                const viaTags = doc.matchingTags
                  .filter((tag) => tag !== paletteMode.tagName)
                  .map((tag) => `#${tag}`)
                  .join(', ');
                return (
                  <CommandItem
                    key={`tag-doc:${doc.docName}`}
                    value={`tag-doc ${doc.docName}`}
                    onSelect={() => {
                      onOpenChange(false);
                      navigateToDocHash(doc.docName);
                    }}
                    data-testid={`command-palette-tag-doc-${doc.docName}`}
                    className="items-start"
                  >
                    <FileText className="mt-0.5" />
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <UserText className="truncate font-medium">{title}</UserText>
                      <UserText className="truncate text-muted-foreground text-xs">
                        {doc.docName}
                      </UserText>
                      {doc.matchingTags.length > 0 &&
                      doc.matchingTags.some((tag) => tag !== paletteMode.tagName) ? (
                        <span className="truncate text-muted-foreground text-[11px]">
                          <Trans>via {viaTags}</Trans>
                        </span>
                      ) : null}
                    </div>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          ) : null}

          {showRecentNavigation ? (
            <CommandGroup heading={t`Recently opened`}>
              {visibleRecents.map((entry) => (
                <NavigationItem
                  key={makeOmnibarRecentKey(entry.kind, entry.path)}
                  entry={entry}
                  onSelect={() => navigateToEntry(entry)}
                />
              ))}
            </CommandGroup>
          ) : null}

          {rankedCommandBlocks.map((block) => (
            <Fragment key={block.key}>{block.node}</Fragment>
          ))}

          {showNavigation ? (
            <CommandGroup heading={t`Search`}>
              {visibleSearchResults.map((entry) => (
                <NavigationItem
                  key={makeOmnibarRecentKey(entry.kind, entry.path)}
                  entry={entry}
                  query={trimmedDeferredQuery}
                  onSelect={() => navigateToEntry(entry)}
                />
              ))}
            </CommandGroup>
          ) : null}
        </CommandList>

        <SearchHint
          mode={classifyOmnibarSearchHint(trimmedDeferredQuery, visibleSearchResults, {
            truncated: searchTruncated,
            pending: showSearchPreparing || showSearchLoading,
          })}
          inExclusiveMode={inExclusiveMode}
          paletteModeKind={paletteMode.kind}
        />
      </CommandDialog>

      <NewItemDialog
        open={createDialogKind === 'file'}
        onOpenChange={(next) => {
          if (!next) setCreateDialogKind(null);
        }}
        kind="file"
        initialDir={initialCreateDir}
      />
      <NewItemDialog
        open={createDialogKind === 'folder'}
        onOpenChange={(next) => {
          if (!next) setCreateDialogKind(null);
        }}
        kind="folder"
        initialDir={initialCreateDir}
      />
      <SeedDialog
        open={seedDialogOpen}
        onOpenChange={setSeedDialogOpen}
        onSeedApplied={revealEditor}
      />
      <FeedbackFormDialog
        open={feedbackOpen}
        onOpenChange={setFeedbackOpen}
        source="command_palette"
      />
    </>
  );
}
