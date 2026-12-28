import { useLingui } from '@lingui/react/macro';
import { useEffect } from 'react';
import { usePageList } from '@/components/PageListContext';
import { useDocumentContext } from '@/editor/DocumentContext';
import { useDraftState } from '@/lib/gitquire/drafts-store';
import { useGitQuireRepository } from '@/lib/gitquire/repository';
import { useUnreadMentions } from '@/lib/gitquire/unread-mentions-store';
import { wikiPrefix } from '@/lib/gitquire/wiki-prefix';
import { extractFolderBasename } from '@/lib/path-utils';
import { useWorkspace } from '@/lib/use-workspace';
import { openItemName, tabTitle } from './tab-title';

function useWikiName(): string | null {
  const repository = useGitQuireRepository();
  const workspace = useWorkspace();
  const name =
    repository?.name ||
    extractFolderBasename(wikiPrefix()) ||
    extractFolderBasename(workspace?.contentDir ?? '');
  return name || null;
}

export function BrowserTabTitle() {
  const { t } = useLingui();
  const { activeTarget } = useDocumentContext();
  const { pageTitles } = usePageList();
  const wiki = useWikiName();
  const unread = useUnreadMentions();
  const inDraft = Boolean(useDraftState().current?.viewing);

  const names = { item: openItemName(activeTarget, pageTitles), wiki };
  const shown = names.item ?? names.wiki;
  const marked = inDraft && shown !== null ? t`Draft: ${String(shown)}` : shown;
  const title = tabTitle(
    names.item === null ? { item: null, wiki: marked, unread } : { item: marked, wiki, unread },
  );

  useEffect(() => {
    document.title = title;
  }, [title]);

  return null;
}
