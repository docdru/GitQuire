import type { ForwardLinkLocalTarget } from '@gitquire/core/schemas/api';

const IMAGE_FILE = /\.(?:apng|avif|bmp|gif|jpe?g|png|svg|webp)$/i;

export function isImageFile(path: string): boolean {
  return IMAGE_FILE.test(path);
}

export function filesUsedOnPage(
  targets: readonly ForwardLinkLocalTarget[],
): ForwardLinkLocalTarget[] {
  const byPath = new Map<string, ForwardLinkLocalTarget>();
  for (const target of targets) {
    const path = target.resolvedTarget ?? target.href;
    if (!byPath.has(path)) byPath.set(path, target);
  }
  return [...byPath.values()];
}

export function unusedPageFiles(
  folders: readonly string[],
  files: Iterable<string>,
  used: readonly ForwardLinkLocalTarget[],
): string[] {
  const usedPaths = new Set(used.map((target) => target.resolvedTarget));
  return [...new Set(files)]
    .filter((path) => folders.some((folder) => path.startsWith(`${folder}/`)))
    .filter((path) => !usedPaths.has(path))
    .sort((a, b) => a.localeCompare(b));
}
