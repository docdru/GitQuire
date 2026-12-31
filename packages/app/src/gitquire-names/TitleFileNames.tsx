import { renameForTitle } from '@gitquire/core/gitquire/page-title';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import { useEffect, useEffectEvent, useState } from 'react';
import { useDocumentContext } from '@/editor/DocumentContext';
import { useNamingRule } from '@/lib/gitquire/naming';
import { followSettledTitles } from './follow-settled-titles';
import { editedTitleNamesFile, SettledTitles } from './title-file-name';
import type { SettledTitle } from './title-settled';
import { usePageRename } from './use-page-rename';

const POLL_MS = 100;
const SYNC_WAIT_MS = 5_000;

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function untilSynced(provider: HocuspocusProvider | null): Promise<void> {
  const deadline = Date.now() + SYNC_WAIT_MS;
  while (provider !== null && provider.unsyncedChanges > 0 && Date.now() < deadline) {
    await pause(POLL_MS);
  }
}

export function TitleFileNames() {
  const { activeDocName, activeProvider } = useDocumentContext();
  const rule = useNamingRule();
  const [titles] = useState(() => new SettledTitles());
  const { rename, offerUndo } = usePageRename((from, to) => titles.followRename(from, to));

  const follow = useEffectEvent(async (settled: SettledTitle): Promise<void> => {
    if (!editedTitleNamesFile(settled, rule)) return;
    const wanted = renameForTitle(settled.docName, settled.title, rule);
    if (wanted === undefined) return;
    await untilSynced(activeDocName === settled.docName ? activeProvider : null);
    const now = await rename({ ...wanted, keepTitle: true });
    if (now === undefined) return;
    const { previousTitle } = settled;
    const back = { fromPath: now, toPath: wanted.fromPath };
    offerUndo(
      now,
      previousTitle === undefined
        ? { ...back, keepTitle: true }
        : { ...back, title: previousTitle },
    );
  });

  useEffect(() => followSettledTitles(titles, (settled) => follow(settled)), [titles]);

  return null;
}
