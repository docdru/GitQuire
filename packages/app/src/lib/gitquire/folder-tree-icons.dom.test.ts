import { describe, expect, test } from 'vitest';
import { applyFolderTreeIcons, GQ_FOLDER_ICON_ATTR } from './folder-tree-icons';

function buildRow(path: string): HTMLElement {
  const row = document.createElement('div');
  row.setAttribute('data-type', 'item');
  row.setAttribute('data-item-path', path);
  const icon = document.createElement('div');
  icon.setAttribute('data-item-section', 'icon');
  const content = document.createElement('div');
  content.setAttribute('data-item-section', 'content');
  content.textContent = path;
  row.append(icon, content);
  return row;
}

function badgeOf(row: HTMLElement): HTMLElement | null {
  return row.querySelector(`[${GQ_FOLDER_ICON_ATTR}]`);
}

describe('applyFolderTreeIcons', () => {
  test('puts the folder emoji between the chevron and the name', () => {
    const root = document.createElement('div');
    const row = buildRow('docs/guides/');
    root.append(row);
    applyFolderTreeIcons(root, new Map([['docs/guides', '🧭']]));
    const badge = badgeOf(row);
    expect(badge?.textContent).toBe('🧭');
    expect(badge?.getAttribute('aria-hidden')).toBe('true');
    expect(badge?.previousElementSibling?.getAttribute('data-item-section')).toBe('icon');
    expect(badge?.nextElementSibling?.getAttribute('data-item-section')).toBe('content');
  });

  test('leaves files and folders without an icon alone', () => {
    const root = document.createElement('div');
    const file = buildRow('docs.md');
    const folder = buildRow('notes/');
    root.append(file, folder);
    applyFolderTreeIcons(root, new Map([['docs', '📚']]));
    expect(badgeOf(file)).toBeNull();
    expect(badgeOf(folder)).toBeNull();
  });

  test('updates a reused row and removes the badge when the icon goes away', () => {
    const root = document.createElement('div');
    const row = buildRow('docs/');
    root.append(row);
    applyFolderTreeIcons(root, new Map([['docs', '📚']]));
    applyFolderTreeIcons(root, new Map([['docs', '📘']]));
    expect(row.querySelectorAll(`[${GQ_FOLDER_ICON_ATTR}]`)).toHaveLength(1);
    expect(badgeOf(row)?.textContent).toBe('📘');
    row.setAttribute('data-item-path', 'docs/readme.md');
    applyFolderTreeIcons(root, new Map([['docs', '📘']]));
    expect(badgeOf(row)).toBeNull();
  });
});
