import type { ResolvedNavigationTarget } from '@/components/navigation-targets';
import { unreadBadge } from '@/lib/gitquire/mentions-api';

const PRODUCT = 'GitQuire';
const SEPARATOR = ' · ';

function lastSegment(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  return trimmed.slice(trimmed.lastIndexOf('/') + 1);
}

export function openItemName(
  target: ResolvedNavigationTarget | null,
  pageTitles: ReadonlyMap<string, string>,
): string | null {
  if (target === null) return null;
  switch (target.kind) {
    case 'doc':
    case 'folder-index':
    case 'large-file': {
      const title = pageTitles.get(target.docName)?.trim();
      if (title && title !== target.docName) return title;
      return lastSegment(target.docName) || null;
    }
    case 'folder':
      return lastSegment(target.folderPath) || null;
    case 'asset':
      return lastSegment(target.assetPath) || null;
    case 'missing':
      return lastSegment(target.target) || null;
  }
}

export function tabTitle(parts: {
  item: string | null;
  wiki: string | null;
  unread: number;
}): string {
  const { item, wiki, unread } = parts;
  const names =
    item !== null && wiki !== null
      ? [item, wiki]
      : [item ?? wiki, PRODUCT].filter((name) => name !== null);
  const title = names.join(SEPARATOR);
  return unread > 0 ? `(${unreadBadge(unread)}) ${title}` : title;
}
