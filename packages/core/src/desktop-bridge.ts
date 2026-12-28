export interface RecentProjectEntry {
  path: string;
  name: string;
  lastOpenedAt: string;
  missing?: boolean;
  gitRemoteUrl?: string;
  gitCommonDir?: string;
  mainRoot?: string;
  checkoutRoot?: string;
  projectSubPath?: string;
  isLinkedWorktree?: boolean;
  branch?: string | null;
}

export interface GqMenuActionOrigin {
  readonly launcherBorne: boolean;
}

export type GqMenuAction =
  | 'new-doc'
  | 'new-folder'
  | 'new-project'
  | 'rename'
  | 'delete'
  | 'close-active-tab-or-window'
  | 'toggle-sidebar'
  | 'toggle-source'
  | 'save-version'
  | 'version-history'
  | 'focus-search'
  | 'focus-command-palette'
  | 'navigate-back'
  | 'navigate-forward'
  | 'new-from-template'
  | 'duplicate'
  | 'move-to-trash'
  | 'reveal-in-finder'
  | 'send-to-ai'
  | 'copy-full-path'
  | 'copy-relative-path'
  | 'toggle-show-hidden-files'
  | 'toggle-show-asset-folders'
  | 'toggle-show-ok-folders'
  | 'toggle-show-only-markdown-files'
  | 'expand-all-tree'
  | 'collapse-all-tree'
  | 'toggle-doc-panel'
  | 'toggle-agent-panel'
  | 'new-worktree'
  | 'switch-worktree'
  | 'send-feedback';

export type GqLocalOpAuthSignoutResponse = { ok: true } | { ok: false; error?: string };

export type GqLocalOpAuthEvent =
  | {
      type: 'verification';
      user_code: string;
      verification_uri: string;
      expires_in: number;
    }
  | {
      type: 'complete';
      host: string;
      login: string;
      name?: string;
      email?: string;
      avatarUrl?: string;
    }
  | { type: 'error'; message: string };

export type GqLocalOpAuthStatusResponse =
  | {
      authenticated: true;
      host: string;
      login: string;
      tier?: 'A' | 'B' | 'C';
      name?: string;
      email?: string;
      ghAvailable?: boolean;
    }
  | { authenticated: false; host: string; error?: string; ghAvailable?: boolean };

export interface GqLocalOpRepoEntry {
  full_name: string;
  clone_url: string;
  private: boolean;
}

export type GqLocalOpAuthReposResponse =
  | { ok: true; host: string; repos: GqLocalOpRepoEntry[] }
  | { ok: false; error: string; authenticated?: false };

export interface GqEditorViewMenuStateSnapshot {
  readonly showHiddenFiles: boolean;
  readonly showAssetFolders: boolean;
  readonly showOkFolders: boolean;
  readonly showOnlyMarkdownFiles: boolean;
  readonly canExpandAll: boolean;
  readonly canCollapseAll: boolean;
  readonly sidebarVisible: boolean;
  readonly docPanelVisible?: boolean;
  readonly agentPanelVisible?: boolean;
  readonly editorVisible?: boolean;
  readonly canViewInSource?: boolean;
  readonly hasEditorSelection?: boolean;
}
