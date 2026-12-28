import { getEditorForDoc } from '@/editor/active-editor';
import { titleEditsKey } from './title-edits';
import type { SettledTitles } from './title-file-name';
import { onTitleSettled, type SettledTitle } from './title-settled';

const TYPING_PAUSE_MS = 1_000;
const POLL_MS = 100;

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isEditingTitle(docName: string): boolean {
  const editor = getEditorForDoc(docName);
  if (!editor || editor.isDestroyed) return false;
  return editor.view.composing || Boolean(titleEditsKey.getState(editor.state));
}

export function followSettledTitles(
  titles: SettledTitles,
  follow: (settled: SettledTitle) => Promise<void>,
): () => void {
  let stopped = false;
  let running = false;
  let lastTyped = 0;

  const work = async (): Promise<void> => {
    while (!stopped) {
      const quietFor = Date.now() - lastTyped;
      if (quietFor < TYPING_PAUSE_MS) {
        await pause(TYPING_PAUSE_MS - quietFor);
        continue;
      }
      const settled = titles.take();
      if (settled === undefined) return;
      if (isEditingTitle(settled.docName)) {
        titles.add(settled);
        await pause(POLL_MS);
        continue;
      }
      await follow(settled);
    }
  };

  const start = () => {
    if (running) return;
    running = true;
    void work().finally(() => {
      running = false;
    });
  };
  const noteTyping = () => {
    lastTyped = Date.now();
  };
  const stopListening = onTitleSettled((settled) => {
    titles.add(settled);
    start();
  });
  window.addEventListener('keydown', noteTyping, true);
  return () => {
    stopped = true;
    stopListening();
    window.removeEventListener('keydown', noteTyping, true);
  };
}
