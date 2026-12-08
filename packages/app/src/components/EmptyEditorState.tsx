import { DocumentListSuccessSchema, type TemplatesListSuccess } from '@gitquire/core/schemas/api';
import { useLingui } from '@lingui/react/macro';
import { useEffect, useRef, useState } from 'react';
import { CopyablePromptList } from '@/components/empty-state/CopyablePromptList';
import { CreateView, FileCreationActions } from '@/components/empty-state/CreateView';
import { EmptyStateHeader } from '@/components/empty-state/EmptyStateHeader';
import { getEmptyStateCopy } from '@/components/empty-state/empty-state-copy';
import { filterVisibleEntries } from '@/components/file-tree-utils';
import { type AsyncState, useAllTemplates } from '@/hooks/use-folder-config';
import { useIsEmbedded } from '@/hooks/use-is-embedded';
import { subscribeToDocumentsChanged } from '@/lib/documents-events';
import { fetchDocumentListShared } from '@/lib/documents-fetch';
import { cn } from '@/lib/utils';

export function EmptyEditorState({
  agentsOpen = false,
  onRageStreak,
}: {
  agentsOpen?: boolean;
  onRageStreak?: () => void;
}) {
  const templatesState = useAllTemplates();
  const [documentCount, setDocumentCount] = useState<number | null>(null);
  const documentCountResolvedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;

    async function refresh() {
      try {
        const { ok, body } = await fetchDocumentListShared();
        if (cancelled) return;
        const success = ok ? DocumentListSuccessSchema.safeParse(body) : null;
        if (success?.success) {
          setDocumentCount(countEntries(success.data.documents));
          documentCountResolvedRef.current = true;
        } else if (!documentCountResolvedRef.current) {
          setDocumentCount(1);
          documentCountResolvedRef.current = true;
        }
      } catch {
        if (!cancelled && !documentCountResolvedRef.current) {
          setDocumentCount(1);
          documentCountResolvedRef.current = true;
        }
      }
    }

    void refresh();
    const unsubscribe = subscribeToDocumentsChanged((channels) => {
      if (channels.includes('files')) void refresh();
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const messageReady = documentCount !== null;
  const isOnboarding = documentCount === 0;

  if (agentsOpen) {
    return (
      <div
        data-testid="empty-editor-state"
        className="@container/emptystate flex min-h-0 flex-1 flex-col items-center overflow-y-auto subtle-scrollbar pb-8 pt-10"
      >
        <div
          className={cn(
            'flex w-full shrink-0 flex-col items-center px-4 @md/emptystate:px-10 @2xl/emptystate:px-16',
            'my-auto',
          )}
        >
          {messageReady ? (
            <PanelEmptyState
              templatesState={templatesState}
              isOnboarding={isOnboarding}
              onRageStreak={onRageStreak}
            />
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="empty-editor-state"
      className="@container/emptystate flex min-h-0 flex-1 flex-col items-center overflow-y-auto subtle-scrollbar"
    >
      <div className="flex w-full flex-1 flex-col items-center px-4 @md/emptystate:px-10 @2xl/emptystate:px-16">
        {messageReady ? (
          isOnboarding ? (
            <OnboardingView templatesState={templatesState} onRageStreak={onRageStreak} />
          ) : (
            <CreateView templatesState={templatesState} onRageStreak={onRageStreak} />
          )
        ) : null}
      </div>
    </div>
  );
}

export function countEntries(
  entries: ReadonlyArray<{ kind?: unknown; docName?: string; path?: string }>,
): number {
  return filterVisibleEntries(entries).filter(
    (entry) => entry.kind === 'document' || entry.kind === 'folder',
  ).length;
}

function PanelEmptyState({
  templatesState,
  isOnboarding,
  onRageStreak,
}: {
  templatesState: AsyncState<TemplatesListSuccess>;
  isOnboarding: boolean;
  onRageStreak?: () => void;
}) {
  const { t } = useLingui();
  const isEmbedded = useIsEmbedded();
  const { title, subtitle } = getEmptyStateCopy({ isOnboarding, isEmbedded });
  return (
    <div className="flex w-full max-w-5xl flex-col gap-8">
      <EmptyStateHeader
        title={t(title)}
        subtitle={t(subtitle)}
        celebrateSignal={0}
        onRageStreak={onRageStreak}
      />
      <FileCreationActions templatesState={templatesState} compact />
    </div>
  );
}

function OnboardingView({
  templatesState,
  onRageStreak,
}: {
  templatesState: AsyncState<TemplatesListSuccess>;
  onRageStreak?: () => void;
}) {
  const { t } = useLingui();
  const isEmbedded = useIsEmbedded();
  const { title, subtitle } = getEmptyStateCopy({ isOnboarding: true, isEmbedded });
  return (
    <div className="flex w-full flex-col gap-10 py-12 max-w-5xl my-auto">
      <EmptyStateHeader
        title={t(title)}
        subtitle={t(subtitle)}
        celebrateSignal={0}
        onRageStreak={onRageStreak}
      />
      {isEmbedded ? <CopyablePromptList scenario="new-project" /> : null}
      <FileCreationActions templatesState={templatesState} />
    </div>
  );
}
