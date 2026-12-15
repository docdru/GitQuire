import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { nestedOkPath, readFolderFrontmatter } from './nested-folder-rules.ts';

export function collectFolderIcons(
  contentDir: string,
  folderPaths: Iterable<string>,
): Record<string, string> {
  const root = resolve(contentDir);
  const icons: Record<string, string> = {};
  for (const folderPath of folderPaths) {
    if (folderPath === '') continue;
    if (!existsSync(nestedOkPath(root, folderPath, 'frontmatter.yml'))) continue;
    const icon = readFolderFrontmatter(root, folderPath).icon;
    if (typeof icon !== 'string') continue;
    const trimmed = icon.trim();
    if (trimmed !== '') icons[folderPath] = trimmed;
  }
  return icons;
}
