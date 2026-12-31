import { bindFrontmatterDoc } from '@gitquire/core/bridge';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import { useLingui } from '@lingui/react/macro';
import { type KeyboardEvent, useEffect, useState } from 'react';
import { Input } from '@/components/ui/input';
import { useNamingRule } from '@/lib/gitquire/naming';
import { renameForTypedTitle, type TitleLine, titleLineOf } from './title-line';
import { usePageRename } from './use-page-rename';

function useSource(provider: HocuspocusProvider): string {
  const [source, setSource] = useState(() => provider.document.getText('source').toString());
  useEffect(() => {
    const ytext = provider.document.getText('source');
    const read = () => setSource(ytext.toString());
    read();
    ytext.observe(read);
    return () => ytext.unobserve(read);
  }, [provider]);
  return source;
}

function TitleInput({
  line,
  onCommit,
}: {
  line: TitleLine;
  onCommit: (typed: string) => Promise<void>;
}) {
  const { t } = useLingui();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function commit(): Promise<void> {
    const typed = draft?.trim() ?? '';
    if (draft === null || saving) return;
    if (typed === '' || typed === line.title) {
      setDraft(null);
      return;
    }
    setSaving(true);
    await onCommit(typed).catch((err: unknown) => {
      console.warn('[page-title-line] title change failed:', err);
    });
    setSaving(false);
    setDraft(null);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      setDraft(null);
      event.currentTarget.blur();
    }
  }

  return (
    <Input
      type="text"
      className="h-auto truncate rounded-none border-0 p-0 font-semibold text-[1.5em] leading-snug tracking-tighter shadow-none focus-visible:border-0 focus-visible:shadow-[0_1px_0_0_var(--ring)] focus-visible:ring-0 md:text-[1.5em] dark:bg-transparent"
      data-testid="page-title-line"
      aria-label={t`Title`}
      value={draft ?? line.title}
      readOnly={line.edit.kind === 'none' || saving}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => void commit()}
      onKeyDown={onKeyDown}
    />
  );
}

export function PageTitleLine({ provider }: { provider: HocuspocusProvider }) {
  const docName = provider.configuration.name ?? '';
  const rule = useNamingRule();
  const source = useSource(provider);
  const { rename, offerUndo } = usePageRename();
  const line = titleLineOf(source, docName, rule);
  if (line === undefined) return null;
  const { edit } = line;

  async function commit(typed: string): Promise<void> {
    if (edit.kind === 'property') {
      const binding = bindFrontmatterDoc(provider);
      const result = binding.patch({ [edit.key]: typed });
      binding.dispose();
      if (!result.ok) console.warn('[page-title-line] title patch rejected:', result.error);
      return;
    }
    if (edit.kind !== 'name') return;
    const wanted = renameForTypedTitle(docName, edit, typed);
    if (wanted === undefined) return;
    const now = await rename(wanted);
    if (now === undefined) return;
    const back = { fromPath: now, toPath: wanted.fromPath };
    offerUndo(now, edit.hasHeading ? { ...back, keepTitle: true } : back);
  }

  return (
    <div className="editor-content-aligned pt-6">
      <TitleInput key={`${docName}\n${line.title}`} line={line} onCommit={commit} />
    </div>
  );
}
