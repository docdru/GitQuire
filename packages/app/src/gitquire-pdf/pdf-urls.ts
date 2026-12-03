import { decodedPdfPath, pageFromFragment, splitPdfUrl } from '@gitquire/core/gitquire/pdf-embed';
import { withWikiPrefix } from '@/lib/gitquire/wiki-prefix';

export interface PdfTarget {
  path: string;
  page: number | null;
}

export function pdfTargetFromSrc(src: string | undefined): PdfTarget | null {
  if (typeof src !== 'string' || src.trim() === '') return null;
  const { fragment } = splitPdfUrl(src);
  const path = decodedPdfPath(src);
  if (path === '' || path.split('/').some((part) => part === '..' || part === '.')) return null;
  if (!path.toLowerCase().endsWith('.pdf')) return null;
  return { path, page: pageFromFragment(fragment) };
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

export function pdfFileUrl(target: PdfTarget, prefix?: string): string {
  const base = withWikiPrefix(`/${encodePath(target.path)}`, prefix);
  return target.page === null ? base : `${base}#page=${target.page}`;
}

export function pdfDownloadUrl(target: PdfTarget, prefix?: string): string {
  return withWikiPrefix(`/${encodePath(target.path)}`, prefix);
}

export function pdfThumbnailUrl(
  target: PdfTarget,
  size: 'small' | 'large' = 'small',
  prefix?: string,
  version?: string,
): string {
  const query = `path=${encodeURIComponent(target.path)}${size === 'large' ? '&size=large' : ''}${version ? `&v=${encodeURIComponent(version)}` : ''}`;
  return withWikiPrefix(`/api/gitquire/pdf/thumbnail?${query}`, prefix);
}

export function pdfFactsUrl(target: PdfTarget): string {
  return `/api/gitquire/pdf/facts?path=${encodeURIComponent(target.path)}`;
}

export function hasBuiltInPdfViewer(
  nav: { pdfViewerEnabled?: boolean } | undefined = typeof navigator === 'undefined'
    ? undefined
    : navigator,
  match: ((query: string) => boolean) | undefined = typeof window === 'undefined' ||
  typeof window.matchMedia !== 'function'
    ? undefined
    : (query) => window.matchMedia(query).matches,
): boolean {
  if (nav?.pdfViewerEnabled !== true) return false;
  return !(match?.('(hover: none) and (pointer: coarse)') ?? false);
}

export async function replacePdf(
  target: PdfTarget,
  file: File,
  parentDocName: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; message: string | null }> {
  const form = new FormData();
  form.append('parentDocName', parentDocName);
  form.append('replace', target.path);
  form.append('file', file);
  let res: Response;
  try {
    res = await fetchImpl('/api/upload', { method: 'POST', body: form });
  } catch {
    return { ok: false, message: null };
  }
  if (res.ok) return { ok: true };
  try {
    const body = (await res.json()) as { title?: unknown };
    return { ok: false, message: typeof body.title === 'string' ? body.title : null };
  } catch {
    return { ok: false, message: null };
  }
}
