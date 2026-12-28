import {
  attachmentFolderSegmentMatcher,
  type Config,
  isValidAttachmentFolderPath,
  normalizeAttachmentFolderPath,
  parseAttachmentFolderPath,
} from '@gitquire/core/config/schema';
import { DEFAULT_ATTACHMENT_FOLDER_PATH } from '@gitquire/core/constants/upload';

export interface AssetFolders {
  readonly key: string;
  isAssetFolder(folderPath: string): boolean;
  isInAssetFolder(filePath: string): boolean;
}

type FolderPathMatcher = (segments: readonly string[]) => boolean;

function hasFixedText(segment: string): boolean {
  return parseAttachmentFolderPath(segment).some((part) => part.kind === 'text');
}

function folderPathMatcher(attachmentFolderPath: string): FolderPathMatcher | null {
  const normalized = normalizeAttachmentFolderPath(attachmentFolderPath);
  if (!isValidAttachmentFolderPath(normalized)) return null;
  const segments = normalized.split('/').filter((segment) => segment !== '' && segment !== '.');
  const recognizable = segments.slice(0, segments.findLastIndex(hasFixedText) + 1);
  if (recognizable.length === 0) return null;
  const besideDocument = normalized.startsWith('./');
  const matchers = recognizable.map(attachmentFolderSegmentMatcher);
  return (candidate) => {
    const start = candidate.length - matchers.length;
    if (start < 0 || (!besideDocument && start > 0)) return false;
    return matchers.every((matches, index) => matches(candidate[start + index] ?? ''));
  };
}

function parentFolders(path: string): string[] {
  const segments = path.split('/');
  return segments.slice(1).map((_, index) => segments.slice(0, index + 1).join('/'));
}

export function createAssetFolders(
  attachmentFolderPath: string | undefined,
  pages: Iterable<string>,
): AssetFolders {
  const paths = new Set([
    normalizeAttachmentFolderPath(attachmentFolderPath ?? DEFAULT_ATTACHMENT_FOLDER_PATH),
    DEFAULT_ATTACHMENT_FOLDER_PATH,
  ]);
  const matchers = [...paths].flatMap((path) => folderPathMatcher(path) ?? []);
  const isNamedLikeAssetFolder = (folderPath: string) => {
    const segments = folderPath.split('/');
    return matchers.some((matches) => matches(segments));
  };

  const pageFolders = new Set<string>();
  for (const page of pages) {
    for (const folder of parentFolders(page)) pageFolders.add(folder);
  }
  const withPages = new Set([...pageFolders].filter(isNamedLikeAssetFolder));
  const isAssetFolder = (folderPath: string) =>
    isNamedLikeAssetFolder(folderPath) && !withPages.has(folderPath);

  return {
    key: [...paths, ...[...withPages].sort()].join('\n'),
    isAssetFolder,
    isInAssetFolder: (filePath) => parentFolders(filePath).some(isAssetFolder),
  };
}

interface KnownPaths {
  folderPaths: Iterable<string>;
  assetPaths: Iterable<string>;
  filePaths: Iterable<string>;
}

export function hasAssetFolders(assetFolders: AssetFolders, known: KnownPaths): boolean {
  for (const path of known.folderPaths) if (assetFolders.isAssetFolder(path)) return true;
  for (const path of known.assetPaths) if (assetFolders.isInAssetFolder(path)) return true;
  for (const path of known.filePaths) if (assetFolders.isInAssetFolder(path)) return true;
  return false;
}

export function hiddenAssetFolders(
  config: Config | null,
  pages: Iterable<string>,
): AssetFolders | null {
  if (config?.appearance?.sidebar?.showAssetFolders ?? false) return null;
  return createAssetFolders(config?.content?.attachmentFolderPath, pages);
}
