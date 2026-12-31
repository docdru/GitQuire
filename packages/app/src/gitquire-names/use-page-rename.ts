import { RenamePathSuccessSchema } from '@gitquire/core/schemas/api';
import { useLingui } from '@lingui/react/macro';
import { toast } from 'sonner';
import { useOptionalPageList } from '@/components/PageListContext';
import { getEditorForDoc } from '@/editor/active-editor';
import { useDocumentContext } from '@/editor/DocumentContext';
import { getMarkdownSourceViewForDoc } from '@/editor/full-page-cm-views';
import { hashFromDocName } from '@/lib/doc-hash';
import { emitDocumentsChanged } from '@/lib/documents-events';
import { toastFailedRequest } from '@/lib/gitquire/name-clash';
import { parseServerResponse } from '@/lib/parse-server-response';

const POLL_MS = 100;
const FOCUS_WAIT_MS = 5_000;

export type RenameBody =
  | { fromPath: string; toPath: string }
  | { fromPath: string; toPath: string; keepTitle: true }
  | { fromPath: string; toPath: string; title: string };

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

export function usePageRename(onRenamed?: (fromDocName: string, toDocName: string) => void) {
  const { t } = useLingui();
  const { activeDocName, reconcileLocalRename } = useDocumentContext();
  const pageList = useOptionalPageList();

  async function rename(body: RenameBody): Promise<string | undefined> {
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
      onRenamed?.(moved.fromDocName, moved.toDocName);
      await reconcileLocalRename({ renamed });
      pageList?.addPage(moved.toDocName);
      if (wasActive) window.location.replace(hashFromDocName(moved.toDocName));
      emitDocumentsChanged(['files', 'backlinks', 'graph']);
      if (cursor !== undefined) void restoreFocus(moved.toDocName, cursor);
      return moved.toDocName;
    } catch (err) {
      console.warn('[title-file-names] rename failed:', err);
      toast.error(t`Could not rename the file to match the title`);
      return undefined;
    }
  }

  function offerUndo(now: string, back: RenameBody): void {
    toast.success(t`Renamed to “${now.slice(now.lastIndexOf('/') + 1)}”`, {
      action: { label: t`Undo`, onClick: () => void rename(back) },
    });
  }

  return { rename, offerUndo };
}
