import {
  attachmentFolderSegmentMatcher,
  isValidAttachmentFolderPath,
  normalizeAttachmentFolderPath,
  parseAttachmentFolderPath,
} from '@gitquire/core/config/schema';
import { DEFAULT_ATTACHMENT_FOLDER_PATH } from '@gitquire/core/constants/upload';

export interface AssetFolders {
  readonly key: string;
  isAssetFolder(folderPath: string): boolean;
  isWithinAssetFolder(path: string): boolean;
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

function attachmentFolderPaths(configured: string | undefined): string[] {
  return [
    ...new Set([
      normalizeAttachmentFolderPath(configured ?? DEFAULT_ATTACHMENT_FOLDER_PATH),
      DEFAULT_ATTACHMENT_FOLDER_PATH,
    ]),
  ];
}

export function createAssetFolders(
  attachmentFolderPath: string | undefined,
  pages: Iterable<string>,
): AssetFolders {
  const paths = attachmentFolderPaths(attachmentFolderPath);
  const matchers = paths.flatMap((path) => folderPathMatcher(path) ?? []);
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
    isWithinAssetFolder: (path) => isAssetFolder(path) || parentFolders(path).some(isAssetFolder),
  };
}

export function ownAssetFolders(attachmentFolderPath: string | undefined, page: string): string[] {
  const parent = page.split('/').slice(0, -1);
  const pageName = page.slice(page.lastIndexOf('/') + 1);
  const folders = attachmentFolderPaths(attachmentFolderPath).flatMap((path) => {
    const parts = parseAttachmentFolderPath(path);
    if (!isValidAttachmentFolderPath(path) || !parts.some((part) => part.kind === 'variable')) {
      return [];
    }
    const named = parts.map((part) => (part.kind === 'variable' ? pageName : part.text)).join('');
    const segments = named.split('/').filter((segment) => segment !== '' && segment !== '.');
    return [[...(path.startsWith('./') ? parent : []), ...segments].join('/')];
  });
  return [...new Set(folders)];
}
