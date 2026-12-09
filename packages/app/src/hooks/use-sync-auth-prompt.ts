import { useLingui } from '@lingui/react/macro';
import { useEffect, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { hasNonGitHubRemote } from '@/components/SyncStatusBadge';
import type { GitSyncStatus } from '@/hooks/use-git-sync-status';
import { type AuthPromptStep, authPromptStore } from '@/lib/auth-prompt-store';
import { PERSONAL_GIT_CREDENTIALS_ENABLED } from '@/lib/gitquire/personal-git-credentials';

export function useSyncAuthPrompt(
  remote: GitSyncStatus['remote'] | undefined,
  onPrompt: (step: AuthPromptStep) => void,
): void {
  const { t } = useLingui();
  const pending = useSyncExternalStore(
    authPromptStore.subscribe,
    authPromptStore.getSnapshot,
    () => null,
  );
  const nonGitHub = hasNonGitHubRemote(remote ?? null);
  useEffect(() => {
    if (pending === null) return;
    authPromptStore.clear();
    if (!PERSONAL_GIT_CREDENTIALS_ENABLED) return;
    if (pending === 'identity' || !nonGitHub) {
      onPrompt(pending);
      return;
    }
    toast.info(
      t`Git couldn't authenticate with this host. Check the SSH key or saved credentials git uses for it.`,
    );
  }, [pending, nonGitHub, onPrompt, t]);
}
