export interface TitleRename {
  from: string;
  to: string;
  taken?: string;
  differs?: boolean;
}

export interface TitleRenameResult {
  renamed: number;
  skipped: number;
}

function isTitleRename(value: unknown): value is TitleRename {
  return (
    value !== null &&
    typeof value === 'object' &&
    'from' in value &&
    typeof value.from === 'string' &&
    'to' in value &&
    typeof value.to === 'string'
  );
}

export async function fetchTitleRenames(signal: AbortSignal): Promise<TitleRename[]> {
  const res = await fetch('/api/title-renames', { credentials: 'same-origin', signal });
  if (!res.ok) throw new Error(String(res.status));
  const body: unknown = await res.json();
  if (body === null || typeof body !== 'object' || !('renames' in body)) return [];
  return Array.isArray(body.renames) ? body.renames.filter(isTitleRename) : [];
}

export async function applyTitleRenames(
  renames: readonly TitleRename[],
): Promise<TitleRenameResult> {
  const res = await fetch('/api/title-renames/apply', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ renames: renames.map(({ from, to }) => ({ from, to })) }),
  });
  if (!res.ok) throw new Error(String(res.status));
  const body = (await res.json()) as { renamed?: unknown; skipped?: unknown };
  return {
    renamed: Array.isArray(body.renamed) ? body.renamed.length : 0,
    skipped: Array.isArray(body.skipped) ? body.skipped.length : 0,
  };
}
