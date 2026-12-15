import type { FolderIcons } from './folder-icons';

export const GQ_FOLDER_ICON_ATTR = 'data-gq-folder-icon';

export const FILE_TREE_FOLDER_ICON_CSS = `
  [${GQ_FOLDER_ICON_ATTR}] {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-inline-end: 0.3rem;
    font-size: 0.875rem;
    line-height: 1;
    pointer-events: none;
    user-select: none;
  }
`;

function folderPathOfRow(row: HTMLElement): string | null {
  const treePath = row.dataset.itemPath;
  if (!treePath?.endsWith('/')) return null;
  const folderPath = treePath.replace(/\/+$/, '');
  return folderPath === '' ? null : folderPath;
}

export function applyFolderTreeIcons(root: ParentNode, icons: FolderIcons): void {
  const rows = root.querySelectorAll<HTMLElement>('[data-type="item"][data-item-path]');
  for (const row of rows) {
    const folderPath = folderPathOfRow(row);
    const icon = folderPath === null ? undefined : icons.get(folderPath);
    let badge = row.querySelector<HTMLSpanElement>(`:scope > [${GQ_FOLDER_ICON_ATTR}]`);
    if (icon === undefined) {
      badge?.remove();
      continue;
    }
    const content = row.querySelector<HTMLElement>(':scope > [data-item-section="content"]');
    if (!content) continue;
    if (!badge) {
      badge = row.ownerDocument.createElement('span');
      badge.setAttribute(GQ_FOLDER_ICON_ATTR, '');
      badge.setAttribute('aria-hidden', 'true');
    }
    if (badge.nextElementSibling !== content) content.before(badge);
    if (badge.textContent !== icon) badge.textContent = icon;
  }
}
