import { isManagedArtifactDocName } from '@gitquire/core/constants/cc1';
import type { InlineAssetMediaKind } from '@gitquire/core/constants/upload';
import type { DocumentListEntry } from '@gitquire/core/schemas/api';
import {
  isAgentRulesDoc,
  isHiddenDocName,
  isProjectSkillBundlePath,
} from '@gitquire/core/util/doc-name';
import type { AssetFolders } from '@/lib/gitquire/asset-folders';

export interface DocumentEntry {
  kind: 'document';
  docName: string;
  docExt?: string;
  size: number;
  modified: string;
  isSymlink?: boolean;
  canonicalDocName?: string | null;
  targetPath?: string | null;
}

interface AssetEntry {
  kind: 'asset';
  path: string;
  assetExt: string;
  mediaKind: InlineAssetMediaKind | null;
  size: number;
  modified: string;
  referencedBy?: string[];
}

export interface FolderEntry {
  kind: 'folder';
  path: string;
  size: number;
  modified: string;
  hasChildren?: boolean;
  isSymlink?: boolean;
  targetPath?: string | null;
}

export type FileEntry = DocumentEntry | AssetEntry | FolderEntry;
export type DocEntry = DocumentEntry;

export function isAssetEntry(entry: FileEntry): entry is AssetEntry {
  return entry.kind === 'asset';
}

export function isDocumentEntry(entry: FileEntry): entry is DocumentEntry {
  return entry.kind === 'document';
}

export function isFolderEntry(entry: FileEntry): entry is FolderEntry {
  return entry.kind === 'folder';
}

export function toFileEntries(entries: readonly DocumentListEntry[]): FileEntry[] {
  const mapped: FileEntry[] = [];
  let dropped = 0;
  for (const entry of entries) {
    switch (entry.kind) {
      case 'document':
        if (entry.docName === undefined) {
          dropped += 1;
          break;
        }
        mapped.push({
          kind: 'document',
          docName: entry.docName,
          docExt: entry.docExt,
          size: entry.size,
          modified: entry.modified,
          isSymlink: entry.isSymlink,
          canonicalDocName: entry.canonicalDocName,
          targetPath: entry.targetPath,
        });
        break;
      case 'asset':
        if (entry.path === undefined || entry.assetExt === undefined) {
          dropped += 1;
          break;
        }
        mapped.push({
          kind: 'asset',
          path: entry.path,
          assetExt: entry.assetExt,
          mediaKind: entry.mediaKind ?? null,
          size: entry.size,
          modified: entry.modified,
          referencedBy: entry.referencedBy,
        });
        break;
      case 'file': {
        if (entry.path === undefined) {
          dropped += 1;
          break;
        }
        mapped.push({
          kind: 'asset',
          path: entry.path,
          assetExt: entry.assetExt ?? synthesizeFileAssetExt(entry.path),
          mediaKind: null,
          size: entry.size,
          modified: entry.modified,
          referencedBy: [],
        });
        break;
      }
      case 'folder':
        if (entry.path === undefined) {
          dropped += 1;
          break;
        }
        mapped.push({
          kind: 'folder',
          path: entry.path,
          size: entry.size,
          modified: entry.modified,
          hasChildren: entry.hasChildren,
          isSymlink: entry.isSymlink,
          targetPath: entry.targetPath,
        });
        break;
      default: {
        const _exhaustive: never = entry.kind;
        break;
      }
    }
  }
  if (dropped > 0) {
    console.warn(
      `[file-tree-utils] dropped ${dropped} listing entries missing variant identity fields`,
    );
  }
  return mapped;
}

export function synthesizeFileAssetExt(path: string): string {
  const basename = path.includes('/') ? (path.split('/').pop() ?? path) : path;
  const dotIndex = basename.lastIndexOf('.');
  if (dotIndex > 0 && dotIndex < basename.length - 1) {
    return basename.slice(dotIndex + 1).toLowerCase();
  }
  if (basename.startsWith('.') && basename.length > 1) return basename.slice(1).toLowerCase();
  return 'file';
}

export function computeAncestors(docName: string | null): string[] {
  if (!docName) return [];
  const segments = docName.split('/').filter(Boolean);
  const ancestors: string[] = [];
  for (let i = 1; i < segments.length; i++) {
    ancestors.push(segments.slice(0, i).join('/'));
  }
  return ancestors;
}

export function defaultInitialDir(activeDocName: string | null): string {
  if (!activeDocName) return '';
  const slash = activeDocName.lastIndexOf('/');
  return slash > 0 ? activeDocName.slice(0, slash) : '';
}

interface TreeVisibility {
  showHiddenFiles?: boolean;
  showOtherFiles?: boolean;
  showOkFolders?: boolean;
  hiddenAssetFolders?: AssetFolders | null;
}

export function hasOkPathSegment(ref: string): boolean {
  return ref.split('/').some((segment) => segment.toLowerCase() === '.gitquire');
}

function failsOtherFilesAxis(
  entry: { kind?: unknown },
  ref: string,
  showOtherFiles: boolean,
  hiddenAssetFolders: AssetFolders | null,
): boolean {
  if (showOtherFiles || entry.kind === 'document' || isHiddenDocName(ref)) return false;
  return entry.kind !== 'folder' || (hiddenAssetFolders?.isWithinAssetFolder(ref) ?? false);
}

function failsHiddenFilesAxis(
  entry: { kind?: unknown },
  ref: string,
  showHiddenFiles: boolean,
): boolean {
  if (showHiddenFiles) return false;
  return isHiddenDocName(ref) || (entry.kind !== 'folder' && isAgentRulesDoc(ref));
}

export function filterVisibleEntries<T extends { kind?: unknown; docName?: string; path?: string }>(
  entries: ReadonlyArray<T>,
  visibility: TreeVisibility = {},
): T[] {
  const {
    showHiddenFiles = false,
    showOtherFiles = false,
    showOkFolders = false,
    hiddenAssetFolders = null,
  } = visibility;
  return entries.filter((entry) => {
    const ref = entry.docName ?? entry.path ?? '';
    if (ref === '') return false;
    const segments = ref.split('/');
    const okIndex = segments.indexOf('.gitquire');
    if (okIndex !== -1) {
      if (!showOkFolders) return false;
      const ancestorPath = segments.slice(0, okIndex).join('/');
      return showHiddenFiles || ancestorPath === '' || !isHiddenDocName(ancestorPath);
    }
    if (isProjectSkillBundlePath(ref)) return false;
    if (failsOtherFilesAxis(entry, ref, showOtherFiles, hiddenAssetFolders)) return false;
    return !failsHiddenFilesAxis(entry, ref, showHiddenFiles);
  });
}

export function attributeTreeHiddenAxes(
  entry: { kind?: unknown; docName?: string; path?: string },
  visibility: TreeVisibility = {},
): { hiddenFiles: boolean; otherFiles: boolean } {
  const { showHiddenFiles = false, showOtherFiles = false } = visibility;
  const ref = entry.docName ?? entry.path ?? '';
  if (
    ref === '' ||
    isManagedArtifactDocName(ref) ||
    isProjectSkillBundlePath(ref) ||
    hasOkPathSegment(ref)
  ) {
    return { hiddenFiles: false, otherFiles: false };
  }
  return {
    hiddenFiles: failsHiddenFilesAxis(entry, ref, showHiddenFiles),
    otherFiles: failsOtherFilesAxis(entry, ref, showOtherFiles, null),
  };
}

export function treeSwitchesToReveal(
  entries: ReadonlyArray<{ kind?: unknown; docName?: string; path?: string }>,
  visibility: TreeVisibility = {},
): { showHiddenFiles?: true; showOtherFiles?: true } | null {
  const axes = entries.map((entry) => attributeTreeHiddenAxes(entry, visibility));
  const hiddenFiles = axes.some((axis) => axis.hiddenFiles);
  const otherFiles = axes.some((axis) => axis.otherFiles);
  if (!hiddenFiles && !otherFiles) return null;
  return {
    ...(hiddenFiles ? { showHiddenFiles: true } : {}),
    ...(otherFiles ? { showOtherFiles: true } : {}),
  };
}
