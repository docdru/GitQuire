import { existsSync } from 'node:fs';
import { join } from 'node:path';

const SINGLE_WIKI_MARKERS = ['.gitquire', '.ok'] as const;
const MOVE_MARKERS = ['.gitquire-moving-in', '.gitquire-moving-back'] as const;

export function singleWikiMarker(dataDir: string): string | undefined {
  const has = (name: string) => existsSync(join(dataDir, name));
  const always = [...MOVE_MARKERS, '.git'].find(has);
  if (always !== undefined) return always;
  if (has(join('server', 'wikis.json'))) return undefined;
  return SINGLE_WIKI_MARKERS.find(has);
}
