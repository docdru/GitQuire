export {
  detectGh,
  detectGhAccounts,
  type GhAccount,
  type GhDetectResult,
} from './auth/gh-detect.ts';
export {
  createTokenStore,
  makeLazyProbeTokenStore,
  type TokenStore,
} from './auth/token-store.ts';
export { runStop } from './commands/stop.ts';
export { type LoadConfigResult, loadConfig } from './config/loader.ts';
export { type PreviewResult, previewContent } from './content/preview.ts';
export {
  type ExpectedShareRepo,
  type ShareFolderValidationResult,
  validateLocalFolderForShare,
} from './github/folder-validator.ts';
export {
  type ParsedGitHubBlobUrl,
  type ParsedGitHubShareTarget,
  type ParsedGitHubTreeUrl,
  parseGitHubBlobUrl,
  parseGitHubShareUrl,
  parseGitHubTreeUrl,
  parseGitUrl,
} from './github/url.ts';
export {
  type ResolveProjectRootOptions,
  type ResolveProjectRootResult,
  resolveProjectRoot,
} from './integrations/resolve-project-root.ts';
export {
  addOkPathsToGitExclude,
  type ExcludeWriteResult,
  formatTrackedRemediation,
  getExcludedOkPaths,
  getOkArtifactPaths,
  probeTrackedOkPaths,
  readSharingMode,
  removeOkPathsFromGitExclude,
  type SharingMode,
  type TrackedRefusal,
} from './sharing/git-exclude.ts';
