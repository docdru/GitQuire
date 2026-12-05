import type { Person } from '@/lib/gitquire/people';

export interface MentionPage {
  docName: string;
  title: string;
}

export type MentionItem = { kind: 'person'; person: Person } | { kind: 'page'; page: MentionPage };

const PAGE_LIMIT = 5;

export function matchMentionPages(
  pages: readonly MentionPage[],
  query: string,
  currentDocName: string | null,
  limit = PAGE_LIMIT,
): MentionPage[] {
  const needle = query.toLowerCase();
  if (needle === '') return [];
  const scored: Array<{ page: MentionPage; rank: number }> = [];
  for (const page of pages) {
    if (page.docName === currentDocName) continue;
    const title = page.title.toLowerCase();
    const leaf = (page.docName.split('/').pop() ?? page.docName).toLowerCase();
    let rank: number;
    if (title.startsWith(needle) || leaf.startsWith(needle)) rank = 0;
    else if (title.split(/[\s-]+/).some((word) => word.startsWith(needle))) rank = 1;
    else if (title.includes(needle) || page.docName.toLowerCase().includes(needle)) rank = 2;
    else continue;
    scored.push({ page, rank });
  }
  scored.sort((a, b) => a.rank - b.rank || a.page.title.localeCompare(b.page.title));
  return scored.slice(0, limit).map(({ page }) => page);
}

export function buildMentionItems(
  people: readonly Person[],
  pages: readonly MentionPage[],
): MentionItem[] {
  return [
    ...people.map((person) => ({ kind: 'person' as const, person })),
    ...pages.map((page) => ({ kind: 'page' as const, page })),
  ];
}

export function picksOnKey(key: string, item: MentionItem, moved: boolean): boolean {
  if (key === 'Tab') return true;
  if (key === 'Enter') return item.kind === 'person' || moved;
  return false;
}
