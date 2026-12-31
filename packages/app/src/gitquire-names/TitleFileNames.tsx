import { renameForTitle } from '@gitquire/core/gitquire/page-title';
import { RenamePathSuccessSchema } from '@gitquire/core/schemas/api';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import { useLingui } from '@lingui/react/macro';
import { useEffect, useEffectEvent, useState } from 'react';
import { toast } from 'sonner';
import { usePageList } from '@/components/PageListContext';
import { getEditorForDoc } from '@/editor/active-editor';
import { useDocumentContext } from '@/editor/DocumentContext';
import { getMarkdownSourceViewForDoc } from '@/editor/full-page-cm-views';
import { hashFromDocName } from '@/lib/doc-hash';
import { emitDocumentsChanged } from '@/lib/documents-events';
import { toastFailedRequest } from '@/lib/gitquire/name-clash';
import { useNamingRule } from '@/lib/gitquire/naming';
import { parseServerResponse } from '@/lib/parse-server-response';
import { followSettledTitles } from './follow-settled-titles';
import { editedTitleNamesFile, SettledTitles } from './title-file-name';
import type { SettledTitle } from './title-settled';

const POLL_MS = 100;
const SYNC_WAIT_MS = 5_000;
const FOCUS_WAIT_MS = 5_000;

type RenameBody =
  | { fromPath: string; toPath: string; keepTitle: true }
  | { fromPath: string; toPath: string; title: string };

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function untilSynced(provider: HocuspocusProvider | null): Promise<void> {
  const deadline = Date.now() + SYNC_WAIT_MS;
  while (provider !== null && provider.unsyncedChanges > 0 && Date.now() < deadline) {
    await pause(POLL_MS);
  }
}

function focusedCursor(docName: string): 'visual' | { sourcePosition: number } | undefined {
  if (getEditorForDoc(docName)?.isFocused === true) return 'visual';
  const view = getMarkdownSourceViewForDoc(docName);
  return view?.hasFocus === true ? { sourcePosition: view.state.selection.main.head } : undefined;
}

async function restoreFocus(
  docName: string,
  cursor: 'visual' | { sourcePosition: number },
): Promise<void> {
  const deadline = Date.now() + FOCUS_WAIT_MS;
  while (Date.now() < deadline) {
    const { activeElement } = document;
    if (activeElement !== null && activeElement !== document.body) return;
    if (cursor === 'visual') {
      const editor = getEditorForDoc(docName);
      if (editor && !editor.isDestroyed && editor.isEditable && !editor.isEmpty) {
        editor.commands.focus(undefined, { scrollIntoView: false });
        return;
      }
    } else {
      const view = getMarkdownSourceViewForDoc(docName);
      if (view && view.state.doc.length > 0) {
        const head = Math.min(cursor.sourcePosition, view.state.doc.length);
        view.dispatch({ selection: { anchor: head } });
        view.focus();
        return;
      }
    }
    await pause(POLL_MS);
  }
}

export function TitleFileNames() {
  const { t } = useLingui();
  const { activeDocName, activeProvider, reconcileLocalRename } = useDocumentContext();
  const { addPage } = usePageList();
  const rule = useNamingRule();
  const [titles] = useState(() => new SettledTitles());

  const rename = useEffectEvent(async (body: RenameBody): Promise<string | undefined> => {
    try {
      const res = await fetch('/api/rename-path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'file', ...body }),
      });
      const parsed = await parseServerResponse(
        res,
        t`Could not rename the file to match the title`,
      );
      if (!parsed.ok) {
        toastFailedRequest(parsed);
        return undefined;
      }
      const { renamed } = RenamePathSuccessSchema.parse(parsed.body);
      const [moved] = renamed;
      if (moved === undefined) return undefined;
      const cursor = focusedCursor(moved.fromDocName);
      const wasActive = activeDocName === moved.fromDocName;
      titles.followRename(moved.fromDocName, moved.toDocName);
      await reconcileLocalRename({ renamed });
      addPage(moved.toDocName);
      if (wasActive) window.location.replace(hashFromDocName(moved.toDocName));
      emitDocumentsChanged(['files', 'backlinks', 'graph']);
      if (cursor !== undefined) void restoreFocus(moved.toDocName, cursor);
      return moved.toDocName;
    } catch (err) {
      console.warn('[title-file-names] rename failed:', err);
      toast.error(t`Could not rename the file to match the title`);
      return undefined;
    }
  });

  const follow = useEffectEvent(async (settled: SettledTitle): Promise<void> => {
    if (!editedTitleNamesFile(settled, rule)) return;
    const wanted = renameForTitle(settled.docName, settled.title, rule);
    if (wanted === undefined) return;
    await untilSynced(activeDocName === settled.docName ? activeProvider : null);
    const now = await rename({ ...wanted, keepTitle: true });
    if (now === undefined) return;
    const { previousTitle } = settled;
    const back = { fromPath: now, toPath: wanted.fromPath };
    toast.success(t`Renamed to “${now.slice(now.lastIndexOf('/') + 1)}”`, {
      action: {
        label: t`Undo`,
        onClick: () => {
          void rename(
            previousTitle === undefined
              ? { ...back, keepTitle: true }
              : { ...back, title: previousTitle },
          );
        },
      },
    });
  });

  useEffect(() => followSettledTitles(titles, (settled) => follow(settled)), [titles]);

  return null;
}
